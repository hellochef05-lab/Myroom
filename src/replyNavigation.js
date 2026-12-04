const highlights = new WeakMap();
const HIGHLIGHT_MS = 3200;

export async function jumpToQuotedMessage({ sourceBubble, messageId, loadOriginal, reducedMotion }) {
  if (!messageId) return;
  const list = sourceBubble?.closest(".str-chat__list");
  const row = Array.from(list?.querySelectorAll("[data-message-id]") || []).find(
    (item) => item.dataset.messageId === messageId && item.querySelector(".private-room-message-bubble"),
  );
  if (!row) {
    await loadOriginal?.(messageId, 25, HIGHLIGHT_MS);
    return;
  }

  row.scrollIntoView({ block: "center", behavior: reducedMotion ? "instant" : "smooth" });
  clearTimeout(highlights.get(row));
  if (row.classList.contains("sayup-message-highlight")) {
    row.classList.remove("sayup-message-highlight");
    // Restart the CSS animation when the same quote is tapped again.
    void row.offsetWidth;
  }
  row.classList.add("sayup-message-highlight");
  const timer = setTimeout(() => {
    row.classList.remove("sayup-message-highlight");
    highlights.delete(row);
  }, HIGHLIGHT_MS);
  timer?.unref?.();
  highlights.set(row, timer);
}
