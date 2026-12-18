import test from "node:test";
import assert from "node:assert/strict";
import { createTurnixRelay } from "../server/callRelay.js";

const iceServers = [
  { urls: ["stun:stun.example:3478"] },
  { urls: ["turn:relay.example:3478?transport=udp", "turns:relay.example:443?transport=tcp"],
    username: "ephemeral", credential: "temporary", extra: "discard" },
];
const expected = [
  iceServers[0],
  { urls: iceServers[1].urls, username: "ephemeral", credential: "temporary" },
];
const time = Date.parse("2026-01-01T00:00:00Z");
const expectedRoutes = expiry => ({ iceServers: expected, expiresAt: new Date(expiry).toISOString() });

test("Turnix is optional and returns only short-lived ICE server data", async () => {
  assert.equal(createTurnixRelay({}), null);
  let requests = 0;
  const issue = createTurnixRelay({
    apiToken: "test-token",
    now: () => time,
    fetchImpl: async (url, options) => {
      requests++;
      assert.equal(url, "https://turnix.io/api/v1/credentials/ice");
      assert.equal(options.method, "POST");
      assert.equal(options.headers.Authorization, "Bearer test-token");
      assert.deepEqual(JSON.parse(options.body), { ttl: 3600 });
      assert.ok(options.signal instanceof AbortSignal);
      return { ok: true, json: async () => ({
        iceServers, expiresAt: new Date(time + 3_600_000).toISOString(), apiToken: "test-token",
      }) };
    },
  });
  const first = issue("a");
  assert.equal(issue("a"), first, "concurrent requests are deduplicated");
  assert.deepEqual(await first, expectedRoutes(time + 3_600_000));
  assert.deepEqual(await issue("a"), expectedRoutes(time + 3_600_000));
  assert.equal(requests, 1);
  assert.deepEqual(await issue("b"), expectedRoutes(time + 3_600_000));
  assert.equal(requests, 2, "credentials remain per-device");
});

test("Turnix refreshes early based on actual expiry and recovers after quota or network errors", async () => {
  let now = time;
  let status = 200;
  let requests = 0;
  const issue = createTurnixRelay({
    apiToken: "test-token", now: () => now,
    fetchImpl: async () => {
      requests++;
      if (status === 0) throw new Error("Network unavailable");
      return { ok: status === 200, status, json: async () => ({
        iceServers, expiresAt: new Date(now + 120_000).toISOString(),
      }) };
    },
  });
  await issue("a");
  now += 59_999;
  await issue("a");
  assert.equal(requests, 1);
  now += 1;
  status = 429;
  await assert.rejects(issue("a"), /unavailable/);
  status = 401;
  await assert.rejects(issue("a"), /unavailable/);
  status = 0;
  await assert.rejects(issue("a"), /Network unavailable/);
  status = 200;
  assert.deepEqual(await issue("a"), expectedRoutes(now + 120_000));
  assert.equal(requests, 5);
});

test("Turnix rejects unusable or expired responses", async () => {
  const cases = [
    { iceServers: [iceServers[0]], expiresAt: new Date(time + 3_600_000).toISOString() },
    { iceServers: [{ urls: "turn:relay.example" }], expiresAt: new Date(time + 3_600_000).toISOString() },
    { iceServers, expiresAt: "invalid" },
    { iceServers, expiresAt: new Date(time - 1).toISOString() },
    { iceServers, expiresAt: new Date(time + 59_999).toISOString() },
  ];
  for (const body of cases) {
    const issue = createTurnixRelay({
      apiToken: "test-token", now: () => time,
      fetchImpl: async () => ({ ok: true, json: async () => body }),
    });
    await assert.rejects(issue("a"), /Invalid relay credentials/);
  }
});
