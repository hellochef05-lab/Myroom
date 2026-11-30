import { useEffect, useRef, useState } from "react";
import { getEmojiOnly, getReactionEmoji } from "./chatReactions.js";
import { subscribeToReactionFeedback } from "./reactionFeedback.js";

export default function FloatingReactions({ channel }) {
  const [reactions, setReactions] = useState([]);
  const nextId = useRef(0);

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const recentMessageIds = new Set();
    const animate = (emojis) => {
      if (!emojis.length || document.hidden || reducedMotion.matches) return;
      const next = emojis.slice(0, 4).map((emoji) => ({ id: nextId.current++, emoji }));
      setReactions((current) => [...current, ...next].slice(-4));
    };

    const stopReactionFeedback = subscribeToReactionFeedback(channel, (type) => {
      const emoji = getReactionEmoji(type);
      if (emoji) animate([emoji]);
    });
    const messagesSubscription = channel.on("message.new", ({ message }) => {
      if (!message || message.type !== "regular" || message.deleted_at || message.attachments?.length) return;
      if (recentMessageIds.has(message.id)) return;
      const emojis = getEmojiOnly(message.text);
      if (!emojis.length) return;
      recentMessageIds.add(message.id);
      if (recentMessageIds.size > 32) recentMessageIds.delete(recentMessageIds.values().next().value);
      animate(emojis);
    });
    return () => {
      stopReactionFeedback();
      messagesSubscription.unsubscribe();
    };
  }, [channel]);

  return (
    <div className="sayup-floating-reactions" aria-hidden="true">
      {reactions.map(({ id, emoji }) => (
        <div
          className="sayup-floating-reaction"
          key={id}
          style={{ left: `${[64, 39, 81, 51][id % 4]}%` }}
          onAnimationEnd={() => setReactions((current) => current.filter((item) => item.id !== id))}
        >
          <span>{emoji}</span>
        </div>
      ))}
    </div>
  );
}
