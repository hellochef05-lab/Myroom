const roomFeedback = new WeakMap();
const ECHO_WINDOW_MS = 45_000;

function getFeedback(channel) {
  let feedback = roomFeedback.get(channel);
  if (!feedback) {
    feedback = { listeners: new Set(), expectedEchoes: new Map() };
    roomFeedback.set(channel, feedback);
  }
  return feedback;
}

function reactionKey(messageId, userId, type) {
  return JSON.stringify([messageId, userId, type]);
}

export function showLocalReaction(channel, messageId, userId, type) {
  if (!channel || !messageId || !userId) return;
  const { listeners, expectedEchoes } = getFeedback(channel);
  if (!listeners.size) return;

  const key = reactionKey(messageId, userId, type);
  expectedEchoes.delete(key);
  expectedEchoes.set(key, Date.now() + ECHO_WINDOW_MS);
  if (expectedEchoes.size > 64) expectedEchoes.delete(expectedEchoes.keys().next().value);
  for (const listener of listeners) listener(type);
}

export function subscribeToReactionFeedback(channel, onReaction) {
  const { listeners, expectedEchoes } = getFeedback(channel);
  listeners.add(onReaction);
  const subscription = channel.on("reaction.new", ({ reaction, message, user }) => {
    if (!reaction?.type) return;
    const key = reactionKey(
      reaction.message_id || message?.id,
      reaction.user_id || reaction.user?.id || user?.id,
      reaction.type,
    );
    const expiresAt = expectedEchoes.get(key);
    expectedEchoes.delete(key);
    // This device already played the animation. Other users and tabs still
    // play it from Stream's normal live event.
    if (expiresAt && expiresAt >= Date.now()) return;
    onReaction(reaction.type);
  });

  return () => {
    subscription.unsubscribe();
    listeners.delete(onReaction);
    if (!listeners.size) expectedEchoes.clear();
  };
}
