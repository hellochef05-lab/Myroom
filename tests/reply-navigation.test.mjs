import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { jumpToQuotedMessage } from "../src/replyNavigation.js";

const calls = [];
const items = new Set();
const row = {
  dataset: { messageId: "original" },
  querySelector: () => ({}),
  scrollIntoView: (options) => calls.push(options),
  classList: {
    contains: (name) => items.has(name),
    remove: (name) => items.delete(name),
    add: (name) => items.add(name),
  },
};
const sourceBubble = { closest: () => ({ querySelectorAll: () => [row] }) };
const loadOriginal = (...args) => calls.push(args);
await jumpToQuotedMessage({ sourceBubble, messageId: "original", loadOriginal, reducedMotion: true });
assert.deepEqual(calls, [{ block: "center", behavior: "instant" }]);
assert.ok(items.has("sayup-message-highlight"));
await jumpToQuotedMessage({ sourceBubble, messageId: "older", loadOriginal });
assert.deepEqual(calls.at(-1), ["older", 25, 2400]);

const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const swipe = app.match(/const finishTouchGesture = ([\s\S]+?);\n\n    const quoteMessage/)[1];
function completeSwipe({ x, y, isMine = false, longPress = false }) {
  let ripple, replies = 0;
  const start = { current: { x: 100, y: 100 } };
  const finishTouchGesture = runInNewContext(swipe, {
    swipeStartRef: start,
    clearLongPress() {},
    longPressTriggeredRef: { current: longPress },
    isMine,
    setReplyRipple: (value) => { ripple = value; },
    rippleSequence: { current: 0 },
    quoteMessage() { replies++; },
    window: { navigator: {} },
  });
  finishTouchGesture({ changedTouches: [{ clientX: x, clientY: y }] });
  assert.equal(start.current, null);
  return { ripple, replies };
}
assert.deepEqual(completeSwipe({ x: 170, y: 105 }), { ripple: 1, replies: 1 });
assert.deepEqual(completeSwipe({ x: 30, y: 105, isMine: true }), { ripple: 1, replies: 1 });
assert.deepEqual(completeSwipe({ x: 180, y: 170 }), { ripple: undefined, replies: 0 });
assert.deepEqual(completeSwipe({ x: 180, y: 100, longPress: true }), { ripple: undefined, replies: 0 });
assert.match(app, /highlightedMessageId === message.id \? "sayup-quoted-target"/);
