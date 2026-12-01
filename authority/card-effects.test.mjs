import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {createMatch,applyGameAction,projectForPlayer} from './game-engine.mjs';
Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
const users=()=>['A','B','C'].map(uid=>({uid,name:'Jugador '+uid}));
const rng=()=>0;
const fresh=(id,own='14',rival='21',third='31')=>{
 const s=createMatch(users(),{targetPoints:5,turnMs:0},rng,1000);
 s.game.turnUid='A';s.game.hands={A:[own,id],B:[rival],C:[third]};
 s.game.deck=['13','15','17','22','23','32','41','43','51','52','61','62','71','72'];
 s.game.playedCards=[];s.game.history=[];s.game.protected={};s.game.pending=null;
 return s;
};
const play=(s,id,extras={})=>applyGameAction(s,'A',{
 type:'play',expectedVersion:0,cardId:id,...extras
},rng,1100);
test('Theon 01 elige jugador incluso protegido y registra la apuesta',()=>{
 const s=fresh('01');s.game.protected.B=true;
 const next=play(s,'01',{targetUid:'B'});
 assert.equal(next.game.bets.B,'A');
 assert.equal(next.game.hands.A.length,1);
});
test('Sombra 02 y Kaelen 18 se salvan descartando y robando cuando hay mazo',()=>{
 for(const id of ['02','18']){
  const s=fresh('91','14',id,'31');
  const before=s.game.deck.length;
  const next=play(s,'91',{targetUid:'B'});
  assert.equal(next.game.hands.B.length,2,'La defensa repone y el siguiente turno roba automáticamente: '+id);
  assert.notEqual(next.game.hands.B[0],id);
  assert.equal(next.game.deck.length,before-2); // robo de escudo y siguiente turno
  assert.ok(next.game.playedCards.some(p=>p.uid==='B'&&p.cardId===id));
 }
});
test('Varek 12 obliga a El Llorón 01 a descartarse si lo conservaba',()=>{
 const s=fresh('12','14','21','01');
 const next=play(s,'12',{targetUid:'B',guess:0});
 assert.equal(next.game.hands.C.length,1);
 assert.notEqual(next.game.hands.C[0],'01');
 assert.ok(next.game.playedCards.some(p=>p.uid==='C'&&p.cardId==='01'));
});
test('Drakor 13 no permite adivinar 8, mientras que otros guerreros sí',()=>{
 const s=fresh('13','14','81');
 assert.throws(()=>play(s,'13',{targetUid:'B',guess:8}));
 assert.doesNotThrow(()=>play(s,'13',{targetUid:'B',guess:9}));
 const standard=fresh('11','14','81');
 assert.doesNotThrow(()=>play(standard,'11',{targetUid:'B',guess:8}));
});
test('Kaelen 18 al jugarse no es un guerrero activo y no adivina',()=>{
 const s=fresh('18','14','21');
 const next=play(s,'18');
 assert.equal(next.game.hands.B[0],'21');
 assert.equal(next.game.playedCards[0].cardId,'18');
});
test('Orien 22 mira dos objetivos diferentes y mantiene ambas vistas privadas',()=>{
 const s=fresh('22','14','51','62');
 const next=play(s,'22',{targetUid:'B',secondTargetUid:'C'});
 const own=projectForPlayer(next,'A'),rival=projectForPlayer(next,'B');
 assert.deepEqual(own.privatePeeks.map(p=>p.cardId),['51','62']);
 assert.equal(rival.privatePeeks.length,0);
 assert.equal(JSON.stringify(rival).includes('62'),false);
});
test('Maeve 42 protege y aplica bonificación de valor final',()=>{
 const s=fresh('42','41','51');
 const next=play(s,'42');
 assert.equal(next.game.protected.A,true);
 assert.equal(next.game.finalBonusUid,'A');
});
test('Gemelos 51 y 52 fuerzan victoria de ronda y suman punto',()=>{
 const s=fresh('51','14','52');
 const next=play(s,'51',{targetUid:'B'});
 assert.equal(next.players.find(p=>p.uid==='A').score,1);
 assert.equal(next.game.round,2);
});
test('Valerius 61 intercambia las cartas sin revelarlas al otro jugador',()=>{
 const s=fresh('61','14','51');
 const next=play(s,'61',{targetUid:'B'});
 assert.equal(next.game.hands.A[0],'51');
 assert.equal(next.game.hands.B[0],'14');
});
test('Malikor 62 redistribuye una carta por cada jugador vivo',()=>{
 const s=fresh('62','14','51','61');
 const next=play(s,'62');
 const values=['A','B','C'].map(uid=>next.game.hands[uid]?.[0]).sort();
 assert.deepEqual(values,['14','51','61'].sort());
});
test('Vanya 71 elimina la carta mayor y Qyron 31 elimina la menor',()=>{
 const higher=fresh('71','14','51');
 const a=play(higher,'71',{targetUid:'B'});
 assert.equal(a.game.hands.B.length,0);
 const lower=fresh('31','14','51');
 const b=play(lower,'31',{targetUid:'B'});
 assert.equal(b.game.hands.A.length,0);
});
test('Elowen 72 se debe jugar forzosamente al combinarse con 5 o 6',()=>{
 for(const held of ['51','52','61','62']){
  const s=fresh('72',held);
  assert.throws(()=>play(s,held));
  assert.doesNotThrow(()=>play(s,'72'));
 }
});
test('Lyanna 81 se elimina al jugarse y al ser descartada por un Gemelo',()=>{
 const s=fresh('81');
 assert.equal(play(s,'81').game.hands.A.length,0);
 const other=fresh('51','14','81');
 assert.equal(play(other,'51',{targetUid:'B'}).game.hands.B.length,0);
});
test('Bahamut 91 pierde ante Malikor, no elimina a Lyanna y Kaelen se defiende',()=>{
 const demon=fresh('91','14','62');
 assert.equal(play(demon,'91',{targetUid:'B'}).game.hands.A.length,0);
 const queen=fresh('91','14','81');
 assert.equal(play(queen,'91',{targetUid:'B'}).game.hands.B[0],'81');
 const shield=fresh('91','14','18');
 const guarded=play(shield,'91',{targetUid:'B'});
 assert.equal(guarded.game.hands.B.length,2);
 assert.notEqual(guarded.game.hands.B[0],'18');
});
test('todos protegidos: carta dirigida se descarta sin acceder a una mano rival',()=>{
 const s=fresh('21');s.game.protected.B=true;s.game.protected.C=true;
 const next=play(s,'21');
 assert.equal(next.game.playedCards[0].cardId,'21');
 assert.equal(projectForPlayer(next,'A').privatePeeks.length,0);
});

test('Orien 22 permite mirar solo un objetivo; cancelar el segundo no bloquea la jugada',()=>{
 const s=fresh('22','14','51','62');
 const next=play(s,'22',{targetUid:'B'});
 assert.equal(next.version,1);
 assert.deepEqual(projectForPlayer(next,'A').privatePeeks.map(p=>p.cardId),['51']);
 assert.equal(projectForPlayer(next,'C').privatePeeks.length,0);
});
