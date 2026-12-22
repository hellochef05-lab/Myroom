import { reportAppError } from "./appErrorReporter.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Dices, Trophy, X } from "lucide-react";
import { COLORS, FINISH, LANES, SAFE_TRACK, TRACK, YARDS, legalMoves, piecePosition } from "../shared/ludo.js";

const DIE_FACES = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
const cellStyle = ([row, col]) => ({ top: `${row / 15 * 100}%`, left: `${col / 15 * 100}%` });
const tokenStyle = ([row, col], color, offset = 0) => ({
  top: `${(row + 0.5) / 15 * 100}%`, left: `${(col + 0.5) / 15 * 100}%`, "--piece": color,
  "--offset": `${offset}px`,
});

function Board({ players, you, moves, onMove, disabled }) {
  const stack = new Map();
  return (
    <div className="ludo-board" aria-label="Ludo board">
      {COLORS.map((color, seat) => (
        <div key={seat} className="ludo-yard" style={{
          top: seat < 2 ? "0%" : "60%", left: seat === 0 || seat === 3 ? "0%" : "60%",
          "--piece": color.color, "--pale": color.pale,
        }}>
          <div className="ludo-yard-inner" />
        </div>
      ))}
      {TRACK.map((position, index) => {
        const start = index % 13 === 0;
        return <div key={index} className="ludo-square" style={{
          ...cellStyle(position), background: start ? COLORS[index / 13].pale : "#fffdf7",
        }}>{SAFE_TRACK.has(index) ? <span className="ludo-safe" aria-hidden="true">✦</span> : null}</div>;
      })}
      {LANES.flatMap((lane, seat) => lane.map((position, index) => (
        <div key={`${seat}:${index}`} className="ludo-square ludo-lane"
          style={{ ...cellStyle(position), background: COLORS[seat].pale, color: COLORS[seat].color }}>
          {index === lane.length - 1 ? "◆" : ""}
        </div>
      )))}
      <div className="ludo-center" aria-hidden="true">✦</div>
      {YARDS.flatMap((yard, seat) => yard.map((position, index) => (
        <div key={`${seat}:${index}`} className="ludo-yard-slot" style={tokenStyle(position, COLORS[seat].color)} />
      )))}
      {players.filter(p => !p.forfeited).flatMap(player => player.pieces.map((progress, index) => {
        const position = piecePosition(player.seat, progress, index);
        const key = position.join(":");
        const stacked = stack.get(key) || 0;
        stack.set(key, stacked + 1);
        const actionable = !disabled && you === player.seat && moves.includes(index);
        return <button type="button" key={`${player.seat}:${index}`}
          className={`ludo-token${actionable ? " is-movable" : ""}${progress === FINISH ? " is-home" : ""}`}
          style={tokenStyle(position, COLORS[player.seat].color, Math.min(stacked, 3) * 3)}
          aria-label={`${player.name}, piece ${index + 1}${progress === FINISH ? ", home" : progress === -1 ? ", in yard" : ""}`}
          disabled={!actionable} onClick={() => onMove(index)}>{progress === FINISH ? "✓" : index + 1}</button>;
      }))}
    </div>
  );
}

