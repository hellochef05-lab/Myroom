import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { callTransports, callFailureMessage } from '../src/callSignaling.js';
import { isCallTransportConnected } from '../src/callNetwork.js';

assert.deepEqual(callTransports(), ['polling', 'websocket']);
assert.match(callFailureMessage({ name: 'NotAllowedError' }, 'Instagram'), /Open Sayup in Chrome or Safari/);
assert.match(callFailureMessage({ name: 'NotAllowedError' }, 'Chrome'), /Allow microphone/);

const app = readFileSync('src/App.jsx', 'utf8');
const start = app.indexOf('  const armCallSetupDeadline =');
const end = app.indexOf('  const armConnectionRecovery =', start);
function attempt(peer, cancelled = false) {
  let timeout, deadline, signals = 0, cleaned = 0, retries=0;
  const alerts = [];
  const callAttemptRef = { current: 1 };
  const schedule = vm.runInNewContext(app.slice(start, end) + '\narmCallSetupDeadline', {
    setTimeout(fn, ms) { timeout = fn; deadline = ms; return 1; },
    callSetupTimerRef: { current: null }, callAttemptRef, pcRef: { current: peer },
    emitCallSignal(data) { assert.equal(data.type, 'hangup'); signals++; },
    roomId: 'room', cleanupCall() { cleaned++; },
    window: { alert: message => alerts.push(message) }, navigator: { userAgent: 'Instagram' }, callFailureMessage, isCallTransportConnected,
    setConnectionMessage() {}, armConnectionRecovery() { retries++; },
  });
  schedule();
  assert.equal(deadline, 30000);
  if (cancelled) callAttemptRef.current++;
  timeout();
  return { signals, cleaned, alerts, retries };
}
const failed = attempt({ connectionState: 'connecting' });
assert.equal(failed.signals, 0);
assert.equal(failed.cleaned, 0);
assert.equal(failed.alerts.length,0);
assert.equal(failed.retries,1);
assert.equal(attempt({ connectionState: 'connected' }).signals, 0);
assert.equal(attempt({ iceConnectionState: 'completed' }).signals, 0);
assert.equal(attempt({ connectionState: 'connecting', iceConnectionState: 'completed' }).retries, 1);
assert.equal(attempt({ connectionState: 'connecting' }, true).signals, 0);
console.log('Browser call recovery passed: HTTPS-first signaling, permission guidance and nonfatal call-setup timeout.');
