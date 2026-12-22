import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { isCallTransportConnected, isCandidateForDescription } from '../src/callNetwork.js';
const source=fs.readFileSync('src/App.jsx','utf8');
function handler(name,next,context){
 const start=source.indexOf(`    const ${name} = `);
 const end=source.indexOf(`\n    const ${next} = `,start);
 return vm.runInNewContext(source.slice(start,end)+`\n${name}`,context);
}
const pinned={current:true}, scrolling={current:true};
const frames=[];const list={scrollHeight:1000,clientHeight:200,scrollTop:100};
const follow=handler('moveToLatest','scrollAfterOwnSend',{pinnedToLatestRef:pinned,userIsScrollingRef:scrolling,followFrameRef:{current:0},list,cancelAnimationFrame(){},requestAnimationFrame(cb){frames.push(cb);return frames.length;}});
follow();while(frames.length)frames.shift()();assert.equal(list.scrollTop,100);
scrolling.current=false;follow();while(frames.length)frames.shift()();assert.equal(list.scrollTop,800);
// Execute the production accept branch with a cached offer for a late joiner.
const start=source.indexOf('        if (data.type === "accept") {');
const end=source.indexOf('        if (data.type === "ice-restart-request")',start);
const signals=[];
const replayStart=source.indexOf('  const replayLocalDescription =');
const replayEnd=source.indexOf('  const armCallSetupDeadline =',replayStart);
const accept=vm.runInNewContext(source.slice(replayStart,replayEnd)+'\n(async (data)=>{'+source.slice(start,end)+'})',{
 callAttemptRef:{current:0},attemptId:0,acceptedRef:{current:false},isCallerRef:{current:true},offerPreparedRef:{current:true},pcRef:{current:{localDescription:{type:'offer',sdp:'a=ice-ufrag:current'}}},emitCallSignal(data){signals.push(data);},localOfferSignalRef:{current:{type:'offer',offerId:'cached-offer'}},isCallTransportConnected,localIceCandidatesRef:{current:[{candidate:'relay-route',usernameFragment:'current'},{candidate:'old-route',usernameFragment:'old'}]},isCandidateForDescription,setConnectionMessage(){},armConnectionRecovery(){},armCallSetupDeadline(){},
});
await accept({type:'accept',offerReady:false,callType:'audio'});
assert.deepEqual(signals.map(s=>s.type),['offer','ice']);
assert.equal(signals[0].offerId,'cached-offer');
assert.equal(signals[1].candidate.candidate,'relay-route');
console.log('Passed: respect active gesture; prevent delayed scroll; follow latest when idle; replay late-join ICE.');
