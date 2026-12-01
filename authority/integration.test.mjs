import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {NexusRoom} from './worker.mjs';
Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
const CODE='ABC234';
function fixture(){
 const cache=new Map();
 const storage={
  async get(k){const item=cache.get(k);return item===undefined?undefined:structuredClone(item)},
  async put(k,v){cache.set(k,structuredClone(v))},
  async setAlarm(time){cache.set('alarm',time)}
 };
 const server=new NexusRoom({storage},{ALLOWED_ORIGIN:'https://jmrb92.github.io'});
 const req=async(uid,action='',data,method)=>{
  const verb=method||(data===undefined?'GET':'POST');
  const response=await server.fetch(new Request('https://nexus-authority.test/rooms/'+CODE+(action?'/'+action:''),{
   method:verb,headers:{'x-nexus-verified-uid':uid,'Content-Type':'application/json'},
   body:verb==='GET'?undefined:JSON.stringify(data)
  }));
  return {status:response.status,body:await response.json()};
 };
 const create=(mode='privada',uid='host')=>req(uid,'create',{name:'Host',mode});
 const join=(uid,name)=>req(uid,'join',{name});
 return {storage,server,req,create,join};
}
test('emparejamiento: búsqueda pública sin nombres; salas privadas invisibles',async()=>{
 const p=fixture();
 await p.create('privada');
 assert.deepEqual((await p.req('third','availability')).body,{available:false});
 assert.equal((await p.req('third')).status,403);
 const d=fixture();await d.create('duelo');
 const available=await d.req('third','availability');
 assert.equal(available.status,200);
 assert.equal(available.body.available,true);
 assert.equal(available.body.count,1);
 assert.equal(JSON.stringify(available.body).includes('Host'),false);
 assert.equal(JSON.stringify(available.body).includes('uid'),false);
 assert.equal((await d.req('third')).status,403);
 await d.join('rival','Rival');
 assert.deepEqual((await d.req('third','availability')).body,{available:false});
});
test('reincorporación con UID anterior recupera mano y no cambia puntos ni turno',async()=>{
 const s=fixture();
 await s.create();await s.join('old','Rival');
 assert.equal((await s.req('host','start',{})).status,200);
 const previous=await s.storage.get('room');
 const oldCards=previous.game.game.hands.old;
 const oldTurn=previous.game.game.turnUid;
 await s.req('old','leave',{});
 assert.equal((await s.req('new','reentry-request',{name:'Rival'})).status,200);
 assert.equal((await s.req('external','reentry-status')).status,404);
 assert.equal((await s.req('new')).status,403);
 assert.equal((await s.req('new','play',{type:'play'})).status,403);
 const host=(await s.req('host')).body;
 assert.equal(host.reentryRequests.length,1);
 const result=await s.req('host','reentry-resolve',{requesterUid:'new',accept:true});
 assert.equal(result.status,200);
 assert.equal((await s.req('new','reentry-status')).body.status,'accepted');
 assert.equal((await s.req('old')).status,403);
 const reentered=(await s.req('new')).body;
 assert.deepEqual(reentered.game.hand,oldCards);
 assert.equal(reentered.game.players.find(p=>p.uid==='new').score,0);
 assert.equal(reentered.game.turnUid,oldTurn==='old'?'new':oldTurn);
 assert.equal(reentered.players.some(p=>p.uid==='old'),false);
 assert.equal(reentered.players.some(p=>p.uid==='new'),true);
});
test('anfitrión puede bloquear y rechazar un reingreso sin revelar el mazo',async()=>{
 const s=fixture();await s.create();await s.join('old','Rival');
 await s.req('host','start',{});await s.req('old','leave',{});
 assert.equal((await s.req('host','reentry-config',{open:false})).status,200);
 assert.equal((await s.req('new','reentry-request',{name:'Rival'})).status,403);
 await s.req('host','reentry-config',{open:true});
 await s.req('new','reentry-request',{name:'Rival'});
 assert.equal((await s.req('old','reentry-resolve',{requesterUid:'new',accept:true})).status,403);
 const rejected=await s.req('host','reentry-resolve',{requesterUid:'new',accept:false});
 assert.equal(rejected.status,200);
 assert.equal((await s.req('new','reentry-status')).body.status,'rejected');
 assert.equal((await s.req('new')).status,403);
});
test('revancha: solo anfitrión, dos solicitudes, conserva marcador y reinicia',async()=>{
 const s=fixture();await s.create();await s.join('old','Rival');
 await s.req('host','start',{});
 const room=await s.storage.get('room');
 room.status='finished';room.game.status='finished';room.game.players[0].score=5;
 room.finishedAt=Date.now();
 room.lastResult={number:1,finishedAt:room.finishedAt,
  scores:room.game.players.map(p=>({uid:p.uid,name:p.name,score:p.score}))};
 await s.storage.put('room',room);
 assert.equal((await s.req('old','rematch-start',{})).status,403);
 assert.equal((await s.req('host','rematch-start',{})).status,409);
 assert.equal((await s.req('host','rematch-request',{})).status,200);
 assert.equal((await s.req('old','rematch-request',{})).status,200);
 assert.equal((await s.req('host','rematch-start',{})).status,200);
 const after=(await s.req('host')).body;
 assert.equal(after.status,'playing');
 assert.equal(after.number,2);
 assert.equal(after.game.round,1);
 assert.equal(after.game.players.find(p=>p.uid==='host').score,0);
 const stored=await s.storage.get('room');
 assert.equal(stored.results.length,1);
 assert.equal(stored.results[0].scores.find(p=>p.uid==='host').score,5);
 assert.equal(stored.rematch,null);
});
test('revancha impide entrar a jugadores que no votaron',async()=>{
 const s=fixture();await s.create();await s.join('old','Rival');await s.join('third','Tercero');
 await s.req('host','start',{});
 const room=await s.storage.get('room');
 room.status='finished';room.game.status='finished';
 await s.storage.put('room',room);
 await s.req('host','rematch-request',{});
 await s.req('old','rematch-request',{});
 await s.req('host','rematch-start',{});
 const state=await s.storage.get('room');
 assert.equal(state.players.length,2);
 assert.equal((await s.req('third')).status,403);
 assert.equal((await s.req('third','play',{type:'play'})).status,403);
});
test('partida rápida: 60 s de inicio inmutables aunque entren más jugadores',async()=>{
 const s=fixture();await s.create('rapida');await s.join('b','Rival');
 const initial=(await s.storage.get('room')).startAt;
 await s.join('c','Tercero');
 const late=(await s.storage.get('room')).startAt;
 assert.equal(initial,late);
 assert.equal((await s.req('b','start',{})).status,403);
 const room=await s.storage.get('room');
 room.startAt=Date.now()-61000;
 await s.storage.put('room',room);
 await s.server.alarm();
 assert.equal((await s.storage.get('room')).status,'playing');
 assert.equal((await s.req('host')).body.game.players.length,3);
});
test('pausa: anfitrión privado detiene cronómetro, invitados no pueden',async()=>{
 const s=fixture();await s.create();await s.join('b','Rival');
 await s.req('host','start',{});
 assert.equal((await s.req('b','pause',{paused:true})).status,403);
 const original=await s.storage.get('room');
 assert.equal((await s.req('host','pause',{paused:true})).status,200);
 assert.equal((await s.req('host','pause',{paused:false})).status,200);
 const resumed=await s.storage.get('room');
 assert.ok(resumed.game.game.turnStartedAt>=original.game.game.turnStartedAt);
 assert.equal(resumed.paused,false);
});
test('estado privado: los resultados de Curioso no se divulgan por errores de rechazo',async()=>{
 const s=fixture();await s.create();await s.join('b','Rival');await s.req('host','start',{});
 const current=(await s.storage.get('room')).game;
 assert.equal(current.players.length,2);
 const outsider=await s.req('outsider','play',{type:'play',expectedVersion:0,cardId:'41'});
 assert.equal(outsider.status,403);
 assert.equal(JSON.stringify(outsider.body).includes('hands'),false);
 const host=(await s.req('host')).body,guest=(await s.req('b')).body;
 assert.equal(host.game.hand.length+guest.game.hand.length,3);
 assert.equal(host.game.hands,undefined);
 assert.equal(guest.game.hands,undefined);
});

