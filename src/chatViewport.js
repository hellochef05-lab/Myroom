// Use one coordinate space: Safari's visible viewport. Mixing its height with
// a stale layout/root height can shrink the chat twice during keyboard changes.
export function getChatViewportGeometry(viewport, fallbackHeight) {
  const height = viewport?.height > 0 ? viewport.height : fallbackHeight;
  const top = Number.isFinite(viewport?.offsetTop)
    ? Math.max(0, viewport.offsetTop)
    : 0;
  return {
    height: Number.isFinite(height) && height > 0 ? height : null,
    top,
  };
}

// Safari keeps the old scrollTop while its on-screen keyboard shrinks the list.
// Capture the user's position before changing the frame, then restore it in
// the same paint. Readers in history keep their top offset; only the bottom
// edge follows the keyboard when the latest message was already in view.
export function preserveChatScrollOnResize(list, resize) {
  if (!list || list.clientHeight === 0) {
    resize();
    return;
  }

  const oldHeight = list.clientHeight;
  const oldTop = list.scrollTop;
  const oldBottom = Math.max(0, list.scrollHeight - oldHeight);
  const atLatest = Math.abs(oldBottom - oldTop) <= 2;
  resize();

  const newHeight = list.clientHeight;
  if (newHeight === oldHeight || newHeight === 0) return;
  const newBottom = Math.max(0, list.scrollHeight - newHeight);
  const target = atLatest ? newBottom : Math.max(0, Math.min(oldTop, newBottom));
  if (Math.abs(list.scrollTop - target) > 0.5) list.scrollTop = target;
}
