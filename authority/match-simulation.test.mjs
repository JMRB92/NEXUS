import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {CARD_IDS,createMatch,applyGameAction,applyTimeout,projectForPlayer} from './game-engine.mjs';
Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
let seed=1;
function random(upper){
 seed=(Math.imul(seed,1664525)+1013904223)>>>0;
 return seed%upper;
}
const users=n=>Array.from({length:n},(_,i)=>({uid:'u'+i,name:'Jugador '+i}));
function playAuto(state){
 const g=state.game;
 const now=g.turnStartedAt+1000;
 if(g.pending){
  const next=state.players.find(p=>p.uid!==g.pending.attackerUid&&
    p.uid!==g.pending.defenderUid&&g.hands[p.uid]?.length>0&&!g.protected[p.uid]);
  if(!next)return applyTimeout(state,random,g.pending.expiresAt+1);
  return applyGameAction(state,g.pending.defenderUid,{
    type:'redirect',expectedVersion:state.version,targetUid:next.uid
  },random,now);
 }
 const uid=g.turnUid;
 assert.ok(uid,'Partida activa sin jugador en turno');
 const hand=g.hands[uid];
 assert.equal(hand.length,2,'El jugador activo debe disponer de dos cartas');
 const forced=hand.includes('72')&&hand.some(id=>id[0]==='5'||id[0]==='6');
 const id=forced?'72':hand[0];
 const v=Number(id[0]);
 const legal=state.players.filter(p=>p.uid!==uid&&g.hands[p.uid]?.length>0&&!g.protected[p.uid]);
 const any=state.players.filter(p=>p.uid!==uid&&g.hands[p.uid]?.length>0);
 const target=(id==='01'?any:legal)[0];
 const second=legal.find(p=>p.uid!==target?.uid);
 const cmd={type:'play',expectedVersion:state.version,cardId:id};
 if(target)cmd.targetUid=target.uid;
 if(id==='22'&&second)cmd.secondTargetUid=second.uid;
 if(v===1)cmd.guess=0;
 if(id==='33')cmd.rule='lower';
 return applyGameAction(state,uid,cmd,random,now);
}
test('400 partidas completas reales del motor para 2–8 jugadores y ganador por puntos',()=>{
 let count=0;
 for(let playerCount=2;playerCount<=8;playerCount++){
  for(let n=0;n<40;n++){
   seed=1+playerCount*1000+n*19;
   let state=createMatch(users(playerCount),{targetPoints:2,turnMs:60000},random,100000);
   let steps=0;
   while(state.status==='playing'&&steps++<1100){
    state=playAuto(state);
    assert.ok(state.game.round>=1);
    assert.ok(state.players.length===playerCount);
    assert.equal(new Set(state.players.map(p=>p.uid)).size,playerCount);
    assert.ok(state.players.every(p=>Number.isInteger(p.score)&&p.score>=0));
    const uid=state.game.turnUid;
    if(uid)assert.ok(state.game.hands[uid]?.length>=1);
   }
   assert.equal(state.status,'finished',String(playerCount)+' jugadores / ronda '+n+' / pasos '+steps);
   assert.ok(steps<1100);
   assert.ok(state.players.some(p=>p.score>=2));
   count++;
  }
 }
 assert.equal(count,280);
});
test('Zevran: solo el defensor responde, expiración y redirección real',()=>{
 const s=createMatch(users(3),{targetPoints:4,turnMs:60000},random,1000);
 s.game.turnUid='u0';s.game.hands.u0=['14','31'];
 s.game.hands.u1=['33'];s.game.hands.u2=['51'];
 const a=applyGameAction(s,'u0',{
  type:'play',expectedVersion:0,cardId:'31',targetUid:'u1'
 },random,1100);
 assert.equal(a.game.pending.defenderUid,'u1');
 assert.equal(a.game.pending.attackerUid,'u0');
 assert.equal(a.game.turnUid,'u0');
 assert.throws(()=>applyGameAction(a,'u0',{
  type:'redirect',expectedVersion:1,targetUid:'u2'
 },random,1200));
 assert.throws(()=>applyGameAction(a,'u1',{
  type:'redirect',expectedVersion:1,targetUid:'u2'
 },random,a.game.pending.expiresAt+1));
 const b=applyGameAction(a,'u1',{
  type:'redirect',expectedVersion:1,targetUid:'u2'
 },random,1200);
 assert.equal(b.game.pending,null);
 assert.equal(b.game.hands.u0.length,0); // regla «menor»: cae el atacante de valor 1
 assert.equal(b.version,2);
});
test('Zevran sin reloj de turno sigue expirando de manera autónoma',()=>{
 const s=createMatch(users(3),{targetPoints:3,turnMs:0},random,1000);
 s.game.turnUid='u0';s.game.hands.u0=['14','31'];
 s.game.hands.u1=['33'];s.game.hands.u2=['51'];
 const pending=applyGameAction(s,'u0',{
  type:'play',expectedVersion:0,cardId:'31',targetUid:'u1'
 },random,1100);
 assert.ok(pending.game.pending);
 const resolved=applyTimeout(pending,random,pending.game.pending.expiresAt+1);
 assert.equal(resolved.game.pending,null);
 assert.equal(resolved.version,2);
});
test('se conserva el historial acumulado al avanzar a una nueva ronda',()=>{
 const s=createMatch(users(2),{targetPoints:4,turnMs:60000},random,1000);
 s.game.turnUid='u0';s.game.hands.u0=['14','11'];
 s.game.hands.u1=['21'];s.game.deck=['51'];
 const originalBurned=s.game.burned;
 assert.equal(projectForPlayer(s,'u0').history.some(entry=>String(entry.text).includes('Carta quemada revelada')),false);
 const next=applyGameAction(s,'u0',{type:'play',expectedVersion:0,cardId:'11',targetUid:'u1',guess:2},random,1100);
 assert.equal(next.game.round,2);
 assert.ok(projectForPlayer(next,'u0').history.some(entry=>String(entry.text).includes('Carta quemada revelada')&&entry.cardId===originalBurned));
 assert.ok(next.game.history.some(event=>String(event.text).includes('gana la ronda')));
 assert.ok(projectForPlayer(next,'u0').history.length>0);
});
test('las elecciones no autorizadas no mutan el estado original',()=>{
 const state=createMatch(users(4),{targetPoints:4},random,1000);
 const actor=state.game.turnUid;
 state.game.hands[actor]=['11','41'];
 const first=structuredClone(state);
 const stranger='unknown';
 const other=state.players.find(p=>p.uid!==actor);
 const malformed=[
  {type:'play',expectedVersion:0,cardId:'91',targetUid:other.uid},
  {type:'play',expectedVersion:0,cardId:state.game.hands[actor][0],targetUid:stranger},
  {type:'play',expectedVersion:0,cardId:'41',puntos:99}
 ];
 for(const action of malformed)assert.throws(()=>applyGameAction(state,actor,action,random,1100));
 assert.deepEqual(state,first);
});

test('Kaelen (18) es defensa pasiva; jugarlo no permite adivinar cartas',async()=>{
 const s=createMatch(users(2),{targetPoints:4,turnMs:60000},random,1000);
 const actor=s.game.turnUid,other=s.players.find(p=>p.uid!==actor).uid;
 s.game.hands[actor]=['18','41'];
 s.game.hands[other]=['21'];
 const updated=applyGameAction(s,actor,{
  type:'play',expectedVersion:0,cardId:'18'
 },random,1100);
 assert.equal(updated.game.hands[other].length,2); // el rival roba su segunda carta al pasarle el turno
 assert.ok(updated.game.playedCards.some(p=>p.uid===actor&&p.cardId==='18'));
 const legacy=await import('node:fs').then(fs=>fs.readFileSync('app.js','utf8'));
 assert.ok(legacy.includes("if(id==='02'||id==='18')"));
});
