import test from 'node:test';
import assert from 'node:assert/strict';
import {CARD_IDS,createMatch,projectForPlayer,applyGameAction,applyTimeout,deckForPlayers} from './game-engine.mjs';
let counter=0;
const rng=max=>{const value=counter%max;counter++;return value};
const players=n=>Array.from({length:n},(_,i)=>({uid:'u'+i,name:'Jugador '+i}));
function fresh(n=3){counter=0;return createMatch(players(n),{targetPoints:5,turnMs:60000},rng,1000)}
test('mazos completos y especiales: 27 / 16 sin duplicados',()=>{
 assert.equal(CARD_IDS.length,27);
 assert.equal(deckForPlayers(2).length,16);
 for(let n=2;n<=8;n++){
  const ids=deckForPlayers(n);assert.equal(new Set(ids).size,ids.length);
 }
});
test('proyección solo enseña la propia mano, no el mazo ni las manos de otros',()=>{
 const s=fresh();
 for(const p of s.players){
  const view=projectForPlayer(s,p.uid);
  assert.ok(Array.isArray(view.hand));
  assert.equal(view.deck,undefined);
  assert.equal(view.hands,undefined);
  assert.equal(JSON.stringify(view).includes('"hands"'),false);
  assert.equal(JSON.stringify(view).includes('"deck"'),false);
  assert.equal(view.players.length,3);
  assert.equal(view.players.some(x=>x.cardsCount>0),true);
 }
 assert.throws(()=>projectForPlayer(s,'externo'));
});
test('cliente no puede escribir puntos, manos ni reescribir estado',()=>{
 const s=fresh(),uid=s.game.turnUid;
 for(const forbidden of [{puntos:{[uid]:99}},{hands:{[uid]:['91']}},{deck:['91']}]){
  assert.throws(()=>applyGameAction(s,uid,{type:'play',expectedVersion:0,cardId:s.game.hands[uid][0],...forbidden},rng,1100));
 }
 assert.throws(()=>applyGameAction(s,'externo',{type:'play',expectedVersion:0,cardId:'41'},rng,1100));
 assert.throws(()=>applyGameAction(s,uid,{type:'play',expectedVersion:99,cardId:'41'},rng,1100));
 assert.equal(s.players.find(p=>p.uid===uid).score,0);
});
test('guarda el turno y valida jugar solo cartas propias',()=>{
 const s=fresh(),uid=s.game.turnUid;
 assert.equal(s.game.hands[uid].length,2);
 const unavailable=CARD_IDS.find(x=>!s.game.hands[uid].includes(x));
 assert.throws(()=>applyGameAction(s,uid,{type:'play',expectedVersion:0,cardId:unavailable},rng,1100));
});
test('27 cartas: el motor procesa cada habilidad en un escenario de tres jugadores',()=>{
 for(const id of CARD_IDS){
  const s=fresh(),actor=s.game.turnUid;
  const target=s.players.find(p=>p.uid!==actor).uid;
  const other=s.players.find(p=>p.uid!==actor&&p.uid!==target).uid;
  s.game.hands[actor]=['14',id];
  s.game.hands[target]=['21'];s.game.hands[other]=['33'];
  const action={type:'play',expectedVersion:0,cardId:id,targetUid:target,
    secondTargetUid:other,guess:2,rule:'lower'};
  assert.doesNotThrow(()=>applyGameAction(s,actor,action,rng,1100),'Carta '+id);
 }
});
test('Elowen forzosa con un 5 o 6; el 7 no es opcional',()=>{
 const s=fresh(),uid=s.game.turnUid;
 s.game.hands[uid]=['72','51'];
 assert.throws(()=>applyGameAction(s,uid,{type:'play',expectedVersion:0,cardId:'51'},rng,1100));
 const next=applyGameAction(s,uid,{type:'play',expectedVersion:0,cardId:'72'},rng,1100);
 assert.equal(next.version,1);
});
test('adivinación acertada elimina al objetivo sin cambiar puntos directamente',()=>{
 const s=fresh(),uid=s.game.turnUid,target=s.players.find(p=>p.uid!==uid).uid;
 s.game.hands[uid]=['14','11'];s.game.hands[target]=['21'];
 const updated=applyGameAction(s,uid,{type:'play',expectedVersion:0,cardId:'11',targetUid:target,guess:2},rng,1100);
 assert.equal(updated.game.hands[target].length,0);
 assert.equal(updated.players.find(p=>p.uid===target).score,0);
});
test('la información de un Curioso solo se entrega al actor',()=>{
 const s=fresh(),uid=s.game.turnUid,target=s.players.find(p=>p.uid!==uid).uid;
 s.game.hands[uid]=['14','21'];s.game.hands[target]=['51'];
 const updated=applyGameAction(s,uid,{type:'play',expectedVersion:0,cardId:'21',targetUid:target},rng,1100);
 const ownerView=projectForPlayer(updated,uid);
 const rivalView=projectForPlayer(updated,target);
 assert.equal(ownerView.privatePeeks[0].cardId,'51');
 assert.equal(rivalView.privatePeeks.length,0);
 assert.equal(rivalView.hand[0],'51');
});
test('versionado evita repetir jugadas después de un commit',()=>{
 const s=fresh(),uid=s.game.turnUid;
 s.game.hands[uid]=['14','41'];
 const next=applyGameAction(s,uid,{type:'play',expectedVersion:0,cardId:'41'},rng,1100);
 assert.equal(next.version,1);
 assert.throws(()=>applyGameAction(next,uid,{type:'play',expectedVersion:0,cardId:'14'},rng,1100));
});
test('turno agotado lo resuelve el motor, no el navegador',()=>{
 const s=fresh();
 assert.throws(()=>applyTimeout(s,rng,59000));
 const timed=applyTimeout(s,rng,61000);
 assert.equal(timed.version,1);
});

test('consulta privada transporta versión única y se oculta a otros usuarios',()=>{
 const s=fresh(),uid=s.game.turnUid,target=s.players.find(p=>p.uid!==uid).uid;
 s.game.hands[uid]=['14','21'];s.game.hands[target]=['51'];
 const updated=applyGameAction(s,uid,{type:'play',expectedVersion:0,cardId:'21',targetUid:target},rng,1100);
 const actor=projectForPlayer(updated,uid);
 const rival=projectForPlayer(updated,target);
 assert.equal(actor.privatePeeks[0].observedVersion,1);
 assert.equal(actor.privatePeeks[0].cardId,'51');
 assert.equal(rival.privatePeeks.length,0);
});
