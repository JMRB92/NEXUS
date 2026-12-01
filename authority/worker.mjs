/* NEXUS Trusted Authority (pruebas): Cloudflare Worker + SQLite Durable Object.
   Código aislado de producción; se activará solo tras despliegue y migración del cliente. */
import {createMatch,projectForPlayer,applyGameAction,applyTimeout,applyAbandonedTurn} from './game-engine.mjs';
const JWK_URL='https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const textEncoder=new TextEncoder();
let jwksCache=null,jwksCachedUntil=0;
function error(message,status=400){const e=new Error(message);e.status=status;throw e}
function decodeBase64Url(value){
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]+$/.test(value))error('Token malformado',401);
  const bin=atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4));
  return Uint8Array.from(bin,c=>c.charCodeAt(0));
}
function jsonPart(value){try{return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)))}catch(_){error('Token malformado',401)}}
async function googleKeys(fetcher){
  if(jwksCache&&Date.now()<jwksCachedUntil)return jwksCache;
  const response=await fetcher(JWK_URL,{signal:AbortSignal.timeout(6000)});
  if(!response.ok)error('No se pudo validar la sesión',503);
  const data=await response.json();
  if(!Array.isArray(data.keys)||!data.keys.length)error('Claves de autenticación no disponibles',503);
  jwksCache=data.keys;jwksCachedUntil=Date.now()+5*60*1000;
  return jwksCache;
}
export async function verifyFirebaseToken(token,projectId,fetcher=fetch,now=Date.now()){
  const parts=String(token||'').split('.');
  if(parts.length!==3)error('Autenticación requerida',401);
  const header=jsonPart(parts[0]),payload=jsonPart(parts[1]);
  if(header.alg!=='RS256'||typeof header.kid!=='string'||!header.kid)error('Firma no válida',401);
  const keys=await googleKeys(fetcher);
  const publicJwk=keys.find(key=>key.kid===header.kid&&key.kty==='RSA');
  if(!publicJwk)error('Clave de autenticación desconocida',401);
  const publicKey=await crypto.subtle.importKey('jwk',publicJwk,
    {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  const verified=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',publicKey,
    decodeBase64Url(parts[2]),textEncoder.encode(parts[0]+'.'+parts[1]));
  if(!verified)error('Firma no válida',401);
  const sec=Math.floor(now/1000);
  if(payload.aud!==projectId||payload.iss!=='https://securetoken.google.com/'+projectId||
     !Number.isInteger(payload.exp)||payload.exp<=sec||
     !Number.isInteger(payload.iat)||payload.iat>sec||
     typeof payload.sub!=='string'||!payload.sub||payload.sub.length>128)
    error('Sesión caducada o no válida',401);
  return payload.sub;
}
function respond(data,status=200,origin='https://jmrb92.github.io'){
  return new Response(JSON.stringify(data),{status,headers:{
    'Content-Type':'application/json; charset=utf-8',
    'Cache-Control':'no-store',
    'Access-Control-Allow-Origin':origin,
    'Vary':'Origin'
  }});
}
const namesEqual=(a,b)=>a.normalize('NFKC').toLocaleLowerCase('es')===b.normalize('NFKC').toLocaleLowerCase('es');
const acceptableName=name=>typeof name==='string'&&name.trim().length>0&&name.length<=20&&!/[<>]/.test(name);
const allowedMode=mode=>['privada','rapida','duelo'].includes(mode);
const publicMode=mode=>mode==='rapida'||mode==='duelo';
const PUBLIC_WAIT_LIMIT_MS=15*60*1000;
const ROOM_WAIT_LIMIT_MS=48*60*60*1000;
const HEARTBEAT_GRACE_MS=30000;
const DISCONNECTED_TURN_GRACE_MS=2*60*1000;
const REENTRY_TTL_MS=5*60*1000;
const REMATCH_WINDOW_MS=10*60*1000;
function syncConnected(room){
  if(!room.game)return;
  for(const p of room.game.players){
    const player=room.players.find(item=>item.uid===p.uid);
    if(player)p.connected=!!player.connected;
  }
}
function rematchDeadline(room){
  // La ventana de revancha no puede permanecer abierta 48 horas si nadie pide otra partida.
  // Primera solicitud fija el plazo de 10 minutos y no lo prorrogan solicitudes repetidas.
  const finished=Number(room.finishedAt||room.createdAt);
  const first=Number(room.rematch?.firstAt)||0;
  return Math.max(finished,first)+REMATCH_WINDOW_MS;
}
function changePlayerIdentity(match,oldUid,newUid){
  if(!match||oldUid===newUid)return;
  const g=match.game;
  for(const key of ['hands','protected','bets','privatePeeks']){
    const dict=g[key];
    if(dict&&Object.prototype.hasOwnProperty.call(dict,oldUid)){
      dict[newUid]=dict[oldUid];delete dict[oldUid];
    }
  }
  for(const [target,beneficiary] of Object.entries(g.bets||{}))
    if(beneficiary===oldUid)g.bets[target]=newUid;
  for(const list of [g.playedCards,g.history]){
    for(const entry of list||[]){
      if(entry.uid===oldUid)entry.uid=newUid;
      if(entry.actorUid===oldUid)entry.actorUid=newUid;
    }
  }
  for(const peekList of Object.values(g.privatePeeks||{}))
    for(const peek of peekList||[])if(peek.targetUid===oldUid)peek.targetUid=newUid;
  for(const prop of ['turnUid','finalBonusUid','forcedWinnerUid'])
    if(g[prop]===oldUid)g[prop]=newUid;
  if(g.pending){
    if(g.pending.attackerUid===oldUid)g.pending.attackerUid=newUid;
    if(g.pending.defenderUid===oldUid)g.pending.defenderUid=newUid;
  }
  const participant=match.players.find(p=>p.uid===oldUid);
  if(participant)participant.uid=newUid;
}
function view(room,uid){
  if(!room)error('Sala no encontrada',404);
  if(!room.players.some(p=>p.uid===uid&&!p.reentryBlocked))error('No perteneces a esta partida',403);
  const basic={code:room.code,status:room.status,mode:room.mode,hostUid:room.hostUid,
    maxPlayers:room.maxPlayers,createdAt:room.createdAt,startAt:room.startAt,
    number:room.number||1,turnMs:room.turnMs,targetPoints:room.targetPoints,
    reentryOpen:room.reentryOpen!==false,paused:!!room.paused,
    players:room.players.map(p=>({uid:p.uid,name:p.name,connected:p.connected}))};
  if(room.rematch){
    basic.rematch={firstAt:room.rematch.firstAt,deadline:rematchDeadline(room),
      count:Object.keys(room.rematch.requests||{}).length,
      requested:!!room.rematch.requests?.[uid]};
  }
  if(room.hostUid===uid)
    basic.reentryRequests=Object.values(room.reentryRequests||{})
      .filter(req=>req.status==='pending'&&req.expiresAt>Date.now())
      .map(req=>({uid:req.uid,name:req.name,originalUid:req.originalUid,expiresAt:req.expiresAt}));
  return room.game?{...basic,game:projectForPlayer(room.game,uid)}:basic;
}
function canStart(room,now){
  if(room.status!=='waiting'||room.players.length<2||
     !room.players.every(p=>p.connected))return false;
  if(room.mode==='duelo')return room.players.length===2;
  if(room.mode==='rapida')return room.startAt!==null&&now>=room.startAt+60000;
  return false;
}
async function parseBody(request){
  const maxBytes=10000;
  const length=Number(request.headers.get('content-length')||0);
  if(!Number.isFinite(length)||length<0||length>maxBytes)
    error('Solicitud demasiado grande',413);
  let value;
  try{
    if(!request.body)error('Datos de solicitud inválidos');
    // La cabecera Content-Length puede faltar o ser falsa: limitar los bytes
    // efectivamente leídos del flujo antes de interpretar el JSON.
    const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
    let bytes=0,raw='';
    while(true){
      const chunk=await reader.read();
      if(chunk.done)break;
      bytes+=chunk.value.byteLength;
      if(bytes>maxBytes){await reader.cancel();error('Solicitud demasiado grande',413)}
      raw+=decoder.decode(chunk.value,{stream:true});
    }
    raw+=decoder.decode();
    value=JSON.parse(raw);
  }catch(e){if(e.status===413)throw e;error('Datos de solicitud inválidos')}
  if(!value||typeof value!=='object'||Array.isArray(value))error('Datos de solicitud inválidos');
  return value;
}
export class NexusRoom {
  constructor(ctx,env){
    this.ctx=ctx;this.env=env;
    this.serial=Promise.resolve();
  }
  // Serialize mutations and alarm events for the same room. Firebase token
  // verification happens at the Worker edge, before entering this queue.
  runExclusive(operation){
    const next=this.serial.then(operation,operation);
    this.serial=next.then(()=>undefined,()=>undefined);
    return next;
  }
  async deleteExpiredRoom(){
    if(typeof this.ctx.storage.deleteAll==='function')await this.ctx.storage.deleteAll();
    else if(typeof this.ctx.storage.delete==='function')await this.ctx.storage.delete('room');
    else await this.ctx.storage.put('room',null);
  }
  async schedule(room,now=Date.now()){
    if(room.status==='closed'){
      // Los estados finalizados no permanecen retenidos después de caducar.
      await this.deleteExpiredRoom();return;
    }
    if(room.status==='waiting'){
      const limit=room.createdAt+(publicMode(room.mode)?PUBLIC_WAIT_LIMIT_MS:ROOM_WAIT_LIMIT_MS);
      const nextMarks=[limit];
      if(room.mode==='rapida'&&room.startAt!==null)nextMarks.push(room.startAt+60000);
      for(const player of room.players){
        if(player.connected&&Number.isFinite(player.lastSeenAt))
          nextMarks.push(player.lastSeenAt+HEARTBEAT_GRACE_MS);
      }
      const next=Math.max(now+100,Math.min(...nextMarks));
      await this.ctx.storage.setAlarm(next);return;
    }
    if(room.status==='finished'){
      await this.ctx.storage.setAlarm(Math.max(now+100,rematchDeadline(room)));
      return;
    }
    if(room.status==='playing'){
      const deadlines=[room.createdAt+ROOM_WAIT_LIMIT_MS];
      // Vigilar presencia incluso en partidas sin límite de tiempo.
      for(const player of room.players){
        if(player.connected&&Number.isFinite(player.lastSeenAt))
          deadlines.push(player.lastSeenAt+HEARTBEAT_GRACE_MS);
      }
      if(!room.paused&&room.game?.status==='playing'){
        const g=room.game.game;
        if(g.pending)deadlines.push(g.pending.expiresAt);
        else if(room.turnMs>0)deadlines.push(g.turnStartedAt+room.turnMs);
        else{
          const active=room.players.find(p=>p.uid===g.turnUid);
          if(active&&!active.connected&&Number.isFinite(active.disconnectedAt))
            deadlines.push(active.disconnectedAt+DISCONNECTED_TURN_GRACE_MS);
        }
      }
      for(const request of Object.values(room.reentryRequests||{}))
        if(request.status==='pending')deadlines.push(request.expiresAt);
      if(deadlines.length)await this.ctx.storage.setAlarm(Math.max(now+100,Math.min(...deadlines)));
    }
  }
  fetch(request){return this.runExclusive(()=>this.handleRequest(request))}
  async handleRequest(request){
    const uid=request.headers.get('x-nexus-verified-uid');
    if(!uid)return respond({error:'Autenticación requerida'},401);
    const url=new URL(request.url),parts=url.pathname.split('/').filter(Boolean);
    const code=parts[1],action=parts[2]||'',origin=this.env.ALLOWED_ORIGIN||'https://jmrb92.github.io';
    try{
      if(parts[0]!=='rooms'||!/^[A-HJ-NP-Z2-9]{6}$/.test(code))error('Código inválido');
      let room=await this.ctx.storage.get('room'),now=Date.now(),data={};
      if(request.method!=='GET')data=await parseBody(request);
      if(request.method==='POST'&&action==='create'){
        if(room){
          const expired=now-room.createdAt>=
            (publicMode(room.mode)?PUBLIC_WAIT_LIMIT_MS:ROOM_WAIT_LIMIT_MS);
          if(room.status==='closed'&&expired)room=null;
          else error('La sala ya existe',409);
        }
        const mode=data.mode||'privada',name=data.name;
        if(!allowedMode(mode)||!acceptableName(name))error('Datos de sala inválidos');
        if(Object.keys(data).some(k=>!['mode','name','targetPoints','turnMs'].includes(k)))
          error('La sala incluye opciones no permitidas');
        const targetPoints=Number(data.targetPoints??5);
        const turnMs=publicMode(mode)?60000:Number(data.turnMs??0);
        if(!Number.isInteger(targetPoints)||targetPoints<1||targetPoints>20||
           ![0,60000,120000].includes(turnMs))error('Configuración de partida inválida');
        room={code,mode,hostUid:uid,createdAt:now,startAt:null,status:'waiting',
          maxPlayers:mode==='duelo'?2:8,targetPoints,turnMs,
          players:[{uid,name:name.trim(),connected:true,lastSeenAt:now}],
          reentryOpen:true,reentryRequests:{},rematch:null,number:1,paused:false,
          game:null};
        await this.ctx.storage.put('room',room);
        await this.schedule(room,now);
        return respond(view(room,uid),201,origin);
      }
      if(request.method==='GET'&&action==='availability'){
        const open=room&&room.code===code&&publicMode(room.mode)&&
          room.status==='waiting'&&now-room.createdAt<PUBLIC_WAIT_LIMIT_MS&&
          room.players.some(p=>p.connected)&&room.players.length<room.maxPlayers&&
          (room.mode!=='rapida'||room.startAt===null||now<room.startAt+60000);
        return respond(open
          ?{available:true,code,mode:room.mode,count:room.players.length,maxPlayers:room.maxPlayers}
          :{available:false},200,origin);
      }
      if(!room||room.code!==code)error('Sala no encontrada',404);
      if(request.method==='POST'&&action==='reentry-request'){
        if(room.status!=='playing'||room.reentryOpen===false||
          room.players.some(p=>p.uid===uid))error('No puedes solicitar este reingreso',403);
        if(!acceptableName(data.name))error('Nombre no válido');
        const original=room.players.find(p=>namesEqual(p.name,data.name.trim())&&!p.connected&&
          p.uid!==room.hostUid&&!p.reentryBlocked);
        if(!original)error('No hay un jugador desconectado con ese nombre',409);
        room.reentryRequests=room.reentryRequests||{};
        const previous=room.reentryRequests[uid];
        if(previous?.status==='pending'&&previous.expiresAt>now)
          return respond({status:'pending',expiresAt:previous.expiresAt},200,origin);
        room.reentryRequests[uid]={uid,name:original.name,originalUid:original.uid,
          status:'pending',createdAt:now,expiresAt:now+REENTRY_TTL_MS};
        await this.ctx.storage.put('room',room);
        return respond({status:'pending',expiresAt:now+REENTRY_TTL_MS},200,origin);
      }
      if(request.method==='GET'&&action==='reentry-status'){
        const pending=room.reentryRequests?.[uid];
        if(!pending)error('No existe una solicitud de reingreso',404);
        return respond({status:pending.status,expiresAt:pending.expiresAt},200,origin);
      }
      if(request.method==='POST'&&action==='join'){
        if(room.status!=='waiting'){
          const existing=room.players.find(p=>p.uid===uid);
          if(!existing||existing.reentryBlocked||room.status==='closed')
            error('La partida ya ha comenzado',409);
          existing.connected=true;existing.lastSeenAt=now;
          delete existing.disconnectedAt;
          syncConnected(room);
          await this.ctx.storage.put('room',room);
          await this.schedule(room,now);
          return respond(view(room,uid),200,origin);
        }
        if(now-room.createdAt>=PUBLIC_WAIT_LIMIT_MS&&publicMode(room.mode))
          error('La búsqueda pública ha caducado',410);
        if(!room.players.some(p=>p.uid===uid)){
          if(!acceptableName(data.name)||room.players.length>=room.maxPlayers)
            error('La sala está llena o el nombre es inválido',409);
          if(room.players.some(p=>namesEqual(p.name,data.name.trim())))
            error('Ese nombre ya está ocupado',409);
          room.players.push({uid,name:data.name.trim(),connected:true,lastSeenAt:now});
        }else{
          const player=room.players.find(p=>p.uid===uid);player.connected=true;player.lastSeenAt=now;
        }
        if(room.mode==='rapida'&&room.players.filter(p=>p.connected).length>=2&&room.startAt===null){
          room.startAt=now;
        }
        if(canStart(room,now)){room.game=createMatch(room.players,{
          targetPoints:room.targetPoints,turnMs:room.turnMs},undefined,now);room.status='playing';}
        await this.ctx.storage.put('room',room);
        await this.schedule(room,now);
        return respond(view(room,uid),200,origin);
      }
      if(request.method==='GET'&&!action)return respond(view(room,uid),200,origin);
      if(!room.players.some(p=>p.uid===uid&&!p.reentryBlocked))
        error('No perteneces a la sala',403);
      if(request.method==='POST'&&action==='start'){
        if(room.mode!=='privada'||room.hostUid!==uid)error('Solo el anfitrión privado puede iniciar',403);
        if(room.status!=='waiting'||room.players.length<2||!room.players.every(p=>p.connected))
          error('No hay suficientes jugadores conectados',409);
        room.game=createMatch(room.players,{targetPoints:room.targetPoints,turnMs:room.turnMs},undefined,now);
        room.status='playing';
      }else if(request.method==='POST'&&action==='play'){
        if(room.status!=='playing'||room.paused)error('La partida no está disponible',409);
        // Una solicitud autenticada acredita presencia actual aunque el navegador
        // tuviese el latido suspendido. No confiar en campos de jugador enviados.
        const acting=room.players.find(p=>p.uid===uid);
        acting.connected=true;acting.lastSeenAt=now;delete acting.disconnectedAt;
        syncConnected(room);
        try{room.game=applyGameAction(room.game,uid,data,undefined,now);}
        catch(e){error(e.message||'La jugada es inválida',409)}
        room.status=room.game.status;
        if(room.status==='finished'){
          room.finishedAt=now;
          room.lastResult={
            number:room.number||1,finishedAt:now,
            scores:room.game.players.map(p=>({uid:p.uid,name:p.name,score:p.score}))
          };
        }
      }else if(request.method==='POST'&&action==='reentry-config'){
        if(room.hostUid!==uid||room.status!=='playing')error('Solo el anfitrión puede cambiar reingresos',403);
        if(typeof data.open!=='boolean'||Object.keys(data).length!==1)error('Configuración no válida');
        room.reentryOpen=data.open;
      }else if(request.method==='POST'&&action==='reentry-resolve'){
        if(room.hostUid!==uid||room.status!=='playing')error('Solo el anfitrión puede aprobar reingresos',403);
        const request=room.reentryRequests?.[data.requesterUid];
        if(!request||request.status!=='pending'||request.expiresAt<=now)error('No hay una solicitud válida',409);
        if(typeof data.accept!=='boolean'||Object.keys(data).some(k=>!['requesterUid','accept'].includes(k)))
          error('Respuesta de reingreso no válida');
        if(data.accept){
          if(room.reentryOpen===false)error('Los reingresos están cerrados',409);
          const original=room.players.find(p=>p.uid===request.originalUid);
          if(!original||original.connected||original.reentryBlocked||original.uid===room.hostUid||
             room.players.some(p=>p.uid===request.uid)||
             !namesEqual(original.name,request.name))
            error('El participante original ya no puede recuperarse',409);
          changePlayerIdentity(room.game,original.uid,request.uid);
          original.uid=request.uid;original.connected=true;original.lastSeenAt=now;
          for(const [requestUid,other] of Object.entries(room.reentryRequests||{}))
            if(requestUid!==request.uid&&other.originalUid===request.originalUid&&other.status==='pending')
              other.status='rejected';
          request.status='accepted';
        }else request.status='rejected';
        request.resolvedAt=now;
      }else if(request.method==='POST'&&action==='rematch-request'){
        if(room.status!=='finished'||now>=rematchDeadline(room))
          error('La revancha ya no está disponible',409);
        room.rematch=room.rematch||{firstAt:now,requests:{}};
        if(!room.rematch.requests[uid])room.rematch.requests[uid]=now;
      }else if(request.method==='POST'&&action==='rematch-start'){
        if(room.hostUid!==uid)error('Solo el anfitrión puede iniciar la revancha',403);
        if(room.status!=='finished'||!room.rematch?.requests?.[uid]||
           now>=rematchDeadline(room))error('La revancha no puede comenzar',409);
        const accepted=room.players.filter(p=>p.connected&&room.rematch.requests[p.uid]);
        if(accepted.length<2||accepted.length>8)error('Se necesitan entre 2 y 8 jugadores que acepten',409);
        room.results=Array.isArray(room.results)?room.results:[];
        if(room.lastResult)room.results.push(room.lastResult);
        room.players=accepted;
        room.number=(room.number||1)+1;
        room.reentryOpen=true;room.reentryRequests={};room.rematch=null;room.finishedAt=null;room.paused=false;
        room.game=createMatch(room.players,{targetPoints:room.targetPoints,turnMs:room.turnMs},undefined,now);
        room.status='playing';
      }else if(request.method==='POST'&&action==='pause'){
        if(room.hostUid!==uid||room.mode!=='privada'||room.status!=='playing')
          error('Solo el anfitrión privado puede pausar',403);
        if(typeof data.paused!=='boolean'||Object.keys(data).length!==1)error('Estado de pausa inválido');
        if(data.paused&&!room.paused){room.paused=true;room.pausedAt=now;room.game.game.paused=true;}
        else if(!data.paused&&room.paused){
          const elapsed=now-room.pausedAt;
          room.paused=false;room.pausedAt=null;room.game.game.paused=false;
          room.game.game.turnStartedAt+=elapsed;
          if(room.game.game.pending)room.game.game.pending.expiresAt+=elapsed;
        }
      }else if(request.method==='POST'&&action==='leave'){
        const player=room.players.find(p=>p.uid===uid);
        player.connected=false;player.lastSeenAt=now;player.disconnectedAt=now;
        if(room.status==='waiting'&&uid!==room.hostUid)
          room.players=room.players.filter(p=>p.uid!==uid);
        if(room.hostUid===uid){
          const replacement=room.players.find(p=>p.uid!==uid&&p.connected);
          if(replacement)room.hostUid=replacement.uid;
          else if(room.status==='waiting')room.status='closed';
        }
        syncConnected(room);
      }else if(request.method==='POST'&&action==='heartbeat'){
        const player=room.players.find(p=>p.uid===uid);
        player.connected=true;player.lastSeenAt=now;
        delete player.disconnectedAt;
        syncConnected(room);
      }else error('Ruta no disponible',404);
      if(room.status==='playing'&&room.game)syncConnected(room);
      await this.ctx.storage.put('room',room);
      await this.schedule(room,now);
      return respond(view(room,uid),200,origin);
    }catch(e){return respond({error:e.message||'Operación no disponible'},e.status||500,origin)}
  }
  alarm(){return this.runExclusive(()=>this.handleAlarm())}
  async handleAlarm(){
    const room=await this.ctx.storage.get('room');
    if(!room)return;
    const now=Date.now();
    if(room.status==='closed'){
      await this.deleteExpiredRoom();return;
    }
    if(room.status==='waiting'){
      const waitLimit=publicMode(room.mode)?PUBLIC_WAIT_LIMIT_MS:ROOM_WAIT_LIMIT_MS;
      if(now-room.createdAt>=waitLimit){
        room.status='closed';await this.ctx.storage.put('room',room);
        await this.deleteExpiredRoom();return;
      }
      // Detectar cierres de pestañas o conexiones perdidas sin confiar en
      // el estado de presencia escrito por un navegador.
      for(const p of room.players)
        if(p.connected&&Number(p.lastSeenAt)>0&&now-Number(p.lastSeenAt)>=HEARTBEAT_GRACE_MS)
          p.connected=false;
      // Liberar plazas de participantes que no volvieron, salvo el anfitrión.
      room.players=room.players.filter(p=>p.uid===room.hostUid||p.connected);
      const host=room.players.find(p=>p.uid===room.hostUid);
      if(host&&!host.connected){
        const replacement=room.players.find(p=>p.uid!==room.hostUid&&p.connected);
        if(replacement){
          room.hostUid=replacement.uid;
          // El anfitrión antiguo ya no debe bloquear el inicio automático.
          room.players=room.players.filter(p=>p.uid===room.hostUid||p.connected);
        }
      }
      if(canStart(room,now)){
        room.game=createMatch(room.players,{targetPoints:room.targetPoints,turnMs:room.turnMs},undefined,now);
        room.status='playing';
      }
      await this.ctx.storage.put('room',room);
      await this.schedule(room,now);
      return;
    }
    if(room.status==='finished'){
      if(now>=rematchDeadline(room)){
        await this.deleteExpiredRoom();
      }else await this.schedule(room,now);
      return;
    }
    if(room.status==='playing'){
      if(now>=room.createdAt+ROOM_WAIT_LIMIT_MS){
        await this.deleteExpiredRoom();return;
      }
      // Las pestañas que dejan de enviar latidos pierden presencia, sin perder
      // puntos ni cartas. Reingreso autorizado recupera esas cartas.
      for(const player of room.players){
        if(player.connected&&Number(player.lastSeenAt)>0&&
           now-Number(player.lastSeenAt)>=HEARTBEAT_GRACE_MS){
          player.connected=false;
          player.disconnectedAt=Number(player.lastSeenAt)+HEARTBEAT_GRACE_MS;
        }
      }
      const host=room.players.find(p=>p.uid===room.hostUid);
      if(host&&!host.connected){
        const replacement=room.players.find(p=>p.connected);
        if(replacement)room.hostUid=replacement.uid;
      }
      syncConnected(room);
      for(const request of Object.values(room.reentryRequests||{}))
        if(request.status==='pending'&&request.expiresAt<=now)request.status='expired';
      if(!room.paused&&room.game?.status==='playing'){
        const game=room.game;
        const due=game.game.pending?.expiresAt||
          (room.turnMs>0?game.game.turnStartedAt+room.turnMs:Infinity);
        const current=room.players.find(p=>p.uid===game.game.turnUid);
        const abandoned=room.turnMs===0&&!game.game.pending&&
          current&&!current.connected&&Number.isFinite(current.disconnectedAt)&&
          now>=current.disconnectedAt+DISCONNECTED_TURN_GRACE_MS;
        if(abandoned||now>=due){
          room.game=abandoned
            ?applyAbandonedTurn(game,current.uid,undefined,now)
            :applyTimeout(game,undefined,now);
          room.status=room.game.status;
          if(room.status==='finished'){
            room.finishedAt=now;
            room.lastResult={
              number:room.number||1,finishedAt:now,
              scores:room.game.players.map(p=>({uid:p.uid,name:p.name,score:p.score}))
            };
          }
        }
      }
      await this.ctx.storage.put('room',room);
      await this.schedule(room,now);
    }
  }
}
export default {
  async fetch(request,env){
    const origin=env.ALLOWED_ORIGIN||'https://jmrb92.github.io';
    const sentOrigin=request.headers.get('origin');
    if(sentOrigin&&sentOrigin!==origin)return respond({error:'Origen no autorizado'},403,origin);
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{
      'Access-Control-Allow-Origin':origin,
      'Access-Control-Allow-Headers':'authorization,content-type',
      'Access-Control-Allow-Methods':'GET,POST,OPTIONS',
      'Access-Control-Max-Age':'3600'
    }});
    const pathname=new URL(request.url).pathname;
    const parts=pathname.split('/').filter(Boolean);
    if(parts[0]!=='rooms'||!/^[A-HJ-NP-Z2-9]{6}$/.test(parts[1]||''))
      return respond({error:'Ruta no válida'},404,origin);
    const header=request.headers.get('authorization')||'';
    const token=header.startsWith('Bearer ')?header.slice(7):'';
    if(!token)return respond({error:'Autenticación requerida'},401,origin);
    try{
      const uid=await verifyFirebaseToken(token,env.FIREBASE_PROJECT_ID);
      const headers=new Headers(request.headers);
      headers.set('x-nexus-verified-uid',uid);
      const authorizedRequest=new Request(request,{headers});
      const roomId=env.ROOMS.idFromName(parts[1]);
      return env.ROOMS.get(roomId).fetch(authorizedRequest);
    }catch(e){return respond({error:e.message||'Autenticación no disponible'},e.status||503,origin)}
  }
};
