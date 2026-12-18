import { randomInt, randomUUID } from "node:crypto";
import { FINISH, SAFE_TRACK, destination, legalMoves, trackIndex } from "../shared/ludo.js";

const SEAT_ORDER = [0, 2, 1, 3];
const INACTIVITY_MS = 2 * 60 * 60 * 1000;

export function createLudoGames({ now = Date.now, rollDice = () => randomInt(1, 7), newId = randomUUID } = {}) {
  const rooms = new Map();
  const active = game => game.players.filter(player => !player.forfeited);
  const findPlayer = (game, deviceId) => game?.players.find(player => player.deviceId === deviceId && !player.forfeited);
  function snapshot(game, deviceId) {
    if (!game) return { game: null, you: null };
    return {
      you: findPlayer(game, deviceId)?.seat ?? null,
      game: {
        id: game.id, version: game.version, phase: game.phase, turn: game.turn,
        host: active(game)[0]?.seat ?? null, die: game.die, winner: game.winner,
        lastEvent: game.lastEvent,
        players: game.players.map(({ seat, name, pieces, forfeited }) => ({ seat, name, pieces: [...pieces], forfeited })),
      },
    };
  }
  function nextTurn(game) {
    const seats = active(game).map(player => player.seat).sort((a, b) => a - b);
    game.turn = seats.find(seat => seat > game.turn) ?? seats[0];
    game.phase = "roll";
  }
  function makeGame() {
    return { id: newId(), version: 0, phase: "lobby", players: [], turn: null, die: null,
      lastEvent: "", winner: null, touchedAt: now() };
  }
  return function command(roomId, deviceId, name, input = {}) {
    for (const [id, game] of rooms) if (game.touchedAt + INACTIVITY_MS <= now()) rooms.delete(id);
    let game = rooms.get(roomId);
    let player = findPlayer(game, deviceId);
    const result = () => ({ ok: true, ...snapshot(game, deviceId) });
    const fail = error => ({ ok: false, error, ...snapshot(game, deviceId) });
    const changed = event => {
      game.version++;
      game.touchedAt = now();
      if (event) game.lastEvent = event;
      return result();
    };
    const { action, gameId, version, piece } = input;
    if (action === "state") return result();
    if (action === "join") {
      if (player) return result();
      if (game && game.phase !== "lobby") return fail("A match is already in progress.");
      if (!game) {
        if (rooms.size >= 500) return fail("Games are busy. Try again later.");
        game = makeGame();
        rooms.set(roomId, game);
      }
      const seat = SEAT_ORDER.find(value => !game.players.some(p => p.seat === value));
      if (seat === undefined) return fail("This game is full.");
      player = { deviceId, seat, name: String(name || "Player").trim().slice(0, 32) || "Player", pieces: [-1,-1,-1,-1], forfeited: false };
      game.players.push(player);
      return changed(`${player.name} joined.`);
    }
    if (!game || game.id !== gameId || version !== game.version) return fail("Game updated. Please try again.");
    if (action === "new" && game.phase === "finished") {
      if (!player) return fail("Only match players can start another game.");
      game = makeGame();
      rooms.set(roomId, game);
      game.players.push({ ...player, seat: 0, pieces: [-1,-1,-1,-1], forfeited: false });
      return changed("New match created.");
    }
    if (!player) return fail("Join the game first.");
    if (action === "leave") {
      if (game.phase === "lobby") {
        game.players = game.players.filter(p => p !== player);
        if (!game.players.length) { rooms.delete(roomId); game = null; return result(); }
      } else if (game.phase !== "finished") {
        player.forfeited = true;
        if (active(game).length === 1) {
          game.winner = active(game)[0].seat;
          game.phase = "finished";
        } else if (game.turn === player.seat) nextTurn(game);
      } else return fail("The match has ended.");
      return changed(`${player.name} left the game.`);
    }
    if (action === "start") {
      if (game.phase !== "lobby" || active(game)[0] !== player || active(game).length < 2) return fail("The host can start once two players join.");
      game.turn = active(game).map(p => p.seat).sort((a,b) => a-b)[0];
      game.phase = "roll";
      return changed("Match started.");
    }
    if (game.turn !== player.seat) return fail("Wait for your turn.");
    if (action === "roll") {
      if (game.phase !== "roll") return fail("Move a piece before rolling again.");
      game.die = rollDice();
      if (!legalMoves(player.pieces, game.die).length) {
        nextTurn(game);
        return changed(`${player.name} rolled ${game.die}. No legal move.`);
      }
      game.phase = "move";
      return changed(`${player.name} rolled ${game.die}.`);
    }
    if (action === "move") {
      if (game.phase !== "move" || !Number.isInteger(piece) || piece < 0 || piece > 3) return fail("Roll first and choose a legal piece.");
      const target = destination(player.pieces[piece], game.die);
      if (target === null) return fail("That piece cannot move.");
      player.pieces[piece] = target;
      const square = trackIndex(player.seat, target);
      let captured = false;
      if (square !== null && !SAFE_TRACK.has(square)) {
        for (const opponent of active(game)) {
          if (opponent === player) continue;
          opponent.pieces = opponent.pieces.map(position => {
            if (trackIndex(opponent.seat, position) !== square) return position;
            captured = true;
            return -1;
          });
        }
      }
      if (player.pieces.every(position => position === FINISH)) {
        game.phase = "finished";
        game.winner = player.seat;
        return changed(`${player.name} wins!`);
      }
      if (game.die === 6 || captured) game.phase = "roll";
      else nextTurn(game);
      return changed(captured ? `${player.name} captured a piece! Roll again.` : target === FINISH ? `${player.name} reached home.` : `${player.name} moved a piece.`);
    }
    return fail("Unknown game action.");
  };
}
