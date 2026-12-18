import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {isCallTransportConnected, isFreshCallRelay, selectCallIceConfig} from '../src/callNetwork.js';
const source=readFileSync('src/App.jsx','utf8');
const deadline=source.slice(source.indexOf('  const armCallSetupDeadline ='),source.indexOf('  const armConnectionRecovery ='));
let callback, hanging=0, cleaned=0, armed=0;
const deadlineFn=vm.runInNewContext(deadline+'\narmCallSetupDeadline',{
  callSetupTimerRef:{current:null},callAttemptRef:{current:1},pcRef:{current:{connectionState:'connecting'}},
  setTimeout(fn){callback=fn;return 1;},isCallTransportConnected,emitCallSignal(){hanging++;},cleanupCall(){cleaned++;},
  setConnectionMessage(){},armConnectionRecovery(){armed++;},window:{alert(){}},navigator:{userAgent:''},callFailureMessage:()=> '',
});
deadlineFn();callback();
assert.equal(hanging,0,'a weak link must not send hangup merely because setup took 30 seconds');
assert.equal(cleaned,0,'keep the accepted call open');
assert.equal(armed,1,'continue network recovery after the setup deadline');

const start=source.indexOf('  const restartIceAndRenegotiate =');
const end=source.indexOf('  const createPC =',start);
const sent=[];
const local={type:'offer',sdp:'v=0\r\na=ice-ufrag:current\r\n'};
const peer={signalingState:'have-local-offer',connectionState:'connecting',localDescription:local};
const refs={
  pcRef:{current:peer},socketRef:{current:{connected:true}},isCallerRef:{current:true},
  iceRestartInFlightRef:{current:false},lastIceRestartAtRef:{current:0},lastNegotiatedAtRef:{current:0},fastRecoveryUsedRef:{current:false},
  localOfferSignalRef:{current:{type:'offer',offer:local,offerId:'offer-1',callType:'audio'}},
  activeCallTypeRef:{current:'audio'},acceptedRef:{current:true},answeringRef:{current:false},callAttemptRef:{current:1},
  offerPreparedRef:{current:true},localIceCandidatesRef:{current:[]},lastRemoteOfferRef:{current:null},answerSignalRef:{current:null},
  ensureCallRoomReady:async()=>true,emitCallSignal:v=>sent.push(v),armConnectionRecovery(){},setConnectionMessage(){},
  replayLocalDescription:()=>{sent.push({type:'offer',offerId:'offer-1'});return true;},isCallTransportConnected,
  Date:{now:()=>10000},myName:'Caller',console,
};
const retry=vm.runInNewContext(source.slice(start,end)+'\nrestartIceAndRenegotiate',refs);
assert.equal(await retry('lost-answer'),true,'an outstanding offer should be replayed, not block recovery');
assert.equal(sent[0].offerId,'offer-1');

const fresh={relayConfigured:true,expiresAt:new Date(Date.now()+600000).toISOString(),iceServers:[{urls:'turns:relay.example:443',username:'test',credential:'test'}]};
let config, lookups=0;
const pc={signalingState:'stable',getConfiguration:()=>({}),setConfiguration:c=>{config=c;}};
const prepare=vm.runInNewContext(source.slice(source.indexOf('  const prepareCallRoutes ='),source.indexOf('  const findSenderByKind ='))+'\nprepareCallRoutes',{
  pcRef:{current:pc},callRoutesRef:{current:fresh},loadCallIceConfig:()=>{lookups++;return new Promise(()=>{});},
  isFreshCallRelay,selectCallIceConfig,publicStunServers:[],fallbackTurnServers:[],setTimeout,clearTimeout,Promise,
  waitForCallRoutes:async pending=>pending,
});
const prepared=await Promise.race([prepare(pc),new Promise(resolve=>setTimeout(()=>resolve('timeout'),30))]);
assert.notEqual(prepared,'timeout','valid warmed credentials must not block Answer on another HTTP lookup');
assert.equal(config.iceServers[0].username,'test');
assert.equal(lookups,0);
console.log('Weak network: nonfatal setup timeout, pending-offer replay, warm relay preparation');

