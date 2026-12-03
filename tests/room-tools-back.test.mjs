import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const css = readFileSync(new URL("../src/App.css", import.meta.url), "utf8");
const rules = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
  .filter(([, selectors]) => selectors.trim().split(",").some((rule) => rule.trim().endsWith(selector)))
  .map(([, , declarations]) => declarations);
const hub = rules(".sayup-hub-backdrop")[0];
const layer = (declarations) => Number(declarations.match(/z-index:\s*(\d+)/)?.[1] || 0);
assert.ok(layer(hub) > Math.max(...rules(".private-room-call-header").map(layer)));
assert.ok(layer(hub) > Math.max(...rules(".private-room-message-composer").map(layer)));
assert.ok(layer(hub) < layer(rules(".private-room-media-viewer")[0]));
assert.match(hub, /height: var\(--private-room-visible-height, 100dvh\)/);
assert.match(rules(".sayup-hub-header")[0], /flex: 0 0 auto/);

const source = readFileSync(new URL("../src/SayUpV2Hub.jsx", import.meta.url), "utf8");
const { code } = transformSync(source, { loader: "jsx", jsx: "automatic", format: "cjs" });
const module = { exports: {} };
const element = (type, props) => ({ type, props });
const imports = {
  "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: Symbol("Fragment") },
  react: {
    useEffect() {},
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
  },
  "./roomPresenceContext.js": { useRoomPresenceMembers: () => [] },
};
runInNewContext(code, { module, require: (name) => imports[name], localStorage: { getItem: () => null } });
let closed = 0;
const dialog = module.exports.default({ open: true, room: "1234", onClose: () => { closed++; } });
const [header] = dialog.props.children.props.children;
const [back] = header.props.children;
assert.equal(back.type, "button");
assert.equal(back.props["aria-label"], "Back to chat");
back.props.onClick();
assert.equal(closed, 1);