test('sala pública caducada elimina efectivamente sus datos del DO local',async()=>{
 const s=fixture();await s.create('rapida');
 const stored=await s.storage.get('room');
 stored.createdAt=Date.now()-16*60*1000;
 await s.storage.put('room',stored);
 await s.server.alarm();
 assert.equal(await s.storage.get('room'),null);
 assert.equal((await s.req('host')).status,404);
});
test('relevo del anfitrión tras desconexión: se libera su plaza sin bloquear el inicio',async()=>{
 const s=fixture();await s.create('rapida');await s.join('b','Rival');
 await s.join('c','Tercero');
 const old=await s.storage.get('room');
 const before=old.startAt;
 const host=old.players.find(p=>p.uid==='host');
 host.lastSeenAt=Date.now()-40000;host.connected=true;
 await s.storage.put('room',old);
 await s.server.alarm();
 const next=await s.storage.get('room');
 assert.equal(next.hostUid,'b');
 assert.equal(next.players.length,2);
 assert.equal(next.players.some(p=>p.uid==='host'),false);
 assert.equal(next.startAt,before);
 assert.ok(next.players.every(p=>p.connected));
});
test('la misma solicitud de reingreso no puede prorrogar su caducidad',async()=>{
 const s=fixture();await s.create();await s.join('old','Rival');
 await s.req('host','start',{});await s.req('old','leave',{});
 const first=(await s.req('new','reentry-request',{name:'Rival'})).body;
 const second=(await s.req('new','reentry-request',{name:'Rival'})).body;
 assert.equal(first.status,'pending');
 assert.equal(second.expiresAt,first.expiresAt);
});

