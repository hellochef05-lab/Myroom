import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {callVideoConstraints} from '../src/callNetwork.js';

const source = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const handler = source.split('  const switchCamera = async () => {')[1].split('\n  return (')[0];
const createSwitch = new Function(
  'callType', 'cameraOff', 'localStreamRef', 'pcRef', 'facingMode', 'navigator',
  'callVideoConstraints', 'setFacingMode', 'localVideoRef', 'console', 'showAppError',
  'cameraSwitchRef', 'setCameraOff', 'return async () => {' + handler,
);

function mockCall(capture, replace) {
  const video = (side) => ({
    kind: 'video', readyState: 'live',
    getSettings: () => ({facingMode: side, deviceId: side}),
    stop() { this.readyState = 'ended'; },
  });
  const original = video('user');
  const audio = {kind: 'audio', readyState: 'live', stop() { this.readyState = 'ended'; }};
  let tracks = [audio, original];
  const stream = {
    getVideoTracks: () => tracks.filter(t => t.kind === 'video'),
    removeTrack: t => { tracks = tracks.filter(x => x !== t); },
    addTrack: t => { tracks.push(t); },
  };
  const sender = {
    track: original,
    async replaceTrack(track) {
      await replace?.(track);
      this.track = track;
    },
  };
  const pcRef = {current: {signalingState: 'stable', getSenders: () => [sender]}};
  const localStreamRef = {current: stream}, localVideoRef = {current: {srcObject: stream}};
  const attempts = [], alerts = [];
  let facing = 'user', off = false;
  const navigator = {mediaDevices: {async getUserMedia({video: constraints, audio: requestedAudio}) {
    assert.equal(requestedAudio, false);
    const side = constraints.facingMode.exact ?? constraints.facingMode.ideal;
    attempts.push(side);
    if (original.readyState === 'live') throw new DOMException('camera in use', 'NotReadableError');
    const track = capture ? await capture(side, video, pcRef, localStreamRef) : video(side);
    return {getVideoTracks: () => [track], getTracks: () => [track]};
  }}};
  const switchCamera = createSwitch('video', false, localStreamRef, pcRef, 'user', navigator,
    callVideoConstraints, side => { facing = side; }, localVideoRef, {error() {}},
    (_code, message) => alerts.push(message), {current: null}, value => { off = value; });
  return {switchCamera, sender, original, audio, stream, attempts, alerts, facing: () => facing, off: () => off};
}

test('switches on a single-capture phone without touching audio', async () => {
  const call = mockCall();
  await call.switchCamera();
  assert.equal(call.facing(), 'environment');
  assert.equal(call.sender.track.getSettings().facingMode, 'environment');
  assert.equal(call.audio.readyState, 'live');
  assert.deepEqual(call.alerts, []);
});

test('restores front camera if the device cannot open the rear camera', async () => {
  const call = mockCall((side, video) => {
    if (side === 'environment') throw new DOMException('no rear camera', 'OverconstrainedError');
    return video(side);
  });
  await call.switchCamera();
  assert.deepEqual(call.attempts, ['environment', 'user']);
  assert.equal(call.sender.track.getSettings().facingMode, 'user');
  assert.notEqual(call.sender.track, call.original);
  assert.equal(call.audio.readyState, 'live');
  assert.equal(call.alerts.length, 1);
});

test('stops an acquired camera and restores front if the sender rejects the replacement', async () => {
  let rejected;
  const call = mockCall(null, async track => {
    if (track.getSettings().facingMode === 'environment') {
      rejected = track;
      throw new Error('Cannot replace video');
    }
  });
  await call.switchCamera();
  assert.equal(rejected?.readyState, 'ended');
  assert.equal(call.sender.track.getSettings().facingMode, 'user');
});

test('stops a new camera if the call closes while asking for it', async () => {
  let acquired;
  const call = mockCall(async (side, video, pc, stream) => {
    pc.current = null;
    stream.current = null;
    return acquired = video(side);
  });
  await call.switchCamera();
  assert.equal(acquired?.readyState, 'ended');
  assert.equal(call.sender.track, call.original);
  assert.deepEqual(call.alerts, []);
});
