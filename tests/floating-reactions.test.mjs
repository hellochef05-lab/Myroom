import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { showLocalReaction, subscribeToReactionFeedback } from "../src/reactionFeedback.js";
import { getEmojiOnly, getMessageTextWithRose, getReactionEmoji, getReactionType, hasLovePhrase, quickChatReactions, roseEmoji } from "../src/chatReactions.js";

const sourceUrl = new URL("../src/FloatingReactions.jsx", import.meta.url);
const source = readFileSync(sourceUrl, "utf8");
const { code } = transformSync(source, { loader: "jsx", jsx: "automatic", format: "cjs" });
const effects = [];
const motion = { matches: false };
const document = { hidden: false };
const sequence = { current: 0 };
const state = [[], null];
let hookIndex;
let timerId = 0;
const timers = new Map();
const listeners = new Map();
const channel = {
  on(type, handler) {
    listeners.set(type, handler);
    return { unsubscribe: () => listeners.delete(type) };
  },
};
const element = (type, props, key) => ({ type, props, key });
const imports = {
  "react/jsx-runtime": { Fragment: "fragment", jsx: element, jsxs: element },
  "./chatReactions.js": { getEmojiOnly, getReactionEmoji, hasLovePhrase, roseEmoji },
  "./reactionFeedback.js": { subscribeToReactionFeedback },
  react: {
    useEffect: (effect) => effects.push(effect),
    useRef: () => sequence,
    useState: () => {
      const index = hookIndex++;
      return [state[index], (update) => {
        state[index] = typeof update === "function" ? update(state[index]) : update;
      }];
    },
  },
};
const module = { exports: {} };
runInNewContext(code, {
  module,
  require: (name) => imports[name],
  window: {
    matchMedia: () => motion,
    setTimeout: (callback, delay) => {
      timers.set(++timerId, { callback, delay });
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
  },
  document,
});
const FloatingReactions = module.exports.default;
const renderEffects = () => {
  hookIndex = 0;
  return FloatingReactions({ channel }).props.children;
};
const render = () => renderEffects()[1];
const rose = () => renderEffects()[0];
const emit = (type, reaction) => listeners.get(type)?.({ reaction });
const send = (id, text) => listeners.get("message.new")?.({ message: { id, text, type: "regular" } });

render();
const dispose = effects[0]();
showLocalReaction(channel, "original", "me", "angry");
assert.equal(render().props.children.length, 1, "the sender plays the animation before Stream echoes it");
emit("reaction.new", { type: "angry", user_id: "me", message_id: "original" });
assert.equal(render().props.children.length, 1, "Stream's echo does not replay the sender's animation");
emit("reaction.new", { type: "love", user_id: "peer", message_id: "original" });
emit("reaction.deleted", { type: "angry", user_id: "me" });
emit("reaction.new", { type: "unrecognized" });
const firstTray = render();
assert.equal(firstTray.props["aria-hidden"], "true");
const children = firstTray.props.children;
assert.equal(children.length, 2, "new reactions from either user float once");
assert.equal(children[0].props.children.props.children, "😠");
assert.equal(children[1].props.children.props.children, "❤️");
children[0].props.onAnimationEnd();
assert.equal(render().props.children.length, 1, "a finished animation is removed");

motion.matches = true;
emit("reaction.new", { type: "wow" });
motion.matches = false;
document.hidden = true;
emit("reaction.new", { type: "wow" });
document.hidden = false;
assert.equal(render().props.children.length, 1, "skip animations in reduced motion and hidden tabs");

assert.equal(quickChatReactions.length, 6);
assert.equal(getReactionType("❤️"), "love", "reuse the existing reaction type for the same emoji");
assert.equal(getReactionEmoji(getReactionType("🧑🏽‍🍳")), "🧑🏽‍🍳");
assert.equal(getReactionEmoji(getReactionType("🇮🇳")), "🇮🇳");
assert.equal(getReactionEmoji(getReactionType("🫩")), "🫩");
assert.equal(getReactionType("a"), null);
assert.equal(getReactionEmoji("emoji_zzzz"), null);
assert.equal(getReactionEmoji("emoji_2p"), null);
emit("reaction.new", { type: getReactionType("🫶🏽") });
send("one", "🧑🏽‍🍳 🇮🇳");
send("one", "🧑🏽‍🍳 🇮🇳");
send("two", "Hello 🙂");
send("three", "123");
const currentEmojis = Array.from(render().props.children, (child) => child.props.children.props.children);
assert.deepEqual(currentEmojis, ["❤️", "🫶🏽", "🧑🏽‍🍳", "🇮🇳"]);
assert.deepEqual(getEmojiOnly("  2️⃣ 👍🏽  "), ["2️⃣", "👍🏽"]);

for (let i = 0; i < 6; i++) emit("reaction.new", { type: "haha" });
assert.equal(render().props.children.length, 4, "reaction bursts have a bounded number of animations");

send("not-a-phrase", "glove you and LV USA");
assert.equal(rose(), false);
assert.equal(getMessageTextWithRose("glove you and LV USA"), "glove you and LV USA");
assert.equal(getMessageTextWithRose("Love you 🌹"), "Love you 🌹", "an existing rose appears only once");
for (const [id, phrase] of [
  ["full", "I LOVE YOU"],
  ["short", "Love you!"],
  ["love-u", "love u"],
  ["luv-u", "Luv u"],
  ["mixed-case", "lUv U!"],
  ["abbreviated", "Good night, LV u ❤️"],
]) {
  send(id, phrase);
  assert.equal(getMessageTextWithRose(phrase), `${phrase} 🌹`, "the bubble and background recognize the same messages");
  assert.equal(rose().key, id);
  assert.equal(rose().props.children.props.children, "🌹");
  assert.equal(rose().props["aria-hidden"], "true");
  assert.deepEqual(Array.from(timers.values(), (timer) => timer.delay), [6000]);
}
const latestTimer = timerId;
send("abbreviated", "Good night, LV u ❤️");
assert.equal(timerId, latestTimer, "duplicate message events do not extend the display");
const { callback } = timers.get(latestTimer);
timers.delete(latestTimer);
callback();
assert.equal(rose(), false);
document.hidden = true;
send("background-room", "luv u");
assert.equal(rose().key, "background-room", "a connected room receives roses even while its tab is hidden");
assert.equal(render().props.children.length, 4, "a rose does not add a floating reaction");
document.hidden = false;
send("before-exit", "love you");
dispose();
assert.equal(listeners.size, 0, "leaving the room removes the subscription");
assert.equal(timers.size, 0, "leaving the room clears the rose timer");

const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const action = app.match(/    const addReaction = ([\s\S]+?)\n\n    const deleteSelectedMessage/)?.[1];
assert.ok(action, "the message actions use the live reaction picker handler");
const steps = [];
let finishRequest;
const selectedMessage = { id: "selected", own_reactions: [] };
const reactFromPicker = runInNewContext(action, {
  setActionsOpen: (open) => steps.push(open ? "open" : "close"),
  channel,
  channelCapabilities: { "send-reaction": true },
  client: { userID: "me" },
  message: selectedMessage,
  showLocalReaction: (_channel, id, user, type) => steps.push(`${id}:${user}:${type}`),
  context: {
    handleReaction: (type) => {
      steps.push(type);
      return new Promise((resolve) => { finishRequest = resolve; });
    },
  },
});
const add = reactFromPicker("like", {});
assert.deepEqual(steps, ["close", "selected:me:like", "like"], "the picker and animation respond before the request finishes");
finishRequest();
await add;

steps.length = 0;
selectedMessage.own_reactions = [{ type: "like", user_id: "me" }];
const remove = reactFromPicker("like", {});
assert.deepEqual(steps, ["close", "like"], "removing a reaction should not play an animation");
finishRequest();
await remove;