test('un código privado y uno inexistente muestran exactamente el mismo resumen público',async()=>{
 const absent=fixture(),privateRoom=fixture();
 await privateRoom.create('privada');
 const a=await absent.req('outside','availability');
 const b=await privateRoom.req('outside','availability');
 assert.deepEqual(a,{status:200,body:{available:false}});
 assert.deepEqual(a,b);
});

test('creaciones simultáneas del mismo código: solo se confirma una',async()=>{
 const room=fixture();
 const outcomes=await Promise.all([
  room.req('alice','create',{name:'Alice',mode:'privada'}),
  room.req('bob','create',{name:'Bob',mode:'privada'})
 ]);
 assert.deepEqual(outcomes.map(x=>x.status).sort((a,b)=>a-b),[201,409]);
 const saved=await room.storage.get('room');
 assert.equal(saved.players.length,1);
 assert.ok(['alice','bob'].includes(saved.hostUid));
});
test('peticiones paralelas de ingreso: cada UID conserva asiento único, sin pérdidas',async()=>{
 const room=fixture();await room.create();
 const users=Array.from({length:7},(_,i)=>'p'+i);
 const outcomes=await Promise.all(users.map(uid=>
   room.req(uid,'join',{name:'Jugador '+uid})));
 assert.ok(outcomes.every(x=>x.status===200));
 const saved=await room.storage.get('room');
 assert.equal(saved.players.length,8);
 assert.equal(new Set(saved.players.map(p=>p.uid)).size,8);
 const ninth=await room.req('extra','join',{name:'Noveno'});
 assert.equal(ninth.status,409);
});
test('heartbeat concurrente no deshace una jugada ni revierte su versión',async()=>{
 const room=fixture();await room.create('duelo');await room.join('b','Rival');
 const start=(await room.req('host')).body;
 assert.equal(start.status,'playing');
 const actor=start.game.turnUid;
 const current=(await room.req(actor)).body;
 const card=current.game.hand.find(id=>['02','18','41','42','43','62','72','81'].includes(id));
 if(card){
  const [played,alive]=await Promise.all([
   room.req(actor,'play',{type:'play',expectedVersion:0,cardId:card}),
   room.req('b','heartbeat',{})
  ]);
  assert.equal(played.status,200);
  assert.equal(alive.status,200);
  assert.equal((await room.req('host')).body.game.version,1);
 }
});

