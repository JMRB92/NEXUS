import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {NexusRoom} from './worker.mjs';
Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
const CODE='ABC234';
function fixture(){
 const cache=new Map();
 const ctx={storage:{
  async get(k){const v=cache.get(k);return v===undefined?undefined:structuredClone(v)},
  async put(k,v){cache.set(k,structuredClone(v))},
  async setAlarm(t){cache.set('alarm',t)}
 }};
 const room=new NexusRoom(ctx,{ALLOWED_ORIGIN:'https://jmrb92.github.io'});
 return {
  storage:ctx.storage,
  async call(uid,action='',body,method){
   const verb=method||(body===undefined?'GET':'POST');
   const res=await room.fetch(new Request('https://nexus-authority.test/rooms/'+CODE+
     (action?'/'+action:''),{method:verb,
      headers:{'x-nexus-verified-uid':uid,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body)}));
   return {status:res.status,data:await res.json()};
  }
 };
}
function command(game,uid){
 if(game.pending){
  const next=game.players.find(p=>p.uid!==game.pending.attackerUid&&
    p.uid!==game.pending.defenderUid&&p.cardsCount>0&&!p.protected);
  if(!next)return null;
  return {uid:game.pending.defenderUid,body:{
   type:'redirect',expectedVersion:game.version,targetUid:next.uid
  }};
 }
 const hand=game.hand;
 assert.equal(hand.length,2,'El jugador en su turno debe ver las dos cartas');
 const forced=hand.includes('72')&&hand.some(id=>id.startsWith('5')||id.startsWith('6'));
 const cardId=forced?'72':hand[0],value=Number(cardId[0]);
 const opponents=game.players.filter(p=>p.uid!==uid&&p.cardsCount>0&&
   (cardId==='01'||!p.protected));
 const target=opponents[0],second=opponents[1];
 const body={type:'play',expectedVersion:game.version,cardId};
 if(target&&['01','11','12','13','14','15','16','17','21','22','23',
   '31','32','33','51','52','61','71','91'].includes(cardId))
   body.targetUid=target.uid;
 if(cardId==='22'&&second)body.secondTargetUid=second.uid;
 if(value===1&&cardId!=='18')body.guess=0;
 if(cardId==='33')body.rule='lower';
 return {uid,body};
}
for(const size of [2,3,4,5,6,7,8]){
 test('partida HTTP completa con '+size+' jugadores y revancha autoritativa',async()=>{
  const s=fixture(),call=s.call;
  assert.equal((await call('u0','create',{name:'Jugador 0',mode:'privada',targetPoints:1,turnMs:0})).status,201);
  for(let i=1;i<size;i++)assert.equal((await call('u'+i,'join',{name:'Jugador '+i})).status,200);
  assert.equal((await call('u0','start',{})).status,200);
  let count=0,lastVersion=0,ended=false;
  for(;count<1000;count++){
   const h=(await call('u0')).data;
   if(h.status==='finished'){ended=true;break}
   assert.equal(h.status,'playing');
   const actor=h.game.pending?.defenderUid||h.game.turnUid;
   const state=(await call(actor)).data;
   assert.equal(state.game.version,h.game.version);
   assert.equal(state.game.deck,undefined);
   assert.equal(state.game.hands,undefined);
   const action=command(state.game,actor);
   if(!action)throw Error('Zevran sin objetivo alternativo disponible');
   const result=await call(action.uid,'play',action.body);
   assert.equal(result.status,200,'Turno '+count+': '+JSON.stringify(result.data).slice(0,200));
   assert.ok(result.data.game.version>lastVersion);
   lastVersion=result.data.game.version;
  }
  assert.ok(ended,'Partida sin vencedor después de '+count+' jugadas');
  const final=(await call('u0')).data;
  assert.ok(final.game.players.some(p=>p.score>=1));
  assert.equal((await call('externo')).status,403);
  const old=final.game.players.map(p=>p.score);
  await call('u0','rematch-request',{});
  await call('u1','rematch-request',{});
  const started=await call('u0','rematch-start',{});
  assert.equal(started.status,200);
  assert.equal(started.data.number,2);
  assert.equal(started.data.game.round,1);
  assert.equal(started.data.game.players.length,2);
  assert.ok(started.data.game.players.every(p=>p.score===0));
  const history=await s.storage.get('room');
  assert.equal(history.results.length,1);
  assert.ok(history.results[0].scores.some(p=>old.includes(p.score)));
 });
}
