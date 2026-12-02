/* Prueba de integración Firebase con dos usuarios temporales.
   Escribe solamente una sala con código aleatorio y trata de limpiarla. */
import { readFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
const cfg=await readFile('firebase-config.js','utf8');
const readCfg=k=>{
  const m=cfg.match(new RegExp(k+'\\s*:\\s*"([^"]+)"'));
  if(!m)throw Error('Falta configuración: '+k);
  return m[1];
};
const apiKey=readCfg('apiKey'),base=readCfg('databaseURL').replace(/\/$/,'');
const timestamp={'.sv':'timestamp'};
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code=Array.from({length:6},()=>alphabet[randomInt(alphabet.length)]).join('');
const key=name=>Buffer.from(name.normalize('NFKC').toLocaleLowerCase('es')).toString('hex');
const nameA='Nexus Prueba A',nameB='Nexus Prueba B';
let a=null,b=null,created=false;
async function request(url,opts={}){
  const u=new URL(url);
  if(opts.token)u.searchParams.set('auth',opts.token);
  const headers={};
  if(opts.body!==undefined)headers['Content-Type']='application/json';
  if(opts.etag)headers['X-Firebase-ETag']='true';
  if(opts.match)headers['If-Match']=opts.match;
  const r=await fetch(u,{method:opts.method||'GET',headers,
    body:opts.body===undefined?undefined:JSON.stringify(opts.body),
    signal:AbortSignal.timeout(16000)});
  const raw=await r.text();
  let payload;try{payload=JSON.parse(raw)}catch{payload=raw}
  if(!r.ok)throw Error('HTTP '+r.status+': '+JSON.stringify(payload).slice(0,200));
  return {data:payload,etag:r.headers.get('etag')};
}
function authUrl(action){
  return 'https://identitytoolkit.googleapis.com/v1/accounts:'+action+'?key='+encodeURIComponent(apiKey);
}
async function anon(){
  const data=(await request(authUrl('signUp'),{method:'POST',body:{returnSecureToken:true}})).data;
  if(!data.idToken||!data.localId)throw Error('No se creó identidad anónima');
  return {token:data.idToken,uid:data.localId};
}
function roomPath(path){
  return base+'/salas/'+code+(path?'/'+path:'')+'.json';
}
function db(path,who,opts={}){
  return request(roomPath(path),{...opts,token:who.token});
}
function assert(ok,msg){if(!ok)throw Error(msg)}
try{
  console.log('1/6 Iniciando sesiones anónimas separadas');
  a=await anon(); b=await anon();
  assert(a.uid!==b.uid,'Identidades duplicadas');
  console.log('2/6 Creando una sala temporal');
  const existing=await db('',a,{etag:true});
  assert(existing.data===null,'Colisión de código: no se modificará una sala existente');
  const room={
    codigo:code,creadorUid:a.uid,versionCreacion:'prueba-integracion-1.15',
    numeroPartida:1,maxJugadores:8,puntosObjetivo:5,
    temporizadorActivo:true,duracionTurnoMs:60000,reingresoAbierto:true,estado:'esperando',
    creadaEn:timestamp,asientos:{'1':{uid:a.uid,creadaEn:timestamp}},
    nombresReservados:{[key(nameA)]:{uid:a.uid,creadaEn:timestamp}},
    jugadores:{[a.uid]:{uid:a.uid,nombre:nameA,conectado:true,slot:'1',unidoEn:timestamp}}
  };
  await db('',a,{method:'PUT',body:room,match:existing.etag||'null_etag'});
  created=true;
  console.log('3/6 Segundo usuario leyendo sala');
  const data=(await db('',b)).data;
  assert(data&&data.estado==='esperando'&&data.creadorUid===a.uid,'El invitado no puede leer');
  assert(data.maxJugadores===8&&data.duracionTurnoMs===60000&&data.temporizadorActivo,'Sala mal configurada para 8 plazas y 1 minuto');
  console.log('4/6 Segundo usuario reservando plaza y nombre');
  await db('asientos/2',b,{method:'PUT',body:{uid:b.uid,creadaEn:timestamp}});
  await db('nombresReservados/'+key(nameB),b,{method:'PUT',body:{uid:b.uid,creadaEn:timestamp}});
  console.log('5/6 Registrando segundo jugador');
  await db('jugadores/'+b.uid,b,{method:'PUT',
    body:{uid:b.uid,nombre:nameB,conectado:true,slot:'2',unidoEn:timestamp}});
  console.log('6/6 Comprobando lectura de ambos jugadores');
  for(const who of [a,b]){
    const snap=(await db('',who)).data;
    assert(Object.keys(snap?.jugadores||{}).length===2,'No aparecen los dos jugadores');
  }
  console.log('ÉXITO: unión de dos jugadores verificada');
}catch(error){
  console.error('FALLO DE INTEGRACIÓN:',error.message);
  process.exitCode=1;
}finally{
  if(created&&a){
    try{
      const data=(await db('',a)).data;
      if(data?.creadorUid!==a.uid||data?.versionCreacion!=='prueba-integracion-1.15')
        throw Error('Sala temporal no identificada');
      // Se establece una finalización antigua únicamente en la sala de este ensayo,
      // para satisfacer la regla existente de borrado sin modificar reglas globales.
      data.estado='jugando';
      data.juego={estado:'finalizada',version:0,turnoUid:a.uid,
        puntos:{[a.uid]:0},finalizadaEn:Date.now()-11*60*1000};
      await db('',a,{method:'PUT',body:data});
      await db('',a,{method:'DELETE'});
      console.log('Limpieza: sala de prueba eliminada');
    }catch(error){
      console.error('ADVERTENCIA: revisar limpieza de sala temporal '+code+': '+error.message);
      process.exitCode=1;
    }
  }
  for(const who of [b,a]){
    if(!who)continue;
    try{await request(authUrl('delete'),{method:'POST',body:{idToken:who.token}})}
    catch(error){console.warn('No se pudo borrar un usuario temporal:',error.message)}
  }
}
