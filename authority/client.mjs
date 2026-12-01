/* Transporte para NEXUS con autoridad remota.
 * No usa RTDB como autoridad y NO ofrece una vía alternativa insegura.
 * Integración en interfaz pendiente de desplegar el Worker de pruebas. */
const codePattern=/^[A-HJ-NP-Z2-9]{6}$/;
const acceptedModes=new Set(['privada','rapida','duelo']);
function assert(condition,message){if(!condition)throw new Error(message)}
function validateName(name){
 const value=String(name||'').trim();
 assert(value.length>0&&value.length<=20&&!/[<>]/.test(value),'El nombre debe contener entre 1 y 20 caracteres válidos');
 return value;
}
export class NexusAuthorityClient {
  constructor({endpoint,getIdToken,fetcher=fetch}){
    assert(typeof getIdToken==='function','Se requiere autenticación Firebase');
    assert(typeof fetcher==='function','No existe un transporte seguro');
    const base=new URL(String(endpoint||''));
    assert(base.protocol==='https:','El servidor de juego debe utilizar HTTPS');
    assert(base.username===''&&base.password===''&&base.search===''&&base.hash==='',
      'La dirección del servidor no debe incluir credenciales');
    this.endpoint=base.href.replace(/\/$/,'');
    this.getIdToken=getIdToken;
    // Native browser fetch rejects being invoked with this=NexusAuthorityClient.
    // Use a lexical call so it keeps the proper global receiver.
    this.fetcher=(...args)=>fetcher(...args);
  }
  async request(code,method,action='',body){
    assert(codePattern.test(code),'Código de sala no válido');
    assert(['GET','POST'].includes(method),'Método de juego no permitido');
    assert(!action||/^(create|join|start|play|leave|heartbeat|availability|pause|rematch-request|rematch-start|reentry-request|reentry-status|reentry-resolve|reentry-config)$/.test(action),'Acción no permitida');
    const jwt=await this.getIdToken();
    assert(typeof jwt==='string'&&jwt.split('.').length===3,'Sesión de usuario no válida');
    const url=this.endpoint+'/rooms/'+code+(action?'/'+action:'');
    const response=await this.fetcher(url,{
      method,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})
    });
    let payload;
    try{payload=await response.json()}catch{throw new Error('El servidor no ha devuelto una respuesta válida')}
    if(!response.ok){
      const error=new Error(typeof payload?.error==='string'
        ?payload.error:'No se pudo completar la acción de la partida');
      error.status=response.status;throw error;
    }
    assert(payload&&typeof payload==='object'&&!Array.isArray(payload),'Estado de partida inválido');
    return payload;
  }
  create(code,mode,name,options={}){
    assert(acceptedModes.has(mode),'Tipo de partida desconocido');
    const targetPoints=Number(options.targetPoints??5);
    const turnMs=Number(options.turnMs??0);
    assert(Number.isInteger(targetPoints)&&targetPoints>=1&&targetPoints<=20,'Objetivo no válido');
    assert([0,60000,120000].includes(turnMs),'Temporizador no válido');
    return this.request(code,'POST','create',{
      mode,name:validateName(name),targetPoints,turnMs
    });
  }
  join(code,name){return this.request(code,'POST','join',{name:validateName(name)})}
  state(code){return this.request(code,'GET')}
  availability(code){return this.request(code,'GET','availability')}
  requestReentry(code,name){return this.request(code,'POST','reentry-request',{name:validateName(name)})}
  reentryStatus(code){return this.request(code,'GET','reentry-status')}
  resolveReentry(code,requesterUid,accept){
    assert(typeof requesterUid==='string'&&requesterUid.length>0&&typeof accept==='boolean','Datos de reingreso no válidos');
    return this.request(code,'POST','reentry-resolve',{requesterUid,accept});
  }
  setReentryOpen(code,open){
    assert(typeof open==='boolean','Acceso inválido');
    return this.request(code,'POST','reentry-config',{open});
  }
  requestRematch(code){return this.request(code,'POST','rematch-request',{})}
  startRematch(code){return this.request(code,'POST','rematch-start',{})}
  pause(code,paused){
    assert(typeof paused==='boolean','Estado de pausa inválido');
    return this.request(code,'POST','pause',{paused});
  }
  async findPublic(mode,name,candidates,createCandidates,{shouldContinue=()=>true,onStatus=()=>{}}={}){
    assert(mode==='duelo'||mode==='rapida','Modo público inválido');
    assert(Array.isArray(candidates)&&candidates.every(code=>codePattern.test(code)),
      'Códigos de búsqueda inválidos');
    assert(Array.isArray(createCandidates)&&createCandidates.every(code=>codePattern.test(code)),
      'Códigos de creación inválidos');
    const safeName=validateName(name);
    onStatus('Buscando jugadores...');
    const visited=new Set();
    for(let i=0;i<candidates.length;i+=8){
      if(!shouldContinue())return null;
      const batch=[...new Set(candidates.slice(i,i+8))].filter(code=>!visited.has(code));
      batch.forEach(code=>visited.add(code));
      const availability=await Promise.all(batch.map(code=>this.availability(code).catch(()=>null)));
      for(let j=0;j<batch.length;j++){
        if(!shouldContinue())return null;
        if(availability[j]?.available&&availability[j].mode===mode){
          try{return await this.join(batch[j],safeName)}
          catch(error){if(error.status===401||error.status===403)throw error}
        }
      }
    }
    onStatus('Preparando una sala...');
    for(const code of [...new Set(createCandidates)]){
      if(!shouldContinue())return null;
      try{return await this.create(code,mode,safeName,{targetPoints:5,turnMs:60000})}
      catch(error){
        if(error.status!==409)throw error;
        const available=await this.availability(code).catch(()=>null);
        if(available?.available&&available.mode===mode){
          try{return await this.join(code,safeName)}
          catch(joinError){if(joinError.status===401||joinError.status===403)throw joinError}
        }
      }
    }
    throw new Error('No hay salas públicas disponibles en este momento');
  }
  start(code){return this.request(code,'POST','start',{})}
  heartbeat(code){return this.request(code,'POST','heartbeat',{})}
  leave(code){return this.request(code,'POST','leave',{})}
  play(code,expectedVersion,cardId,choices={}){
    assert(Number.isInteger(expectedVersion)&&expectedVersion>=0,'Versión no válida');
    assert(/^(?:0[12]|1[1-8]|2[1-3]|3[1-3]|4[1-3]|5[12]|6[12]|7[12]|81|91)$/.test(cardId),
      'La carta no existe');
    const fields=['targetUid','secondTargetUid','guess','rule'];
    assert(Object.keys(choices).every(key=>fields.includes(key)),
      'La jugada contiene información no permitida');
    return this.request(code,'POST','play',{
      type:'play',expectedVersion,cardId,...choices
    });
  }
  redirect(code,expectedVersion,targetUid){
    assert(Number.isInteger(expectedVersion)&&expectedVersion>=0,'Versión no válida');
    return this.request(code,'POST','play',{type:'redirect',expectedVersion,targetUid});
  }
}