test('las partidas sin temporizador detectan desconexión real sin eliminar la mano',async()=>{
 const fx=fixture();
 await fx.create();await fx.join('rival','Rival');
 await fx.req('host','start',{});
 const before=await fx.storage.get('room');
 const cards=structuredClone(before.game.game.hands.rival);
 const rival=before.players.find(p=>p.uid==='rival');
 rival.lastSeenAt=Date.now()-40000;rival.connected=true;
 await fx.storage.put('room',before);
 await fx.server.alarm();
 const after=await fx.storage.get('room');
 assert.equal(after.players.find(p=>p.uid==='rival').connected,false);
 assert.equal(after.game.players.find(p=>p.uid==='rival').connected,false);
 assert.deepEqual(after.game.game.hands.rival,cards);
 assert.equal(after.status,'playing');
 const request=await fx.req('new-device','reentry-request',{name:'Rival'});
 assert.equal(request.status,200);
 const approval=await fx.req('host','reentry-resolve',{requesterUid:'new-device',accept:true});
 assert.equal(approval.status,200);
 assert.deepEqual((await fx.req('new-device')).body.game.hand,cards);
});
test('revanchas: sin solicitudes expiran 10 minutos después del final, nunca 48 horas',async()=>{
 const fx=fixture();await fx.create();await fx.join('b','Rival');await fx.req('host','start',{});
 const before=await fx.storage.get('room');
 before.status='finished';before.game.status='finished';
 before.finishedAt=Date.now()-11*60*1000;
 await fx.storage.put('room',before);
 await fx.server.alarm();
 assert.equal(await fx.storage.get('room'),null);
 assert.equal((await fx.req('host')).status,404);
});
test('revancha: primera solicitud mantiene una ventana única de diez minutos',async()=>{
 const fx=fixture();await fx.create();await fx.join('b','Rival');await fx.req('host','start',{});
 const before=await fx.storage.get('room');
 before.status='finished';before.game.status='finished';
 before.finishedAt=Date.now()-2*60*1000;
 await fx.storage.put('room',before);
 await fx.req('host','rematch-request',{});
 const first=(await fx.storage.get('room')).rematch.firstAt;
 await fx.req('host','rematch-request',{});
 assert.equal((await fx.storage.get('room')).rematch.firstAt,first);
 const deadline=await fx.storage.get('alarm');
 assert.equal(deadline,first+10*60*1000);
});
test('sala en juego caduca y borra toda la información pasadas las 48 horas',async()=>{
 const fx=fixture();await fx.create();await fx.join('b','Rival');await fx.req('host','start',{});
 const before=await fx.storage.get('room');
 before.createdAt=Date.now()-49*60*60*1000;
 await fx.storage.put('room',before);
 await fx.server.alarm();
 assert.equal(await fx.storage.get('room'),null);
 assert.equal((await fx.req('host')).status,404);
});
test('las salas con juego sin temporizador siguen programando alarma de presencia',async()=>{
 const fx=fixture();await fx.create();await fx.join('b','Rival');await fx.req('host','start',{});
 const stored=await fx.storage.get('room');
 assert.equal(stored.turnMs,0);
 const alarm=await fx.storage.get('alarm');
 assert.ok(Number.isFinite(alarm));
 assert.ok(alarm>stored.createdAt);
 assert.ok(alarm<=Date.now()+31000);
});

test('una partida sin cronómetro no se bloquea por un turno desconectado durante dos minutos',async()=>{
 const fx=fixture();await fx.create();await fx.join('b','Rival');await fx.req('host','start',{});
 const stored=await fx.storage.get('room');
 const active=stored.game.game.turnUid;
 const player=stored.players.find(p=>p.uid===active);
 player.connected=false;player.disconnectedAt=Date.now()-121000;
 player.lastSeenAt=player.disconnectedAt;
 stored.game.players.find(p=>p.uid===active).connected=false;
 await fx.storage.put('room',stored);
 await fx.server.alarm();
 const next=await fx.storage.get('room');
 assert.equal(next.game.version,1);
 assert.ok(next.game.game.history.some(entry=>entry.text.includes('desconectado')));
 assert.ok(next.game.game.round>=2);
 assert.equal(next.status,'playing');
 const later=(await fx.req('host')).body;
 assert.equal(later.game.version,1);
});
