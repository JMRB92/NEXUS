import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {NexusRoom,verifyFirebaseToken} from './worker.mjs';
Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
const b64=obj=>Buffer.from(JSON.stringify(obj)).toString('base64url');
function room(){
 const map=new Map();
 const storage={
  async get(key){return map.get(key)},
  async put(key,value){map.set(key,structuredClone(value))},
  async setAlarm(ms){map.set('alarm',ms)},
  async delete(key){map.delete(key)}
 };
 return new NexusRoom({storage},{ALLOWED_ORIGIN:'https://jmrb92.github.io'});
}
async function ask(instance,uid,method,action='',data={}){
 const req=new Request('https://nexus-authority.example/rooms/ABC234'+(action?'/'+action:''),{
  method,headers:{'x-nexus-verified-uid':uid,'Content-Type':'application/json'},
  body:method==='GET'?undefined:JSON.stringify(data)
 });
 const resp=await instance.fetch(req);
 return {status:resp.status,data:await resp.json()};
}
test('UID externo no puede consultar partidas privadas ni escribir estado',async()=>{
 const r=room();
 assert.equal((await ask(r,'a','POST','create',{name:'Host',mode:'privada'})).status,201);
 assert.equal((await ask(r,'outsider','GET')).status,403);
 assert.equal((await ask(r,'outsider','POST','play',{type:'play',expectedVersion:0})).status,403);
});
test('el servidor arbitra inicio, manos privadas y rechaza cualquier puntuación externa',async()=>{
 const r=room();
 await ask(r,'a','POST','create',{name:'Host',mode:'privada'});
 assert.equal((await ask(r,'a','POST','start')).status,409);
 await ask(r,'b','POST','join',{name:'Rival'});
 assert.equal((await ask(r,'a','POST','start')).status,200);
 const a=await ask(r,'a','GET'),b=await ask(r,'b','GET');
 assert.equal(a.data.game.status,'playing');
 assert.equal(a.data.game.deck,undefined);
 assert.equal(a.data.game.hands,undefined);
 assert.equal(b.data.game.deck,undefined);
 assert.equal(b.data.game.hands,undefined);
 assert.equal(a.data.game.hand.length+b.data.game.hand.length,3);
 const uid=a.data.game.turnUid;
 const bad=await ask(r,uid,'POST','play',{type:'play',expectedVersion:0,puntos:{[uid]:99},
    cardId:'41'});
 assert.equal(bad.status,409);
 const finalA=(await ask(r,'a','GET')).data;
 assert.equal(finalA.game.version,0);
 assert.ok(finalA.game.players.every(p=>p.score===0));
});
test('duelo automático cuando se unen dos participantes',async()=>{
 const r=room();
 await ask(r,'a','POST','create',{name:'Host',mode:'duelo'});
 const joined=await ask(r,'b','POST','join',{name:'Rival'});
 assert.equal(joined.status,200);
 assert.equal(joined.data.game.status,'playing');
 assert.equal(joined.data.game.players.length,2);
});
test('verificación criptográfica de JWT: firma, audiencia y caducidad',async()=>{
 const kp=await webcrypto.subtle.generateKey({
  name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'
 },true,['sign','verify']);
 const jwk=await webcrypto.subtle.exportKey('jwk',kp.publicKey);
 jwk.kid='qa-key-1';
 const now=Date.now(),sec=Math.floor(now/1000);
 const payload={aud:'nexus-qa',iss:'https://securetoken.google.com/nexus-qa',
  sub:'firebase-user-1',iat:sec-10,exp:sec+120};
 async function sign(data){
  const body=b64({alg:'RS256',kid:'qa-key-1',typ:'JWT'})+'.'+b64(data);
  const signature=await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5',kp.privateKey,new TextEncoder().encode(body));
  return body+'.'+Buffer.from(signature).toString('base64url');
 }
 const token=await sign(payload);
 const fetcher=async()=>({ok:true,json:async()=>({keys:[jwk]})});
 assert.equal(await verifyFirebaseToken(token,'nexus-qa',fetcher,now),'firebase-user-1');
 await assert.rejects(verifyFirebaseToken(token,'otro-proyecto',fetcher,now));
 await assert.rejects(verifyFirebaseToken(token,'nexus-qa',fetcher,now+200000));
 const altered=token.split('.');altered[1]=b64({...payload,sub:'attacker'});
 await assert.rejects(verifyFirebaseToken(altered.join('.'),'nexus-qa',fetcher,now));
});

