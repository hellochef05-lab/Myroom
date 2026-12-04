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
assert.deepEqual(calls.at(-1), ["older", 25, 3200]);

const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const swipe = app.match(/const finishTouchGesture = ([\s\S]+?);\n\n    const quoteMessage/)[1];
function completeSwipe({ x, y, isMine = false, longPress = false, moves = [] }) {
  let ripple, replies = 0;
  const start = { current: { x: 100, y: 100 } };
  const drag = app.match(/const resetReplyDrag = ([\s\S]+?)    const finishTouchGesture/)[0].split("    const finishTouchGesture")[0];
  const transforms = [];
  const properties = new Map();
  const { finishTouchGesture, trackTouchLongPressMovement } = runInNewContext(
    drag + "const finishTouchGesture = " + swipe + "; ({ finishTouchGesture, trackTouchLongPressMovement })", {
    swipeStartRef: start,
    clearLongPress() {},
    longPressTriggeredRef: { current: longPress },
    isMine,
    setReplyRipple: (value) => { ripple = value; },
    rippleSequence: { current: 0 },
    quoteMessage() { replies++; },
    window: { navigator: {} },
    messageBubbleRef: { current: {
      classList: { add() {}, remove() {} },
      style: {
        setProperty: (name, value) => { properties.set(name, value); transforms.push(value); },
        removeProperty: (name) => properties.delete(name),
      },
    } },
  });
  for (const [clientX, clientY] of moves) {
    trackTouchLongPressMovement({ touches: [{ clientX, clientY }] });
  }
  finishTouchGesture({ changedTouches: [{ clientX: x, clientY: y }] });
  assert.equal(start.current, null);
  assert.equal(properties.size, 0, "the bubble returns to its resting position");
  return moves.length ? { ripple, replies, transforms } : { ripple, replies };
}
assert.deepEqual(completeSwipe({ x: 170, y: 105 }), { ripple: 1, replies: 1 });
assert.deepEqual(completeSwipe({ x: 30, y: 105, isMine: true }), { ripple: 1, replies: 1 });
assert.deepEqual(completeSwipe({ x: 180, y: 170 }), { ripple: undefined, replies: 0 });
assert.deepEqual(completeSwipe({ x: 180, y: 100, longPress: true }), { ripple: undefined, replies: 0 });
assert.match(app, /highlightedMessageId === message.id \? "sayup-quoted-target"/);
assert.deepEqual(
  completeSwipe({ x: 180, y: 101, moves: [[120, 102], [180, 101]] }),
  { ripple: 1, replies: 1, transforms: ["translateX(11px)", "translateX(36px)"] },
);
assert.deepEqual(
  completeSwipe({ x: 20, y: 103, isMine: true, moves: [[80, 102], [20, 103]] }),
  { ripple: 1, replies: 1, transforms: ["translateX(-11px)", "translateX(-36px)"] },
);
assert.deepEqual(
  completeSwipe({ x: 180, y: 103, moves: [[102, 125], [180, 103]] }),
  { ripple: undefined, replies: 0, transforms: [] },
);

const quoteAction = app.match(/const quoteMessage = ([\s\S]+?);\n\n    const openQuotedMessage/)[1];
function selectReply({ inThread = false, hasTextarea = true } = {}) {
  const steps = [];
  const original = { id: "reply-target" };
  const composer = {
    querySelector(selector) {
      assert.equal(selector, "textarea:not([disabled]):not([readonly])");
      if (hasTextarea) return {
        focus(options) {
          assert.equal(options.preventScroll, true);
          steps.push(inThread ? "focus thread" : "focus room");
        },
      };
    },
  };
  const runReply = runInNewContext(quoteAction, {
    message: original,
    messageComposer: {
      setQuotedMessage(message) {
        assert.equal(message, original);
        steps.push("quote");
      },
    },
    setActionsOpen: (open) => { assert.equal(open, false); steps.push("close actions"); },
    messageBubbleRef: {
      current: {
        closest(selector) {
          if (selector === ".str-chat__thread") return inThread ? composer : null;
          assert.equal(selector, ".private-room-chat-shell");
          assert.equal(inThread, false);
          return { querySelector: () => composer };
        },
      },
    },
  });
  runReply();
  return steps;
}

assert.deepEqual(selectReply(), ["quote", "close actions", "focus room"], "focus must happen synchronously during the reply gesture");
assert.deepEqual(selectReply({ inThread: true }), ["quote", "close actions", "focus thread"]);
assert.deepEqual(selectReply({ hasTextarea: false }), ["quote", "close actions"]);
