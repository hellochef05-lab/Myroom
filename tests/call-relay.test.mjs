import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { isFreshCallRelay, selectCallIceConfig, getRelayServers, waitForCallRoutes } from "../src/callNetwork.js";

const now = Date.now();
const stun = [{ urls: "stun:stun.example" }];
const fallback = [{ urls: "turn:backup.example", username: "public", credential: "public" }];
const servers = [{ urls: "turns:relay.example:443", username: "ephemeral", credential: "test" }];
const fresh = { iceServers: servers, relayConfigured: true, expiresAt: new Date(now + 3600000).toISOString() };
const expired = { ...fresh, expiresAt: new Date(now - 1).toISOString() };
const nearExpiry = { ...fresh, expiresAt: new Date(now + 30000).toISOString() };
assert.equal(isFreshCallRelay(fresh, now), true);
for (const data of [null, expired, nearExpiry, { ...fresh, expiresAt: undefined }, { ...fresh, iceServers: [] }]) {
  assert.equal(isFreshCallRelay(data, now), false);
  assert.deepEqual(selectCallIceConfig(data, stun, fallback, true, now), {
    iceServers: [...stun, ...fallback], iceTransportPolicy: "all",
  });
}
assert.deepEqual(selectCallIceConfig(fresh, stun, fallback, false, now), {
  iceServers: [...servers, ...stun], iceTransportPolicy: "all",
}, "use only managed TURN when available, but allow direct ICE");
assert.deepEqual(selectCallIceConfig(fresh, stun, fallback, true, now), {
  iceServers: getRelayServers(servers), iceTransportPolicy: "relay",
}, "forced retry uses fresh managed credentials");

const app = readFileSync("src/App.jsx", "utf8");
const start = app.indexOf("  const prepareCallRoutes = async");
const end = app.indexOf("  const findSenderByKind =", start);
const configurations = [];
const peer = { setConfiguration: config => configurations.push(config), getConfiguration: () => ({ bundlePolicy: "max-bundle" }) };
const callRoutesRef = { current: null };
let refreshes = 0;
const prepare = runInNewContext(app.slice(start, end) + "\nprepareCallRoutes", {
  pcRef: { current: peer }, callRoutesRef, publicStunServers: stun, fallbackTurnServers: fallback,
  isFreshCallRelay, selectCallIceConfig, waitForCallRoutes,
  loadCallIceConfig: async () => { refreshes++; return fresh; },
});
assert.equal(await prepare(peer, Promise.resolve({ iceServers: [], relayConfigured: false }), true), false);
assert.equal(configurations.at(-1).iceTransportPolicy, "all");
assert.equal(await prepare(peer, Promise.resolve(fresh), false), false);
assert.deepEqual(configurations.at(-1).iceServers, [...servers, ...stun]);
assert.equal(await prepare(peer, Promise.resolve(fresh), true), true);
assert.deepEqual(configurations.at(-1).iceServers, getRelayServers(servers));
assert.equal(await prepare(peer, Promise.reject(new Error("offline")), true), true, "reuse only still-valid routes");
callRoutesRef.current = expired;
assert.equal(await prepare(peer, Promise.reject(new Error("offline")), true), false, "never force an expired relay");
assert.deepEqual(configurations.at(-1).iceServers, [...stun, ...fallback]);
assert.equal(await prepare(peer, Promise.resolve(expired), true), true, "refresh an expired incoming-call prewarm");
assert.equal(refreshes, 1);
assert.deepEqual(configurations.at(-1).iceServers, getRelayServers(servers));
assert.equal(await prepare(peer, undefined, true, true), false, "a stalled managed-only negotiation may use backup");
assert.deepEqual(configurations.at(-1).iceServers, [...stun, ...fallback]);
assert.equal(refreshes, 1, "backup attempt does not request unnecessary credentials");

// Verify the actual backend route still protects managed credentials.
const server = readFileSync("server/index.js", "utf8");
const routeStart = server.indexOf("function sendCallRoutes(");
const routeEnd = server.indexOf("/*", routeStart);
const handlers = {};
let issued = 0;
runInNewContext(server.slice(routeStart, routeEnd), {
  app: { get: (path, fn) => { handlers.get = fn; }, post: (path, fn) => { handlers.post = fn; } },
  issueCallRelay: async () => { issued++; return fresh; },
  managedCallRelayCheck: "ready",
  readDB: () => ({ devices: [{ id: "device", deviceId: "registered", accessKey: "key", status: "active" }] }),
  getActiveUserByAccessKey: (_db, key) => key === "key" ? { user: { accessKey: key } } : { status: 401, error: "Invalid" },
  sameValue: (a, b) => a === b,
  console,
});
function response() {
  return { statusCode: 200, set() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
}
const publicResponse = response();
handlers.get({}, publicResponse);
assert.equal(publicResponse.body.iceServers.length, 0);
assert.equal(publicResponse.body.relayConfigured, false);
const denied = response();
await handlers.post({ body: { accessKey: "key", deviceId: "unregistered" } }, denied);
assert.equal(denied.statusCode, 403);
assert.equal(issued, 0);
const allowed = response();
await handlers.post({ body: { accessKey: "key", deviceId: "registered" } }, allowed);
assert.equal(allowed.statusCode, 200);
assert.equal(allowed.body.expiresAt, fresh.expiresAt);
assert.equal(allowed.body.iceServers, servers);
assert.equal(issued, 1);
