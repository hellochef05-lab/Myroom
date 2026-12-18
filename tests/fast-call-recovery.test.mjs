import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { isCallTransportConnected } from '../src/callNetwork.js';
const source=fs.readFileSync('src/App.jsx','utf8');
const start=source.indexOf('  const armConnectionRecovery =');
const end=source.indexOf('  const restartIceAndRenegotiate =',start);
const callbacks=[],delays=[];let restarts=0;
const peer={connectionState:'connecting',iceConnectionState:'checking',signalingState:'stable'};
const pcRef={current:peer},generation={current:0},used={current:false};
const arm=vm.runInNewContext(source.slice(start,end)+'\narmConnectionRecovery',{
 connectionAttemptTimeoutRef:{current:null},callAttemptRef:generation,pcRef,fastRecoveryUsedRef:used,isCallTransportConnected,
 setTimeout(cb,delay){callbacks.push(cb);delays.push(delay);return callbacks.length;},clearTimeout(){},restartIceAndRenegotiate(){restarts++;},
});
arm('first');assert.equal(delays.at(-1),3000);callbacks.at(-1)();assert.equal(restarts,1);
arm('retry');assert.equal(delays.at(-1),8000);callbacks.at(-1)();assert.equal(restarts,2);
used.current=false;peer.connectionState='connected';arm('connected');callbacks.at(-1)();assert.equal(restarts,2);
peer.connectionState='connecting';arm('cancelled');generation.current++;callbacks.at(-1)();assert.equal(restarts,2);
arm('replaced-peer');pcRef.current={...peer};callbacks.at(-1)();assert.equal(restarts,2);
pcRef.current=peer;peer.signalingState='closed';arm('closed');callbacks.at(-1)();assert.equal(restarts,2);
console.log('Recovery tests passed: first retry at 3s, later backoff, no retries after connection, hang-up, peer replacement or closure.');

// Exercise the actual timer and restart functions together. On a weak link a
// restart can fail before an offer is sent, with no subsequent ICE event.
const restartEnd=source.indexOf('  const createPC =',end);
let clock=10000, nextTimer=0, failures=1, offers=0, policy='all';
const modes=[],signals=[];
const scheduled=new Map();
const attempt={current:1}, timer={current:null};
const stalled={
 connectionState:'connecting', iceConnectionState:'checking', signalingState:'stable',
 getConfiguration(){return {iceTransportPolicy:policy};},
 restartIce(){}, async createOffer(){if(failures-->0)throw new Error('temporary network failure');offers++;return {type:'offer'};},
 async setLocalDescription(){},
};
const recovery=vm.runInNewContext(source.slice(start,restartEnd)+'\narmConnectionRecovery',{
 connectionAttemptTimeoutRef:timer,callAttemptRef:attempt,pcRef:{current:stalled},fastRecoveryUsedRef:{current:false},isCallTransportConnected,
 socketRef:{current:{}},isCallerRef:{current:true},offerPreparedRef:{current:true},localOfferSignalRef:{current:null},localIceCandidatesRef:{current:[]},
 ensureCallRoomReady:async()=>true,newCallId:()=>'offer-id',iceRestartInFlightRef:{current:false},lastIceRestartAtRef:{current:0},lastNegotiatedAtRef:{current:0},
 activeCallTypeRef:{current:'audio'},myName:'Caller',Date:{now:()=>clock},
 setTimeout(fn,delay){const id=++nextTimer;scheduled.set(id,{fn,delay});return id;},clearTimeout(id){scheduled.delete(id);},
 prepareCallRoutes:async(_pc,_lookup,_preferRelay,fallbackOnly)=>{
   modes.push(fallbackOnly);
   policy=fallbackOnly?'all':'relay';
   return !fallbackOnly;
 },emitCallSignal(data){signals.push(data);},applyCallBandwidthLimits:async()=>{},setConnectionMessage(){},console:{error(){}},
});
async function runTimer(){const [id,{fn,delay}]=scheduled.entries().next().value;scheduled.delete(id);clock+=delay;await fn();await new Promise(resolve=>setImmediate(resolve));}
recovery('initial');await runTimer();assert.equal(offers,0);
assert.equal(scheduled.size,1,'a transient ICE restart failure must schedule another recovery before the setup deadline');
await runTimer();assert.equal(offers,1,'a subsequent retry can negotiate after the transient failure clears');
assert.deepEqual(modes,[false,true],'a stalled managed-only attempt switches to the public backup');
assert.equal(signals.at(-1).fallbackOnly,true,'the answering peer receives the same backup choice');
stalled.connectionState='connected';await runTimer();assert.equal(scheduled.size,0,'recovery must stop after connection');

