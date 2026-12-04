import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createCallRelay } from "../server/callRelay.js";
import { getRelayServers } from "../src/callNetwork.js";

assert.equal(createCallRelay({}), null);
const servers = [{ urls: "turns:relay.example:443", username: "ephemeral", credential: "test" }];
let now = 0;
let requests = 0;
let available = true;
const issue = createCallRelay({
  keyId: "test-key",
  apiToken: "test-token",
  now: () => now,
  fetchImpl: async (url, options) => {
    requests++;
    assert.equal(url, "https://rtc.live.cloudflare.com/v1/turn/keys/test-key/credentials/generate-ice-servers");
    assert.equal(options.headers.Authorization, "Bearer test-token");
    assert.deepEqual(JSON.parse(options.body), { ttl: 3600 });
    return { ok: available, json: async () => ({ iceServers: servers }) };
  },
});
const first = issue("first-device");
assert.equal(issue("first-device"), first);
assert.deepEqual(await first, servers);
assert.equal(requests, 1);
await issue("second-device");
assert.equal(requests, 2);
now = 3_301_000;
available = false;
await assert.rejects(issue("first-device"), /unavailable/);
available = true;
await issue("first-device");
assert.equal(requests, 4, "expired and failed credentials can be replaced");

const app = readFileSync("src/App.jsx", "utf8");
const start = app.indexOf("  const prepareCallRoutes = async");
const end = app.indexOf("  const findSenderByKind =", start);
const configurations = [];
const peer = { setConfiguration: config => configurations.push(config), getConfiguration: () => ({ iceCandidatePoolSize: 4 }) };
const bundled = [{ urls: "stun:fallback.example" }];
const prepare = runInNewContext(app.slice(start, end) + "\nprepareCallRoutes", {
  pcRef: { current: peer }, iceServersRef: { current: bundled }, relayServersRef: { current: [] },
  defaultIceServers: bundled, turnServers: [], getRelayServers,
  mergeIceServers: (...groups) => groups.flat(),
});
assert.equal(await prepare(peer, Promise.resolve({ iceServers: [] }), true), false);
assert.equal(configurations.at(-1).iceTransportPolicy, "all", "do not force relay without managed credentials");
assert.equal(await prepare(peer, Promise.resolve({ iceServers: servers }), false), false);
assert.equal(configurations.at(-1).iceTransportPolicy, "all", "initial negotiation can still connect directly");
assert.equal(await prepare(peer, Promise.resolve({ iceServers: servers }), true), true);
assert.equal(configurations.at(-1).iceTransportPolicy, "relay");
assert.deepEqual(configurations.at(-1).iceServers, getRelayServers(servers));
