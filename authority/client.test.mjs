import test from 'node:test';
import assert from 'node:assert/strict';
import {NexusAuthorityClient} from './client.mjs';
function adapter(){
 const calls=[];
 const fetcher=async(url,request)=>{
  calls.push({url,...request});
  return {ok:true,status:200,json:async()=>({
    code:'ABC234',status:'playing',game:{hand:['41'],deckCount:5,players:[]}
  })};
 };
 return {client:new NexusAuthorityClient({
  endpoint:'https://staging.nexus.example/',getIdToken:async()=> 'a.b.c',fetcher
 }),calls};
}
test('utiliza HTTPS, Firebase ID token y no envía una puntuación desde el cliente',async()=>{
 const {client,calls}=adapter();
 const result=await client.play('ABC234',1,'41',{});
 assert.deepEqual(result.game.hand,['41']);
 assert.ok(calls[0].url.startsWith('https://staging.nexus.example/rooms/ABC234/play'));
 assert.equal(calls[0].headers.Authorization,'Bearer a.b.c');
 assert.deepEqual(JSON.parse(calls[0].body),{type:'play',expectedVersion:1,cardId:'41'});
});
test('solo permite opciones de jugada autorizadas',async()=>{
 const {client}=adapter();
 assert.throws(()=>client.play('ABC234',0,'41',{puntos:{a:99}}));
 assert.throws(()=>client.play('ABC234',0,'91',{hands:['91']}));
 assert.throws(()=>client.play('ABC234',0,'99'));
 await assert.rejects(client.play('ABC123',0,'41'));

});
test('rechaza HTTP sin cifrar y credenciales embebidas en URL',()=>{
 assert.throws(()=>new NexusAuthorityClient({
  endpoint:'http://localhost:8787',getIdToken:async()=> 'a.b.c',fetcher:()=>{}
 }));
 assert.throws(()=>new NexusAuthorityClient({
  endpoint:'https://user:pass@staging.example',getIdToken:async()=> 'a.b.c',fetcher:()=>{}
 }));
});
test('los modos privados y públicos conservan parámetros y validación de nombres',async()=>{
 const {client,calls}=adapter();
 await client.create('ABC234','duelo','Jugador',{targetPoints:5,turnMs:60000});
 assert.deepEqual(JSON.parse(calls[0].body),{
  mode:'duelo',name:'Jugador',targetPoints:5,turnMs:60000
 });
 await client.join('ABC234','Rival');
 assert.deepEqual(JSON.parse(calls[1].body),{name:'Rival'});
 assert.throws(()=>client.create('ABC234','arcade','Jugador'));
 assert.throws(()=>client.join('ABC234','<script>'));
});
test('no incorpora datos de terceros en respuestas fallidas',async()=>{
 const client=new NexusAuthorityClient({
  endpoint:'https://staging.example',getIdToken:async()=> 'a.b.c',
  fetcher:async()=>({ok:false,status:403,json:async()=>({error:'No perteneces a esta partida'})})
 });
 await assert.rejects(client.state('ABC234'),/No perteneces a esta partida/);
});

test('cliente seguro: solicitudes de revancha, reingreso, control de pausa y apertura',async()=>{
 const {client,calls}=adapter();
 await client.requestReentry('ABC234','Jugador');
 await client.reentryStatus('ABC234');
 await client.resolveReentry('ABC234','new-uid',true);
 await client.setReentryOpen('ABC234',false);
 await client.requestRematch('ABC234');
 await client.startRematch('ABC234');
 await client.pause('ABC234',true);
 assert.deepEqual(calls.map(x=>new URL(x.url).pathname),[
  '/rooms/ABC234/reentry-request','/rooms/ABC234/reentry-status',
  '/rooms/ABC234/reentry-resolve','/rooms/ABC234/reentry-config',
  '/rooms/ABC234/rematch-request','/rooms/ABC234/rematch-start',
  '/rooms/ABC234/pause'
 ]);
 assert.deepEqual(JSON.parse(calls[2].body),{requesterUid:'new-uid',accept:true});
 assert.deepEqual(JSON.parse(calls[3].body),{open:false});
 assert.deepEqual(JSON.parse(calls[6].body),{paused:true});
 assert.throws(()=>client.resolveReentry('ABC234','',true));
 assert.throws(()=>client.setReentryOpen('ABC234','si'));
});
test('búsqueda de partidas públicas sin directorio ni lectura de salas privadas',async()=>{
 const calls=[];
 const client=new NexusAuthorityClient({
  endpoint:'https://staging.nexus.example',getIdToken:async()=> 'a.b.c',
  fetcher:async(url,request)=>{
   calls.push({url,method:request.method,body:request.body});
   const mode=url.endsWith('/availability')?'availability':'other';
   const code=new URL(url).pathname.split('/')[2];
   if(mode==='availability')
    return {ok:true,status:200,json:async()=>({
      available:code==='ABC234',mode:'rapida',count:1,maxPlayers:8
    })};
   return {ok:true,status:200,json:async()=>({code,status:'waiting',players:[]})};
  }
 });
 const found=await client.findPublic('rapida','Ana',['ABC245','ABC234'],['ABC255']);
 assert.equal(found.code,'ABC234');
 assert.equal(calls.filter(x=>x.url.endsWith('/join')).length,1);
 assert.equal(calls.filter(x=>x.url.endsWith('/create')).length,0);
 assert.ok(calls.every(x=>!x.url.includes('/salas/')));
 const cancelled=await client.findPublic('rapida','Ana',['ABC234'],['ABC255'],{
  shouldContinue:()=>false
 });
 assert.equal(cancelled,null);
});
test('cuando no existe sala pública, la crea en una plaza determinista',async()=>{
 const calls=[];
 const client=new NexusAuthorityClient({
  endpoint:'https://staging.nexus.example',getIdToken:async()=> 'a.b.c',
  fetcher:async(url,request)=>{
   calls.push(new URL(url).pathname);
   if(url.endsWith('/availability'))return {ok:true,status:200,json:async()=>({available:false})};
   return {ok:true,status:201,json:async()=>({code:'ABC255',status:'waiting',players:[]})};
  }
 });
 const created=await client.findPublic('duelo','Ana',['ABC234'],['ABC255']);
 assert.equal(created.code,'ABC255');
 assert.deepEqual(calls,['/rooms/ABC234/availability','/rooms/ABC255/create']);
});
