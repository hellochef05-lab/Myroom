import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createLudoGames } from '../server/ludoGame.js';
import { TRACK, LANES, YARDS, FINISH, trackIndex, piecePosition, destination, legalMoves } from '../shared/ludo.js';

function fixture() {
  let die = 6, clock = 0, ids = 0;
  const command = createLudoGames({ rollDice: () => die, now: () => clock, newId: () => `game-${++ids}` });
  const state = (device = 'a', room = 'room') => command(room, device, device, { action: 'state' });
  const act = (device, action, extra = {}, room = 'room') => {
    const {game} = state(device, room);
    return command(room, device, device.toUpperCase(), { action, gameId: game?.id, version: game?.version, ...extra });
  };
  const ok = (...args) => { const result = act(...args); assert.equal(result.ok, true, result.error); return result; };
  const roll = (device, value) => { die = value; return ok(device, 'roll'); };
  const move = (device, piece = 0) => ok(device, 'move', {piece});
  const start = () => { ok('a','join'); ok('b','join'); ok('a','start'); };
  return { state, act, ok, roll, move, start, advance: ms => { clock += ms; }, command };
}

test('board coordinates, each home path and exact roll are valid', () => {
  const squares = [...TRACK, ...LANES.flat()];
  assert.equal(TRACK.length, 52);
  assert.equal(new Set(squares.map(p => p.join(','))).size, 76);
  for (let seat = 0; seat < 4; seat++) {
    assert.deepEqual(piecePosition(seat, -1, 3), YARDS[seat][3]);
    assert.equal(trackIndex(seat, 0), seat * 13);
    assert.equal(trackIndex(seat, 50), (seat * 13 + 50) % 52);
    assert.equal(trackIndex(seat, 51), null);
    assert.deepEqual(piecePosition(seat, FINISH, 0), LANES[seat][5]);
    assert.equal(new Set(Array.from({length:57}, (_,n) => piecePosition(seat,n,0).join(','))).size,57);
  }
  assert.equal(destination(-1, 5), null);
  assert.equal(destination(-1, 6), 0);
  assert.equal(destination(55, 1), FINISH);
  assert.equal(destination(55, 2), null);
  assert.equal(destination(FINISH, 1), null);
  assert.deepEqual(legalMoves([-1, 55, 54, FINISH], 2), [2]);
});

test('private lobby seats, host rules, capacity, snapshots and room isolation', () => {
  const f = fixture();
  assert.equal(f.state().game, null);
  assert.equal(f.ok('a','join').you, 0);
  assert.equal(f.act('a','start').ok, false);
  assert.equal(f.ok('b','join').you, 2);
  assert.equal(f.act('b','start').ok, false);
  assert.equal(f.ok('c','join').you, 1);
  assert.equal(f.ok('d','join').you, 3);
  assert.equal(f.act('e','join').ok, false);
  const status = f.state('a');
  assert.equal(status.game.players.length,4);
  assert.equal(f.ok('a','join').game.version,status.game.version);
  assert.equal(f.state('outside').you,null);
  assert.equal(f.state('a','other').game,null);
  assert.equal(JSON.stringify(status).includes('deviceId'),false);
  status.game.players[0].pieces[0] = 10;
  assert.equal(f.state().game.players[0].pieces[0], -1);
  assert.equal(f.ok('a','start').game.turn,0);
  assert.equal(f.act('e','join').ok,false);
});

test('server validates turns, stale requests, dice and legal moves', () => {
  const f = fixture(); f.start();
  assert.equal(f.act('b','roll').ok,false);
  assert.equal(f.act('a','move',{piece:0}).ok,false);
  const prior = f.state().game;
  assert.equal(f.roll('a',2).game.turn,2);
  assert.equal(f.act('a','roll',{gameId:prior.id,version:prior.version}).ok,false);
  assert.equal(f.roll('b',1).game.turn,0);
  assert.equal(f.roll('a',6).game.phase,'move');
  assert.equal(f.act('a','roll').ok,false);
  assert.equal(f.act('a','move',{piece:4}).ok,false);
  assert.equal(f.move('a').game.players[0].pieces[0],0);
  assert.equal(f.state().game.turn,0);
  f.roll('a',4); assert.equal(f.act('a','move',{piece:1}).ok,false);
  assert.equal(f.move('a').game.turn,2);
});

