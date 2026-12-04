import emojiRegex from "emoji-regex";

export const chatReactions = [
  { type: "love", emoji: "❤️", label: "Love" },
  { type: "like", emoji: "👍", label: "Like" },
  { type: "haha", emoji: "😂", label: "Laugh" },
  { type: "wow", emoji: "😮", label: "Wow" },
  { type: "sad", emoji: "😢", label: "Sad" },
  { type: "pray", emoji: "🙏", label: "Thank you" },
  { type: "angry", emoji: "😠", label: "Angry" },
];

export const quickChatReactions = chatReactions.filter(({ type }) => type !== "pray");

export const roseEmoji = "🌹";

export function hasLovePhrase(text) {
  return typeof text === "string" && /\b(?:love\s+you|(?:love|luv|lv)\s+u)\b/i.test(text);
}

export function getMessageTextWithRose(text) {
  return hasLovePhrase(text) && !text.includes(roseEmoji) ? `${text} ${roseEmoji}` : text;
}

export function getEmojiOnly(text) {
  const value = typeof text === "string" ? text.trim() : "";
  if (!value) return [];
  const pattern = emojiRegex();
  const emoji = value.match(pattern) || [];
  return value.replace(pattern, "").trim() ? [] : emoji;
}

export function getReactionType(emoji) {
  if (getEmojiOnly(emoji)[0] !== emoji) return null;
  const unqualified = emoji.replaceAll("\uFE0F", "");
  const quick = chatReactions.find((item) => item.emoji.replaceAll("\uFE0F", "") === unqualified);
  return quick?.type || `emoji_${[...emoji].map((symbol) => symbol.codePointAt(0).toString(36)).join("_")}`;
}

export function getReactionEmoji(type) {
  const quick = chatReactions.find((item) => item.type === type);
  if (quick) return quick.emoji;
  if (typeof type !== "string" || !/^emoji_(?:[0-9a-z]{1,4}_){0,15}[0-9a-z]{1,4}$/.test(type)) return null;
  const points = type.slice(6).split("_").map((symbol) => Number.parseInt(symbol, 36));
  if (points.some((point) => point > 0x10ffff)) return null;
  const emoji = String.fromCodePoint(...points);
  return getEmojiOnly(emoji)[0] === emoji ? emoji : null;
}
