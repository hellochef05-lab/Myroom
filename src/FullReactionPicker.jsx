import EmojiPicker from "emoji-picker-react";
import { getReactionType } from "./chatReactions.js";

export default function FullReactionPicker({ onReact }) {
  return (
    <EmojiPicker
      width="100%"
      height="100%"
      emojiStyle="native"
      autoFocusSearch={false}
      previewConfig={{ showPreview: false }}
      onEmojiClick={({ emoji }, event) => {
        const type = getReactionType(emoji);
        if (type) void onReact(type, event);
      }}
    />
  );
}