function advanceRed(f, lastRoll) {
  f.start(); f.roll('a',6); f.move('a');
  for (let i=0;i<4;i++) { f.roll('a',6); f.move('a'); }
  f.roll('a',lastRoll); f.move('a');
}

test('capture sends opponent to yard and gives another roll', () => {
  const f = fixture(); advanceRed(f,3);
  f.roll('b',6); f.move('b'); f.roll('b',1);
  const {game} = f.move('b');
  assert.equal(game.players.find(p=>p.seat===0).pieces[0],-1);
  assert.equal(game.players.find(p=>p.seat===2).pieces[0],1);
  assert.equal(game.turn,2);
  assert.equal(game.phase,'roll');
});

test('safe start squares do not allow capture', () => {
  const f = fixture(); advanceRed(f,2);
  f.roll('b',6); const {game} = f.move('b');
  assert.equal(game.players.find(p=>p.seat===0).pieces[0],26);
  assert.equal(game.players.find(p=>p.seat===2).pieces[0],0);
});

test('four exact finishes win the game and a rematch resets all pieces', () => {
  const f = fixture(); f.start();
  for (let p=0;p<4;p++) {
    f.roll('a',6); f.move('a',p);
    for(let i=0;i<9;i++){ f.roll('a',6); f.move('a',p); }
    f.roll('a',3); assert.equal(f.act('a','move',{piece:p}).ok,false);
    // The roll of 3 can only move another deployed piece; all others are in the yard/home.
    // It passed the turn automatically.
    f.roll('b',1); f.roll('a',2); f.move('a',p);
    if(p<3) f.roll('b',1);
  }
  const {game}=f.state(); assert.equal(game.phase,'finished'); assert.equal(game.winner,0);
  assert.deepEqual(game.players[0].pieces,[56,56,56,56]);
  const rematch=f.ok('b','new'); assert.notEqual(rematch.game.id,game.id); assert.equal(rematch.game.phase,'lobby');
  assert.deepEqual(rematch.game.players[0].pieces,[-1,-1,-1,-1]);
});

test('leave, reconnect by device, inactive match cleanup', () => {
  const f = fixture();
  f.ok('a','join'); f.ok('a','leave'); assert.equal(f.state().game,null);
  f.start(); assert.equal(f.state('b').you,2);
  f.ok('a','leave'); assert.equal(f.state().game.winner,2);
  assert.equal(f.state('a').you,null);
  f.advance(7200000); assert.equal(f.state().game,null);
});

test('actual HTTP route rejects invalid keys, devices and unrelated rooms', () => {
  const source = readFileSync(new URL('../server/index.js', import.meta.url),'utf8');
  const route = source.slice(source.indexOf('const ludoCommand = createLudoGames();'),source.indexOf('app.post("/api/room-presence"'));
  let handler;
  const db={devices:[{id:'internal-a',deviceId:'phone-a',status:'active',accessKey:'key-a'}, {id:'internal-b',deviceId:'phone-b',status:'active',accessKey:'key-b'}, {id:'disabled',deviceId:'phone-x',status:'blocked',accessKey:'key-a'}],rooms:[{id:'room-a',accessKey:'key-a'},{id:'room-b',accessKey:'key-b'}]};
  runInNewContext(route,{createLudoGames,app:{post:(path,fn)=>{assert.equal(path,'/api/ludo');handler=fn;}},readDB:()=>db,getActiveUserByAccessKey:(_,key)=>key==='key-a'?{user:{accessKey:key}}:{error:'Invalid',status:401},sameValue:(a,b)=>a===b});
  const request=(overrides={})=>{const res={code:200,set(k,v){assert.equal(k,'Cache-Control');assert.equal(v,'no-store');return this;},status(code){this.code=code;return this;},json(data){this.data=data;return this;}};handler({body:{accessKey:'key-a', deviceId:'phone-a', roomId:'room-a', action:'join',name:'A',...overrides}},res);return res;};
  assert.equal(request({action:null}).code,400);
  assert.equal(request({accessKey:'bad'}).code,401);
  assert.equal(request({deviceId:'phone-b'}).code,403);
  assert.equal(request({deviceId:'phone-x'}).code,403);
  assert.equal(request({roomId:'room-b'}).code,403);
  assert.equal(request().code,200);
  assert.equal(request({action:'state'}).data.you,0);
  assert.equal(JSON.stringify(request().data).includes('internal-a'),false);
});