export default function LudoRoom({ apiBase, roomId, displayRoom, accessKey, deviceId, name, onClose }) {
  const [snapshot, setSnapshot] = useState({ game: null, you: null });
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (error) reportAppError("gameFailed"); }, [error]);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const active = useRef(false);
  const pending = useRef(false);
  const sequence = useRef(0);
  const lastApplied = useRef(0);
  const requests = useRef(new Set());
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const { game, you } = snapshot;
  const me = game?.players.find(player => player.seat === you && !player.forfeited);
  const turn = game?.players.find(player => player.seat === game.turn);
  const winner = game?.players.find(player => player.seat === game.winner);
  const myTurn = !!me && game.turn === you;
  const moves = myTurn && game.phase === "move" ? legalMoves(me.pieces, game.die) : [];
  const disabled = busy || !connected;

  const send = useCallback(async (action, details = {}) => {
    const request = ++sequence.current;
    const controller = new AbortController();
    requests.current.add(controller);
    const timeout = setTimeout(() => controller.abort(), 9000);
    try {
      const response = await fetch(`${apiBase}/api/ludo`, {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ accessKey, roomId, deviceId, name, action, ...details }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (!active.current || request < lastApplied.current) return;
      lastApplied.current = request;
      if (Object.hasOwn(data, "game")) setSnapshot({ game: data.game, you: data.you });
      setConnected(response.ok || response.status === 409);
      if (!response.ok) setError(data.error || "Could not connect to the game.");
      else setError("");
    } catch {
      if (!active.current || request < lastApplied.current) return;
      lastApplied.current = request;
      setConnected(false);
      setError("Connection interrupted. Reconnecting…");
    } finally {
      clearTimeout(timeout);
      requests.current.delete(controller);
      if (active.current) setLoading(false);
    }
  }, [apiBase, roomId, deviceId, accessKey, name]);

  useEffect(() => {
    active.current = true;
    const poll = async () => {
      if (!pending.current && !requests.current.size && !document.hidden) await send("state");
    };
    void poll();
    const interval = setInterval(poll, 1800);
    document.addEventListener("visibilitychange", poll);
    const controllers = requests.current;
    const previous = document.activeElement;
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      active.current = false;
      lastApplied.current = ++sequence.current;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", poll);
      controllers.forEach(controller => controller.abort());
      controllers.clear();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [send]);

  useEffect(() => {
    const onKey = event => {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab") return;
      const buttons = [...(dialogRef.current?.querySelectorAll("button:not(:disabled), summary") || [])];
      if (!buttons.length) return;
      if (event.shiftKey && document.activeElement === buttons[0]) { event.preventDefault(); buttons.at(-1).focus(); }
      else if (!event.shiftKey && document.activeElement === buttons.at(-1)) { event.preventDefault(); buttons[0].focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const act = async (action, details = {}) => {
    if (!connected || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await send(action, { gameId: game?.id, version: game?.version, ...details });
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };

  const status = loading ? "Connecting to your room…" : !connected ? "Reconnecting…" :
    !game ? "Open a match with your room members." : game.phase === "lobby" ? "Waiting for players" :
    game.phase === "finished" ? `${winner?.name || "Player"} wins!` :
    myTurn ? (game.phase === "move" ? "Choose a piece" : "Your turn — roll the dice") : `${turn?.name || "Player"}’s turn`;

  return createPortal(
    <div className="ludo-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} className="ludo-dialog" role="dialog" aria-modal="true" aria-labelledby="ludo-title">
        <header className="ludo-header">
          <div className="ludo-heading"><Dices size={26} aria-hidden="true" /><div><h2 id="ludo-title">Ludo</h2><p>Room {displayRoom}</p></div></div>
          <button type="button" className="ludo-close" ref={closeRef} aria-label="Return to chat" onClick={onClose}><X size={23} /></button>
        </header>
        <div className="ludo-status" role="status" aria-live="polite">
          <strong>{game?.phase === "finished" && <Trophy size={18} aria-hidden="true" />}{status}</strong>
          {game?.lastEvent && <small>{game.lastEvent}</small>}
        </div>
        <div className="ludo-players">
          {COLORS.map((color, seat) => {
            const player = game?.players.find(p => p.seat === seat);
            return <div key={seat} className={`ludo-player${game?.turn === seat && game.phase !== "finished" ? " is-turn" : ""}`} style={{ "--piece": color.color }}>
              <span className="ludo-player-dot" /><div><strong>{player?.name || color.name}</strong><small>{player ? player.forfeited ? "Left" : `${player.pieces.filter(p => p === FINISH).length}/4 home${you === seat ? " · You" : ""}` : "Open seat"}</small></div>
            </div>;
          })}
        </div>
        <Board players={game?.players || []} you={you} moves={moves} onMove={piece => act("move", { piece })} disabled={disabled} />
        <div className="ludo-controls">
          {(!game || game.phase === "lobby") && (
            <>
              {!me ? <button className="ludo-primary" disabled={disabled} onClick={() => act("join")}>{game ? "Join game" : "Create game"}</button> :
                <button className="ludo-primary" disabled={disabled || game.host !== you || game.players.length < 2} onClick={() => act("start")}>
                  {game.players.length < 2 ? "Waiting for another player" : game.host === you ? "Start game" : "Waiting for host"}
                </button>}
              <p className="ludo-hint">2–4 players · Ask room members to tap Ludo to join.</p>
            </>
          )}
          {game && ["roll", "move"].includes(game.phase) && (
            <div className="ludo-turn-controls">
              <span className="ludo-die" aria-label={game.die ? `Last roll: ${game.die}` : "Dice"}>{game.die ? DIE_FACES[game.die - 1] : "⚄"}</span>
              {moves.length ? <div className="ludo-move-buttons">{moves.map(piece => <button type="button" key={piece} disabled={disabled}
                onClick={() => act("move", { piece })}>Piece {piece + 1}</button>)}</div> :
                <button className="ludo-primary" disabled={disabled || !myTurn || game.phase !== "roll"} onClick={() => act("roll")}><Dices size={20} /> {myTurn ? "Roll dice" : "Waiting…"}</button>}
            </div>
          )}
          {game?.phase === "finished" && me && <button className="ludo-primary" disabled={disabled} onClick={() => act("new")}>New game</button>}
          {error && <p className="ludo-error" role="alert">{error}</p>}
          {me && game.phase !== "finished" && (
            confirmLeave ? <div className="ludo-leave-confirm"><span>{game.phase === "lobby" ? "Leave the lobby?" : "Leave and forfeit this match?"}</span><button onClick={() => setConfirmLeave(false)}>Cancel</button><button disabled={disabled} onClick={() => { setConfirmLeave(false); act("leave"); }}>Leave</button></div> :
              <button className="ludo-secondary" disabled={disabled} onClick={() => setConfirmLeave(true)}>Leave game</button>
          )}
          <details className="ludo-rules"><summary>How to play</summary><p>Roll a six to bring a piece out. Move clockwise; a six or capture earns another roll. Stars are safe. Roll the exact number to reach home, and bring all four pieces home to win.</p></details>
        </div>
      </section>
    </div>, document.body
  );
}
