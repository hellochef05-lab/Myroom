import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const start = app.indexOf("const showSubscriptionData =");
const end = app.indexOf("const privateRoomId =", start);
assert.ok(start !== -1 && end > start);

function mount({ authMode, client = null, subscribeOpen = false, hidden = false }) {
  const requests = [];
  const intervals = new Set();
  const cleanups = [];
  const window = Object.assign(new EventTarget(), {
    setInterval(callback) { intervals.add(callback); return callback; },
    clearInterval(callback) { intervals.delete(callback); },
  });
  const document = Object.assign(new EventTarget(), { hidden });

  runInNewContext(app.slice(start, end), {
    authMode, client, subscribeOpen, window, document,
    navigator: { onLine: true },
    useEffect(callback) { cleanups.push(callback()); },
    paymentSettingsRefreshInFlightRef: { current: false },
    plansRefreshInFlightRef: { current: false },
    API_BASE: "https://example.test",
    apiFetch: async (url) => { requests.push(new URL(url).pathname); return { ok: false }; },
  });

  return { requests, intervals, document, close() { cleanups.forEach((cleanup) => cleanup?.()); } };
}

assert.deepEqual(mount({ authMode: "login" }).requests, []);
assert.deepEqual(mount({ authMode: "signup", client: {} }).requests, []);
const signup = mount({ authMode: "signup" });
assert.deepEqual(signup.requests, ["/api/payment-settings", "/api/plans"]);
assert.equal(signup.intervals.size, 2);
signup.close();
assert.equal(signup.intervals.size, 0);
const payment = mount({ authMode: "login", subscribeOpen: true, hidden: true });
assert.deepEqual(payment.requests, []);
payment.document.hidden = false;
payment.document.dispatchEvent(new Event("visibilitychange"));
assert.deepEqual(payment.requests, ["/api/payment-settings", "/api/plans"]);
payment.close();
