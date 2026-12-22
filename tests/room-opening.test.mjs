import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const start = app.indexOf("function WebRTCCall(");
const end = app.indexOf("  const overlayVisible", start);
assert.ok(start >= 0 && end > start, "room call initialization is available");
const mount = new Function("useRef", "useState", "useEffect", "reportAppError",
  app.slice(start, end) + "\n}\nreturn WebRTCCall({});");

test("the room's call controls mount and still report weak-network errors", () => {
  for (const [message, expected] of [["", []], ["Weak network", ["callRecovery"]]]) {
    const scheduled = [];
    const reports = [];
    mount(current => ({ current }),
      value => [value === "" ? message : value, () => {}],
      effect => scheduled.push(effect),
      code => reports.push(code));
    assert.equal(scheduled.length, 1);
    scheduled.forEach(run => run());
    assert.deepEqual(reports, expected);
  }
});