// Exercise the real replay routine with the real answer handler. A duplicate
// offer returns the same answer and doesn't negotiate the microphone twice.
import {isCandidateForDescription, waitForCallRoutes} from '../src/callNetwork.js';
const offerBlock=source.slice(source.indexOf('  const handleOffer ='),source.indexOf('  const startOfferFlow ='));
const replayBlock=source.slice(source.indexOf('  const replayLocalDescription ='),source.indexOf('  const armCallSetupDeadline ='));
const events=[];let answers=0, remoteSets=0;
const answeringPeer={signalingState:'stable',connectionState:'connecting',localDescription:null,
  async setRemoteDescription(offer){remoteSets++; this.remoteDescription=offer;this.signalingState='have-remote-offer';},
  async createAnswer(){answers++;return {type:'answer',sdp:'a=ice-ufrag:callee'};},
  async setLocalDescription(answer){this.localDescription=answer;this.signalingState='stable';}
};
const c={pcRef:{current:answeringPeer},callAttemptRef:{current:1},localIceCandidatesRef:{current:[{usernameFragment:'old'},{usernameFragment:'callee'}]},
  answerSignalRef:{current:null},lastRemoteOfferRef:{current:null},offerHandlingRef:{current:null},answerPreparedPeerRef:{current:answeringPeer},activeCallTypeRef:{},
  callActiveRef:{},setCallType(){},setRemoteName(){},setInCall(){},setIncoming(){},setAnswering(){},armConnectionRecovery(){},
  RTCSessionDescription:function(v){return v;},flushRemoteIce:async()=>{},applyCallBandwidthLimits:async()=>{},
  emitCallSignal:data=>events.push(data),isCandidateForDescription,console};
const handle=vm.runInNewContext(replayBlock+offerBlock+'\nhandleOffer',c);
const sameOffer={type:'offer',offerId:'offer-a',offer:{type:'offer',sdp:'a=ice-ufrag:caller'},callType:'audio'};
await Promise.all([handle(sameOffer),handle(sameOffer)]);
assert.equal(answers,1,'duplicate offers in flight do not create multiple answers');
await handle(sameOffer);
assert.equal(answers,1,'replayed offer gets the cached answer');
assert.equal(remoteSets,1);
assert.deepEqual(events.map(e=>e.type),['answer','answer','ice']);
assert.equal(events[1].offerId,'offer-a');
assert.equal(events[2].candidate.usernameFragment,'callee');

// A stale answer for a prior ICE restart must not be applied to a new offer.
const signalStart=source.indexOf('    const onSignal = async (data) => {');
const signalEnd=source.indexOf('\n    s.on("signal", onSignal);',signalStart);
let received=0;
const callerPeer={signalingState:'have-local-offer',connectionState:'connecting',async setRemoteDescription(){received++;this.signalingState='stable';}};
const signalContext={callAttemptRef:{current:1},callIdRef:{current:'call-a'},isCallerRef:{current:true},pcRef:{current:callerPeer},
  answerApplyingRef:{current:null},lastNegotiatedAtRef:{current:0},localOfferSignalRef:{current:{offerId:'latest'}},acceptedRef:{current:true},callActiveRef:{},RTCSessionDescription:function(v){return v;},
  flushRemoteIce:async()=>{},armConnectionRecovery(){},setInCall(){},setConnectionMessage(){},console};
const signalHandler=vm.runInNewContext(source.slice(signalStart,signalEnd)+'\nonSignal',signalContext);
await signalHandler({type:'answer',callId:'call-a',offerId:'old',answer:{type:'answer'}});
assert.equal(received,0);
await signalHandler({type:'answer',callId:'call-a',offerId:'latest',answer:{type:'answer'}});
await signalHandler({type:'answer',callId:'call-a',offerId:'latest',answer:{type:'answer'}});
assert.equal(received,1,'a duplicate or stale answer cannot overwrite a later negotiation');

// The callee recovers even when room membership was briefly lost.
let joinReady=false;
const calleeSent=[];
const calleePeer={signalingState:'stable',connectionState:'connecting'};
const retryCallee=vm.runInNewContext(source.slice(start,end)+'\nrestartIceAndRenegotiate',{
  pcRef:{current:calleePeer},socketRef:{current:{}},isCallerRef:{current:false},iceRestartInFlightRef:{current:false},
  lastIceRestartAtRef:{current:0},lastNegotiatedAtRef:{current:0},fastRecoveryUsedRef:{current:false},answerSignalRef:{current:null},activeCallTypeRef:{current:'audio'},
  ensureCallRoomReady:async()=>joinReady,emitCallSignal:v=>calleeSent.push(v),replayLocalDescription:()=>false,
  armConnectionRecovery(){},setConnectionMessage(){},isCallTransportConnected,Date:{now:()=>clock},console
});
let clock=10000;
assert.equal(await retryCallee('offline'),false);
assert.equal(calleeSent.length,0);
joinReady=true;clock+=8000;
assert.equal(await retryCallee('network-restored'),true);
assert.deepEqual(calleeSent.map(v=>v.type),['accept','ice-restart-request']);
calleePeer.connectionState='connected';clock+=8000;
assert.equal(await retryCallee('already-connected'),true);
assert.equal(calleeSent.length,2);

assert.equal(await waitForCallRoutes(new Promise(()=>{}),5),null,'a slow relay lookup never blocks call setup indefinitely');
assert.equal(await waitForCallRoutes(Promise.resolve(fresh),100),fresh);
assert.equal(await waitForCallRoutes(Promise.reject(new Error('offline')),100),null);
console.log('Dropped answer, duplicate/stale SDP, transient signaling outage and bounded route lookup passed.');
