/* Prueba de integración Firebase para búsqueda pública sin índice adicional.
   Crea salas temporales aisladas en códigos deterministas históricos.
   Prueba duelo y partida rápida con dos identidades anónimas y las elimina. */
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const cfg=await readFile('firebase-config.js','utf8');
const readCfg=k=>{
  const m=cfg.match(new RegExp(k+'\\s*:\\s*"([^"]+)"'));
  if(!m)throw Error('Falta configuración '+k);
  return m[1];
};
const apiKey=readCfg('apiKey'),base=readCfg('databaseURL').replace(/\/$/,'');
const sandbox={window:{},TextEncoder,crypto:globalThis.crypto};
vm.runInNewContext(await readFile('nexus-core.js','utf8'),sandbox);
const Core=sandbox.window.NexusCore;
const timestamp={'.sv':'timestamp'},key=n=>Buffer.from(n.normalize('NFKC').toLocaleLowerCase('es')).toString('hex');
const nameA='Nexus Publico A',nameB='Nexus Publico B';
const historic=Date.UTC(2024,5,5,11,30);
let a=null,b=null;
const created=[];
async function request(url,opts={}){
  const u=new URL(url);
  if(opts.token)u.searchParams.set('auth',opts.token);
  const headers={};
  if(opts.body!==undefined)headers['Content-Type']='application/json';
  if(opts.etag)headers['X-Firebase-ETag']='true';
  if(opts.match)headers['If-Match']=opts.match;
  const response=await fetch(u,{method:opts.method||'GET',headers,
    body:opts.body===undefined?undefined:JSON.stringify(opts.body),
    signal:AbortSignal.timeout(18000)});
  const raw=await response.text();
  let payload;try{payload=JSON.parse(raw)}catch{payload=raw}
  if(!response.ok)throw Error('HTTP '+response.status+': '+JSON.stringify(payload).slice(0,250));
  return {data:payload,etag:response.headers.get('etag')};
}
const authUrl=method=>'https://identitytoolkit.googleapis.com/v1/accounts:'+method+'?key='+encodeURIComponent(apiKey);
async function auth(){
  const data=(await request(authUrl('signUp'),{method:'POST',body:{returnSecureToken:true}})).data;
  if(!data.idToken||!data.localId)throw Error('No se pudo crear identidad anónima');
  return {token:data.idToken,uid:data.localId};
}
function db(code,path,who,opts={}){
  const url=base+'/salas/'+code+(path?'/'+path:'')+'.json';
  return request(url,{...opts,token:who.token});
}
function assert(ok,msg){if(!ok)throw Error(msg)}
try{
  console.log('1/8 Autenticando dos jugadores independientes');
  a=await auth();b=await auth();assert(a.uid!==b.uid,'Identidades repetidas');
  const times=[...Core.publicRoomCandidates('duelo',historic)];
  assert(times.includes(Core.publicRoomCode('duelo',historic,0)),'El buscador y el generador no coinciden');
  for(const mode of ['duelo','rapida']){
    const code=Core.publicRoomCode(mode,historic,7);
    console.log('2/8 Creando sala temporal '+mode+' por código público compartido');
    const before=await db(code,'',a,{etag:true});
    assert(before.data===null,'Código público de ensayo ya utilizado; no se tocará');
    const room={
      codigo:code,creadorUid:a.uid,versionCreacion:'prueba-integracion-1.20',
      tipoSala:mode,numeroPartida:1,maxJugadores:mode==='duelo'?2:8,
      puntosObjetivo:5,temporizadorActivo:false,duracionTurnoMs:120000,
      reingresoAbierto:true,estado:'esperando',creadaEn:timestamp,
      asientos:{'1':{uid:a.uid,creadaEn:timestamp}},
      nombresReservados:{[key(nameA)]:{uid:a.uid,creadaEn:timestamp}},
      jugadores:{[a.uid]:{uid:a.uid,nombre:nameA,conectado:true,slot:'1',unidoEn:timestamp}}
    };
    await db(code,'',a,{method:'PUT',body:room,match:before.etag||'null_etag'});
    created.push(code);
    console.log('3/8 Segundo jugador descubre y lee la sala sin índice público');
    const shared=Core.publicRoomCode(mode,historic,7);
    assert(shared===code,'La identidad no calculó el mismo código');
    const available=(await db(shared,'',b)).data;
    assert(available?.tipoSala===mode&&available?.estado==='esperando','El jugador no ve la sala');
    assert(Core.publicCanJoin(available,mode,Date.now()),'La sala no aparece como disponible');
    console.log('4/8 Segundo jugador reserva plaza');
    await db(code,'asientos/2',b,{method:'PUT',body:{uid:b.uid,creadaEn:timestamp}});
    console.log('5/8 Segundo jugador reserva nombre');
    await db(code,'nombresReservados/'+key(nameB),b,{method:'PUT',body:{uid:b.uid,creadaEn:timestamp}});
    console.log('6/8 Segundo jugador se incorpora');
    await db(code,'jugadores/'+b.uid,b,{method:'PUT',
      body:{uid:b.uid,nombre:nameB,conectado:true,slot:'2',unidoEn:timestamp}});
    console.log('7/8 Comprobando los dos jugadores y la modalidad '+mode);
    for(const who of [a,b]){
      const live=(await db(code,'',who)).data;
      assert(Object.keys(live?.jugadores||{}).length===2,'El jugador no ve al rival');
      assert(live.maxJugadores===(mode==='duelo'?2:8),'El aforo de la modalidad es incorrecto');
      if(mode==='duelo')assert(Core.publicShouldStart(live,Date.now()),'El duelo no está preparado para empezar');
      else{
        if(who===a){
          const beforeMarker={...live,versionCreacion:'1.21'};
          assert(!Core.publicShouldStart(beforeMarker,Date.now()+65000),
            'No se debe comenzar antes de fijar la hora en Firebase');
          console.log('Fijando cuenta atrás rápida en Firebase');
          await db(code,'inicioRapidaEn',a,{method:'PUT',body:timestamp});
        }
        const latest=(await db(code,'',who)).data;
        assert(Number(latest.inicioRapidaEn)>0,'La cuenta atrás no se guardó en Firebase');
        const deadline=Core.publicMatchDeadline(latest);
        assert(deadline===Number(latest.inicioRapidaEn)+60000,'El minuto no es exacto');
        const secured={...latest,versionCreacion:'1.21'};
        assert(!Core.publicShouldStart(secured,deadline-1)&&Core.publicShouldStart(secured,deadline),
          'La cuenta atrás fija de 60 segundos no se respeta');
        secured.jugadores[b.uid].conectado=false;
        assert(Core.publicMatchDeadline(secured)===deadline,'La desconexión cambió el plazo fijo');
        assert(!Core.publicShouldStart(secured,deadline),'No debe iniciarse sin rivales conectados');
      }
    }
    if(mode==='rapida'){
      console.log('AUDITORÍA LOBBY: expulsión de desconectado y nueva incorporación');
      const deadlineBefore=Core.publicMatchDeadline((await db(code,'',a)).data);
      await db(code,'jugadores/'+b.uid,b,{method:'PATCH',
        body:{conectado:false,desconectadoEn:Date.now()-21000}});
      const offline=(await db(code,'',a)).data;
      assert(offline.jugadores[b.uid].conectado===false,'No se registró la desconexión');
      await db(code,'jugadores/'+b.uid,a,{method:'DELETE'});
      await db(code,'asientos/2',a,{method:'DELETE'});
      await db(code,'nombresReservados/'+key(nameB),a,{method:'DELETE'});
      const removed=(await db(code,'',a)).data;
      assert(!removed.jugadores[b.uid],'El anfitrión no pudo liberar la plaza');
      await db(code,'asientos/2',b,{method:'PUT',body:{uid:b.uid,creadaEn:timestamp}});
      await db(code,'nombresReservados/'+key(nameB),b,{method:'PUT',body:{uid:b.uid,creadaEn:timestamp}});
      await db(code,'jugadores/'+b.uid,b,{method:'PUT',
        body:{uid:b.uid,nombre:nameB,conectado:true,slot:'2',unidoEn:timestamp}});
      const rejoined=(await db(code,'',a)).data;
      assert(Object.keys(rejoined.jugadores||{}).length===2,'El rival no pudo reincorporarse');
      assert(Core.publicMatchDeadline(rejoined)===deadlineBefore,
        'La reconexión modificó la cuenta atrás original');
      console.log('OK: limpieza, regreso del rival y cuenta atrás fija');
    }
    console.log('8/8 Iniciando la partida con dos usuarios');
    const beforeStart=await db(code,'',a,{etag:true});
    const live=beforeStart.data;
    const cards=Core.cardsForPlayers(2).map(id=>({id,value:Number(id[0]),name:'Carta de prueba'}));
    const burned=cards.pop(),hands={},scores={};
    for(const id of [a.uid,b.uid]){hands[id]=[cards.pop()];scores[id]=0;}
    const game={
      ronda:1,mazo:cards,manos:hands,puntos:scores,turnoUid:a.uid,
      cartaRobada:false,cartaJugada:false,jugadas:[],historial:[],
      eliminados:{},cartaQuemada:burned,temporizadorActivo:false,
      duracionTurnoMs:120000,tiempoRestanteMs:120000,turnoStartedAt:Date.now(),
      partidaPausada:false,estado:'jugando',version:0
    };
    assert(Core.beginTurn(game),'El primer jugador no recibió la segunda carta');
    live.estado='jugando';live.juego=game;
    await db(code,'',a,{method:'PUT',body:live,match:beforeStart.etag||'null_etag'});
    for(const who of [a,b]){
      const started=(await db(code,'',who)).data;
      assert(started?.estado==='jugando'&&started?.juego?.cartaRobada===true,
        'El participante no pudo acceder a la partida iniciada');
      assert(started.juego.manos[a.uid].length===2,'El primer jugador no tiene dos cartas');
      assert(started.juego.manos[b.uid].length===1,'La mano del invitado es incorrecta');
    }
    console.log('OK '+mode+': descubrimiento, entrada e inicio real verificados');
  }
  console.log('ÉXITO: ambos modos se descubren, permiten entrar e iniciar con las reglas Firebase existentes');
}catch(error){
  console.error('FALLO DE INTEGRACIÓN:',error.message);
  process.exitCode=1;
}finally{
  for(const code of created){
    try{
      const data=(await db(code,'',a)).data;
      if(data?.creadorUid!==a?.uid||data?.versionCreacion!=='prueba-integracion-1.20')
        throw Error('Sala temporal no identificada');
      data.estado='jugando';
      data.juego={estado:'finalizada',version:0,turnoUid:a.uid,
        puntos:{[a.uid]:0},finalizadaEn:Date.now()-11*60*1000};
      await db(code,'',a,{method:'PUT',body:data});
      await db(code,'',a,{method:'DELETE'});
      console.log('Limpieza: sala de ensayo '+code+' eliminada');
    }catch(error){
      console.error('AVISO: limpieza de sala '+code+' pendiente:',error.message);
      process.exitCode=1;
    }
  }
  for(const who of [b,a]){
    if(!who)continue;
    try{await request(authUrl('delete'),{method:'POST',body:{idToken:who.token}})}
    catch(e){console.warn('Usuario temporal pendiente de borrado:',e.message)}
  }
}
