import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { isCandidateForDescription, isFreshCallRelay } from "../src/callNetwork.js";

const source = readFileSync("src/App.jsx", "utf8");
const start = source.indexOf("    const onSignal = async (data) => {");
const end = source.indexOf('\n    s.on("signal", onSignal);', start);
const callIdRef = { current: "latest-call" };
const signalingPeerRef = { current: null };
const iceQueueRef = { current: [] };
const pendingOfferRef = { current: null };
const rings = [];
let cleanups = 0;
const onSignal = runInNewContext(source.slice(start, end) + "\nonSignal", {
  callAttemptRef: { current: 1 }, callIdRef, iceQueueRef, pendingOfferRef,
  isCallerRef: { current: false }, answeringRef: { current: false }, callActiveRef: { current: false },
  acceptedRef: { current: false }, incomingRoutesRef: { current: null },
  pcRef: signalingPeerRef, isCandidateForDescription, isFreshCallRelay, callRoutesRef: {current:null}, RTCIceCandidate: function (candidate) { Object.assign(this, candidate); },
  cleanupCall() { cleanups++; callIdRef.current = null; },
  loadCallIceConfig: async () => null,
  setIncoming: call => rings.push(call), setRemoteName() {}, setCallType() {}, console,
});

await onSignal({ type: "hangup", callId: "previous-call" });
assert.equal(cleanups, 0, "a delayed hangup from the previous call cannot end a redial");
await onSignal({ type: "ice", callId: "previous-call", candidate: { candidate: "old route" } });
assert.equal(iceQueueRef.current.length, 0, "a stale route cannot reach the new peer");
await onSignal({ type: "offer", callId: "previous-call", offer: {} });
assert.equal(pendingOfferRef.current, null);
await onSignal({ type: "ice", callId: "latest-call", candidate: { candidate: "current route" } });
assert.equal(iceQueueRef.current.length, 1);
await onSignal({ type: "hangup", callId: "latest-call" });
assert.equal(cleanups, 1);
await onSignal({ type: "ice", callId: "latest-call", candidate: { candidate: "late route" } });
assert.equal(iceQueueRef.current.length, 1, "idle rooms ignore ICE after hangup");
await onSignal({ type: "call", callId: "incoming-call", callType: "audio" });
assert.equal(callIdRef.current, "incoming-call");
assert.equal(rings.length, 1);
await onSignal({ type: "offer", callId: "incoming-call", offer: {} });
await onSignal({ type: "call", callId: "replacement-call", callType: "audio" });
assert.equal(pendingOfferRef.current, null, "a fresh ring replaces an unanswered offer");
await onSignal({ type: "hangup", callId: "incoming-call" });
assert.equal(cleanups, 1);
await onSignal({ type: "hangup" });
assert.equal(cleanups, 2, "unscoped legacy and room-policy hangups still work");

await onSignal({ type: "call", callId: "restart-test", callType: "audio" });
const added = [];
const signalingPeer = {
  remoteDescription: { sdp: "a=ice-ufrag:old" },
  addIceCandidate: async candidate => added.push(candidate.usernameFragment),
};
signalingPeerRef.current = signalingPeer;
await onSignal({ type: "ice", callId: "restart-test", candidate: { usernameFragment: "next" } });
assert.equal(added.length, 0, "a restart candidate must wait for its SDP");
const flushStart = source.indexOf("  const flushRemoteIce =");
const flushEnd = source.indexOf("  const handleOffer =", flushStart);
const flushRemoteIce = runInNewContext(source.slice(flushStart, flushEnd) + "\nflushRemoteIce", {
  pcRef: signalingPeerRef, iceQueueRef, isCandidateForDescription, console,
});
await flushRemoteIce(signalingPeer);
assert.equal(added.length, 0);
signalingPeer.remoteDescription = { sdp: "a=ice-ufrag:next" };
await flushRemoteIce(signalingPeer);
assert.deepEqual(added, ["next"]);
assert.equal(iceQueueRef.current.length, 0);

const repairStart = source.indexOf("  const repairMicrophone = async");
const repairEnd = source.indexOf("  const cleanupCall =", repairStart);
const peerRef = { current: { signalingState: "stable" } };
const repairInFlight = { current: false };
let releaseMic;
let stopped = 0;
const repairMicrophone = runInNewContext(source.slice(repairStart, repairEnd) + "\nrepairMicrophone", {
  pcRef: peerRef, audioRepairInFlightRef: repairInFlight,
  userMutedRef: { current: false }, callActiveRef: { current: true },
  lastAudioRepairAtRef: { current: 0 }, localStreamRef: { current: null },
  findSenderByKind() {}, preferredAudioConstraints: {}, console: { warn() {} },
  navigator: { mediaDevices: { getUserMedia: () => new Promise(resolve => { releaseMic = resolve; }) } },
  replaceLocalAudioTrack() { assert.fail("the ended call's microphone must not attach to the new call"); },
});
const repair = repairMicrophone("test", true);
peerRef.current = { signalingState: "stable" };
releaseMic({ getTracks: () => [{ stop() { stopped++; } }] });
assert.equal(await repair, false);
assert.equal(stopped, 1, "release media acquired after the previous call ended");
assert.equal(repairInFlight.current, true, "old microphone work must not reset the new call's repair state");