test('un heartbeat no puede prorrogar el cronómetro ya iniciado',async()=>{
 const r=room();
 assert.equal((await ask(r,'a','POST','create',{name:'Host',mode:'duelo'})).status,201);
 assert.equal((await ask(r,'b','POST','join',{name:'Rival'})).status,200);
 const roomState=await r.ctx.storage.get('room');
 const deadline=roomState.game.game.turnStartedAt+roomState.turnMs;
 const previous=await r.ctx.storage.get('alarm');
 assert.ok(previous<=deadline); // la alarma de presencia puede dispararse antes
 assert.equal((await ask(r,'a','POST','heartbeat')).status,200);
 const after=await r.ctx.storage.get('alarm');
 assert.ok(after<=deadline);
 const unchanged=await r.ctx.storage.get('room');
 assert.equal(unchanged.game.game.turnStartedAt+unchanged.turnMs,deadline);
});
test('la hora de inicio público se conserva aunque se reciba heartbeat',async()=>{
 const r=room();
 await ask(r,'a','POST','create',{name:'Host',mode:'rapida'});
 await ask(r,'b','POST','join',{name:'Rival'});
 const first=(await ask(r,'a','GET')).data;
 assert.equal(first.status,'waiting');
 assert.ok(Number(first.startAt)>0);
 await ask(r,'b','POST','heartbeat');
 const second=(await ask(r,'a','GET')).data;
 assert.equal(second.startAt,first.startAt);
 assert.equal(second.game,undefined);
});
test('Elowen forzosa es rechazada por la autoridad, aunque se salte la interfaz',async()=>{
 const r=room();
 await ask(r,'a','POST','create',{name:'Host',mode:'duelo'});
 await ask(r,'b','POST','join',{name:'Rival'});
 const state=await r.ctx.storage.get('room');
 const uid=state.game.game.turnUid;
 state.game.game.hands[uid]=['72','51'];
 await r.ctx.storage.put('room',state);
 const result=await ask(r,uid,'POST','play',{type:'play',expectedVersion:0,cardId:'51'});
 assert.equal(result.status,409);
 const next=await r.ctx.storage.get('room');
 assert.equal(next.game.version,0);
 assert.deepEqual(next.game.game.hands[uid],['72','51']);
});
test('un participante ajeno no puede leer nombres, cartas ni estado público de la sala',async()=>{
 const r=room();
 await ask(r,'a','POST','create',{name:'Host',mode:'duelo'});
 await ask(r,'b','POST','join',{name:'Rival'});
 const response=await ask(r,'outside','GET');
 assert.equal(response.status,403);
 assert.equal(response.data.players,undefined);
 assert.equal(response.data.game,undefined);
});
test('las opciones de sala no admiten puntuaciones ni tiempos alterados',async()=>{
 const invalid=[
  {name:'Host',mode:'duelo',puntos:{a:99}},
  {name:'Host',mode:'privada',turnMs:1500},
  {name:'Host',mode:'privada',targetPoints:999}
 ];
 for(const opts of invalid){
  const r=room();
  assert.equal((await ask(r,'a','POST','create',opts)).status,400);
  assert.equal(await r.ctx.storage.get('room'),undefined);
 }
});

test('POST demasiado grande se rechaza incluso sin Content-Length fiable',async()=>{
 const r=room();
 const forged=new Request('https://nexus-authority.example/rooms/ABC234/create',{
  method:'POST',headers:{'x-nexus-verified-uid':'attacker','Content-Type':'application/json',
    'content-length':'0'},
  body:JSON.stringify({name:'Host',mode:'privada',filler:'x'.repeat(15000)})
 });
 const response=await r.fetch(forged);
 assert.equal(response.status,413);
 assert.equal(await r.ctx.storage.get('room'),undefined);
});
