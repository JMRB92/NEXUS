/* Auditoría de capacidad y concurrencia con 9 identidades anónimas temporales.
   Solo escribe una sala aleatoria propiedad de una identidad de prueba. */
import {readFile} from 'node:fs/promises';
import {randomInt} from 'node:crypto';
import vm from 'node:vm';
const cfg=await readFile('firebase-config.js','utf8');
const readCfg=k=>{const m=cfg.match(new RegExp(k+'\\s*:\\s*"([^"]+)"'));if(!m)throw Error('Falta '+k);return m[1]};
const apiKey=readCfg('apiKey'),base=readCfg('databaseURL').replace(/\/$/,'');
const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',code=Array.from({length:6},()=>chars[randomInt(chars.length)]).join('');
const timestamp={'.sv':'timestamp'},key=n=>Buffer.from(n.toLocaleLowerCase('es')).toString('hex');
const sandbox={window:{},crypto:globalThis.crypto,TextEncoder};
vm.runInNewContext(await readFile('nexus-core.js','utf8'),sandbox);
const Core=sandbox.window.NexusCore;
let accounts=[],created=false;
async function request(url,opts={}){
 const u=new URL(url);if(opts.token)u.searchParams.set('auth',opts.token);
 const headers={};if(opts.body!==undefined)headers['Content-Type']='application/json';
 if(opts.etag)headers['X-Firebase-ETag']='true';
 if(opts.match)headers['If-Match']=opts.match;
 const response=await fetch(u,{method:opts.method||'GET',headers,
  body:opts.body===undefined?undefined:JSON.stringify(opts.body),signal:AbortSignal.timeout(20000)});
 const raw=await response.text();let payload;try{payload=JSON.parse(raw)}catch{payload=raw}
 if(!response.ok)throw Error('HTTP '+response.status+': '+JSON.stringify(payload).slice(0,200));
 return {data:payload,etag:response.headers.get('etag')};
}
const authUrl=method=>'https://identitytoolkit.googleapis.com/v1/accounts:'+method+'?key='+encodeURIComponent(apiKey);
async function auth(){
 const d=(await request(authUrl('signUp'),{method:'POST',body:{returnSecureToken:true}})).data;
 if(!d.idToken||!d.localId)throw Error('No se pudo iniciar sesión anónima');
 return {token:d.idToken,uid:d.localId};
}
function db(path,who,opts={}){
 return request(base+'/salas/'+code+(path?'/'+path:'')+'.json',{...opts,token:who.token});
}
function assert(ok,msg){if(!ok)throw Error(msg)}
try{
 console.log('1/7 Creando 9 sesiones independientes');
 for(let i=0;i<9;i++)accounts.push(await auth());
 assert(new Set(accounts.map(x=>x.uid)).size===9,'Hay usuarios repetidos');
 const host=accounts[0];
 const existing=await db('',host,{etag:true});assert(existing.data===null,'El código ya está ocupado');
 const room={codigo:code,creadorUid:host.uid,versionCreacion:'prueba-capacidad-8',
  numeroPartida:1,maxJugadores:8,puntosObjetivo:5,temporizadorActivo:false,estado:'esperando',
  creadaEn:timestamp,asientos:{'1':{uid:host.uid,creadaEn:timestamp}},
  nombresReservados:{[key('QA jugador 1')]:{uid:host.uid,creadaEn:timestamp}},
  jugadores:{[host.uid]:{uid:host.uid,nombre:'QA jugador 1',conectado:true,slot:'1',unidoEn:timestamp}}};
 console.log('2/7 Abriendo sala con capacidad 8');
 await db('',host,{method:'PUT',body:room,match:existing.etag||'null_etag'});
 created=true;
 console.log('3/7 Incorporando simultáneamente otros 7 jugadores');
 await Promise.all(accounts.slice(1,8).map(async(who,i)=>{
   const slot=String(i+2),name='QA jugador '+(i+2);
   await db('asientos/'+slot,who,{method:'PUT',body:{uid:who.uid,creadaEn:timestamp}});
   await db('nombresReservados/'+key(name),who,{method:'PUT',body:{uid:who.uid,creadaEn:timestamp}});
   await db('jugadores/'+who.uid,who,{method:'PUT',body:{uid:who.uid,nombre:name,conectado:true,slot,unidoEn:timestamp}});
 }));
 const state=(await db('',host)).data;
 assert(Object.keys(state?.jugadores||{}).length===8,'No hay 8 jugadores');
 const seats=Object.values(state?.asientos||{}).filter(x=>x&&x.uid);
 assert(seats.length===8,'No hay 8 plazas reservadas válidas: '+seats.length);
 assert(new Set(seats.map(x=>x.uid)).size===8,'Dos jugadores comparten la misma plaza');
 assert(Core.canStartWithPlayers(state.jugadores),'La partida no es iniciable con ocho personas');
 console.log('4/7 Intentando entrada prohibida del noveno');
 const outsider=accounts[8];let deniedSeat=false,deniedPlayer=false;
 try{await db('asientos/9',outsider,{method:'PUT',body:{uid:outsider.uid,creadaEn:timestamp}})}
 catch(e){deniedSeat=/HTTP 401/.test(e.message)}
 try{await db('jugadores/'+outsider.uid,outsider,{method:'PUT',body:{uid:outsider.uid,nombre:'QA jugador 9',conectado:true,slot:'9',unidoEn:timestamp}})}
 catch(e){deniedPlayer=/HTTP 401/.test(e.message)}
 assert(deniedSeat&&deniedPlayer,'Un noveno jugador ha atravesado el límite de plazas');
 console.log('5/7 Preparando reparto de 27 cartas con 8 participantes');
 const deck=Core.cardsForPlayers(8).map(id=>({id,value:Number(id[0]),name:'Carta '+id}));
 const burned=deck.pop(),hands={},scores={};
 for(const who of accounts.slice(0,8)){hands[who.uid]=[deck.pop()];scores[who.uid]=0;}
 const game={estado:'jugando',version:0,ronda:1,turnoUid:host.uid,mazo:deck,manos:hands,
  puntos:scores,cartaRobada:false,cartaJugada:false,jugadas:[],historial:[],
  cartaQuemada:burned,temporizadorActivo:false,duracionTurnoMs:120000,
  tiempoRestanteMs:120000,turnoStartedAt:Date.now(),partidaPausada:false,
  eliminados:{}};
 assert(Core.beginTurn(game),'El primer jugador no roba automáticamente');
 state.estado='jugando';state.juego=game;
 await db('',host,{method:'PUT',body:state});
 console.log('6/7 Verificando lectura de partida por los 8 jugadores');
 await Promise.all(accounts.slice(0,8).map(async(who)=>{
  const live=(await db('',who)).data;
  assert(live?.estado==='jugando','Un participante no ve el inicio');
  assert(Object.keys(live?.juego?.manos||{}).length===8,'Reparto incompleto');
  assert(live.juego.manos[host.uid].length===2,'El primer turno no recibe dos cartas');
 }));
 console.log('7/7 OK: 8 simultáneos, bloqueo del noveno e inicio para todos');
}catch(e){console.error('FALLO AUDITORÍA 8:',e.message);process.exitCode=1}
finally{
 if(created){
  try{
   const host=accounts[0],value=(await db('',host)).data;
   if(value?.creadorUid!==host.uid||value?.versionCreacion!=='prueba-capacidad-8')throw Error('Sala no identificada');
   value.estado='jugando';value.juego={estado:'finalizada',version:0,turnoUid:host.uid,
     puntos:{[host.uid]:0},finalizadaEn:Date.now()-11*60*1000};
   await db('',host,{method:'PUT',body:value});await db('',host,{method:'DELETE'});
   console.log('Limpieza: sala de ocho participantes eliminada');
  }catch(e){console.error('AVISO limpieza:',e.message);process.exitCode=1}
 }
 for(const who of accounts){try{await request(authUrl('delete'),{method:'POST',body:{idToken:who.token}})}catch(e){console.warn('Usuario de ensayo pendiente:',e.message)}}
}
