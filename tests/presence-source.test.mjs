import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
// Exercise the production hook with a failed auxiliary backend but a working
// chat connection. A global connection cannot establish room presence.
const effects = [], requests = [], callbacks = new Map(), memberCallbacks = new Map();
let snapshot = { roomId: null, members: [] };
let now = Date.parse('2026-11-26T12:00:00Z');
let heartbeat;
let timeoutId = 0;
const timers = new Map();
const source = fs.readFileSync('src/useRoomPresence.js', 'utf8').replace(/^import .*;\n/gm, '').replaceAll('export function', 'function');
const surface = { addEventListener() {}, removeEventListener() {} };
const bob = { user: { id: 'bob', name: 'Bob' } };
const channel = { cid: 'messaging:r', state: { members: { bob } }, on(type, fn) { memberCallbacks.set(type, fn); return { unsubscribe() { memberCallbacks.delete(type); } }; } };
const client = {
  wsConnection: { isHealthy: true },
  on(type, fn) { callbacks.set(type, fn); return { unsubscribe() { callbacks.delete(type); } }; },
  async queryUsers(filter, sort, options) {
    requests.push({ filter, options }); return { users: [{ id: 'bob', name: 'Bob', online: true }] };
  },
};
let merge = (_, history) => history;
if (fs.existsSync('src/presenceState.js')) merge = (await import('../src/presenceState.js')).mergeRoomPresence;
const hook = vm.runInNewContext(source + '\nuseRoomPresence', {
  useState: () => [snapshot, value => { snapshot = value; }], useEffect: fn => effects.push(fn),
  mergeRoomPresence: merge, document: { ...surface, hidden: false }, window: surface,
  navigator: { onLine: true }, crypto: { randomUUID: () => '12345678-1234-1234-1234-123456789abc' },
  AbortSignal, AbortController, Date: class extends Date { static now() { return now; } }, Intl, Map, Set,
  setInterval: callback => { heartbeat = callback; return 1; }, clearInterval() {}, setTimeout: (callback, delay) => { timers.set(++timeoutId, { callback, delay }); return timeoutId; },
  clearTimeout: id => timers.delete(id),
  fetch: async () => presenceResponse,
});
let presenceResponse = { ok: false, status: 503 };
hook({ apiBase: '', accessKey: 'a', deviceId: 'd', roomId: 'r', name: 'Alice', client, channel });
const cleanup = effects[0]();
await new Promise(resolve => setImmediate(resolve));
assert.equal(snapshot.members.find(member => member.userId === 'bob')?.isOnline, undefined,
  'a failed heartbeat cannot promote a global Stream connection to room presence');
assert.equal(requests[0].options.presence, true);
now += 45000;
heartbeat();
await new Promise(resolve => setImmediate(resolve));
assert.notEqual(snapshot.members.find(member => member.userId === 'bob')?.isOnline, true,
  'an old live-only status cannot keep someone online indefinitely');
callbacks.get('user.presence.changed')({ user: { id: 'bob', name: 'Bob', online: false, last_active: '2026-11-14T12:00:00Z' } });
assert.equal(snapshot.members.find(member => member.userId === 'bob').isOnline, false);
let resolveStale;
client.queryUsers = () => new Promise(resolve => { resolveStale = resolve; });
callbacks.get('connection.recovered')();
callbacks.get('user.presence.changed')({ user: { id: 'bob', name: 'Bob', online: false } });
resolveStale({ users: [{ id: 'bob', name: 'Bob', online: true }] });
await new Promise(resolve => setImmediate(resolve));
assert.equal(snapshot.members.find(member => member.userId === 'bob').isOnline, false, 'late query cannot overwrite a newer offline event');
callbacks.get('user.presence.changed')({ user: { id: 'outsider', online: true } });
assert.equal(snapshot.members.some(member => member.userId === 'outsider'), false);
channel.state.members = {};
memberCallbacks.get('member.removed')();
assert.equal(snapshot.members.length, 0, 'former room members must not remain displayed');
cleanup();
assert.equal(callbacks.size, 0);
assert.equal(memberCallbacks.size, 0);

// A quick rejoin can open before Stream finishes loading the room roster.
// Reuse the already authenticated room heartbeat as soon as the roster arrives.
let finishLiveQuery;
client.queryUsers = () => new Promise(resolve => { finishLiveQuery = resolve; });
presenceResponse = { ok: true, json: async () => ({ members: [{ userId: 'bob', name: 'Bob', isOnline: true, lastSeenAt: new Date(now - 40000).toISOString() }] }) };
const cleanupRejoin = effects[0]();
await new Promise(resolve => setImmediate(resolve));
assert.equal(snapshot.members.length, 0);
channel.state.members = { bob };
callbacks.get('channels.queried')?.({ queriedChannels: { channels: [{ channel: { cid: 'messaging:other' } }] } });
assert.equal(snapshot.members.length, 0, 'another room query cannot publish this room’s presence');
callbacks.get('channels.queried')?.({ queriedChannels: { channels: [{ channel: { cid: channel.cid } }] } });
assert.equal(snapshot.members.find(member => member.userId === 'bob')?.isOnline, true,
  'the rejoined room shows confirmed presence immediately when its roster arrives');
const expiry = [...timers.values()].find(timer => timer.delay === 5000);
assert.ok(expiry, 'the cached online state expires when the last heartbeat is 45 seconds old');
now += 5000;
expiry.callback();
const expiredMember = snapshot.members.find(member => member.userId === 'bob');
assert.equal(expiredMember.isOnline, undefined, 'no new server response is required to clear stale online');
assert.ok(expiredMember.lastSeenAt, 'last seen remains available after expiry');
finishLiveQuery({ users: [] });
await new Promise(resolve => setImmediate(resolve));
cleanupRejoin();
console.log('Presence source passed: live chat works despite backend failure, presence events update immediately and subscriptions clean up.');
