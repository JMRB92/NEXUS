/* NEXUS v1.21 — cartas obligatorias, salas públicas recuperables y reloj persistente.
   Firebase Spark + GitHub Pages. La lógica del navegador NO es antifraude total. */
(() => {
  "use strict";
  // Activar el modo seguro únicamente cuando hay un endpoint explícito.
  // Nunca se vuelve al motor legado ante errores de red o autenticación.
  if(typeof window.NEXUS_AUTHORITY_ENDPOINT==='string'&&
     window.NEXUS_AUTHORITY_ENDPOINT.trim()){
    import('./authority-ui.mjs')
      .then(module=>module.bootAuthorityUI())
      .catch(error=>{
        console.error('NEXUS: servidor autoritativo no disponible',error);
        const status=document.getElementById('estado-conexion');
        if(status)status.textContent='No se ha podido conectar con la partida segura';
        const notice=document.getElementById('mensaje-global');
        if(notice)notice.textContent='El juego seguro no está disponible en este momento. Inténtalo más tarde.';
        for(const id of ['btn-partida-rapida','btn-duelo-aleatorio','btn-crear-partida','btn-unirse-partida']){
          const control=document.getElementById(id);
          if(control)control.disabled=true;
        }
      });
    return;
  }
  // PRODUCTION RELEASE: the authoritative HTTPS server is mandatory.
  // Never run the insecure Firebase legacy game even when service is missing.
  document.addEventListener('DOMContentLoaded',()=>{
    const notice=document.getElementById('mensaje-global');
    const status=document.getElementById('estado-conexion');
    if(status)status.textContent='Servidor seguro pendiente de configurar';
    if(notice)notice.textContent='Las partidas no están disponibles hasta completar la activación del servidor seguro.';
    for(const id of ['btn-partida-rapida','btn-duelo-aleatorio','btn-crear-partida','btn-unirse-partida']){
      const button=document.getElementById(id);
      if(button)button.disabled=true;
    }
  });
  return;
  const $ = id => document.getElementById(id);
  const config = window.FIREBASE_CONFIG;
  const screens = ["pantalla-inicio","pantalla-emparejamiento","pantalla-crear","pantalla-unirse","pantalla-lobby","pantalla-juego"];
  let auth, db, user = null, currentCode = null, roomRef = null, roomCallback = null, statsRef = null, statsCallback = null;
  let room = null, selectedCard = null, busy = false, playCardBusy = false, endTurnBusy = false;
  let catalogDetailReturn = false;
  // Invalida operaciones asíncronas de navegación iniciadas antes de cambiar de sala.
  let roomNavigationEpoch=0;
  let autoResumeEpoch=0;
  let pendingChoiceCancel=null;
  // Las solicitudes de reingreso deben perder sus observadores al cambiar de
  // pantalla/sala. Una aprobación tardía jamás debe secuestrar otra partida.
  let pendingReentry=null;
  function cancelPendingReentry(withdraw=false){
    const pending=pendingReentry;pendingReentry=null;
    if(!pending)return;
    try{pending.ref.off('value',pending.callback);}catch(e){console.warn('No se pudo cancelar la espera de reingreso',e);}
    if(withdraw){
      // Al salir, retirar la solicitud antigua sin borrar otra nueva del mismo
      // UID creada desde una segunda pestaña o tras volver a entrar.
      pending.ref.transaction(value=>
        value?.requestId===pending.requestId && value?.estado==='pendiente'?null:undefined,
        undefined,false).catch(e=>console.warn('No se pudo retirar la solicitud cancelada',e));
    }
  }
  // La barra de acciones debe dejar espacio también con zoom del navegador,
  // fuentes grandes y pantallas pequeñas (no usar 156 px fijos como su altura).
  function setupActionBarLayout(){
    const bar=$('barra-acciones');if(!bar)return;
    const update=()=>{
      const height=Math.ceil(bar.getBoundingClientRect().height);
      if(height>20)document.documentElement.style.setProperty('--nexus-action-height',`${height}px`);
    };
    if('ResizeObserver' in window){const observer=new ResizeObserver(update);observer.observe(bar);}
    else window.addEventListener('resize',update,{passive:true});
    update();
  }
  function closeCardModal() {
    if(pendingChoiceCancel){pendingChoiceCancel();return;}
    $("modal-carta")?.classList.add("hidden");
    if(catalogDetailReturn){$("modal-reglas")?.classList.remove("hidden");catalogDetailReturn=false;}
  }
  const Core = window.NexusCore;
  const ROOM_TTL_MS=Core.ROOM_TTL_MS, REMATCH_MS=Core.REMATCH_MS;
  const ROOM_LIMIT=3, CREATE_COOLDOWN_MS=20000;
  let serverOffset=0, closingRoom=false, autoDrawInFlight=false;
  let completedTurnKey='', completedTurnFirstSeen=0, completedTurnLastAttempt=0;
  let matchMode=null,matchmakingEpoch=0,publicStartInFlight=false;
  const publicStartAttempts=new Map(),publicHostAttempts=new Map();
  const publicOfflineEvictions=new Set(),publicOfflineLastAttempt=new Map();
  let publicCountdownInFlight='',publicClosureInFlight='',publicClosureLastAttempt=0,publicCountdownLastAttempt=0;
  const isPublicMode=mode=>Core.PUBLIC_MODES.includes(mode);
  const indexedFinals = new Set();
  const serverNow=()=>Date.now()+serverOffset;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  // v1.03: los índices auxiliares NO pueden bloquear la creación de la sala.
  // Los permisos de lectura/escritura de /salas/$code siguen siendo obligatorios.
  let legacyRulesMode=false;
  const permissionDenied=e=>String(e?.code||'').toLowerCase().includes('permission_denied');
  function creationError(message='') {
    const el=$('crear-error');
    if(!el)return;
    el.textContent=message;el.classList.toggle('hidden',!message);
  }
  const CONFIRMED_CREATE_KEY='nexus.ultimaCreacionConfirmadaV103';
  function checkLocalCooldown(){
    let last=0;
    try{last=Number(localStorage.getItem(CONFIRMED_CREATE_KEY)||0);}catch(_){}
    if(serverNow()-last<CREATE_COOLDOWN_MS)throw new Error('Espera 20 segundos desde la última sala creada.');
  }
  function markSuccessfulCreation(){
    try{localStorage.setItem(CONFIRMED_CREATE_KEY,String(serverNow()));}catch(_){}
  }

  // Preferencia local + respeto a la accesibilidad configurada en el sistema.
  const MOTION_KEY='nexus.reducirAnimaciones';
  let motionPref=false;
  function initMotion(){
    try{motionPref=localStorage.getItem(MOTION_KEY)==='si';}catch(_){}
    applyMotion();
  }
  function applyMotion(){
    document.documentElement.dataset.motion=motionPref?'reduce':'normal';
    ['btn-animaciones-juego'].forEach(id=>{
      const button=$(id);if(!button)return;
      button.textContent=motionPref?'Animaciones desactivadas':'Animaciones activadas';
      button.title='Controla las transiciones de cartas, avisos e indicador de turno. No afecta a las habilidades ni a las reglas.';
      button.setAttribute('aria-pressed',String(!motionPref));
    });
  }
  function toggleMotion(){
    motionPref=!motionPref;
    try{localStorage.setItem(MOTION_KEY,motionPref?'si':'no');}catch(_){}
    applyMotion();
  }
  // El foco nunca debe quedar atrapado detrás de un diálogo modal.
  const modalIds=['modal-carta','modal-reglas','modal-como-jugar','modal-historial','pantalla-final','evento-visual','modal-mirada-privada'];
  const returnFocus=new WeakMap();
  let activeModal=null;
  function isOpenModal(el){return !!el&&!el.classList.contains('hidden')&&getComputedStyle(el).display!=='none';}
  function modalFocusable(modal){
    return [...modal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
      .filter(el=>el.getClientRects().length>0);
  }
  function topModal(){return [...modalIds].reverse().map($).find(isOpenModal)||null;}
  function setupModalKeyboard(){
    let last=document.activeElement;
    const observe=modal=>{
      if(!modal)return;
      new MutationObserver(()=>{
        if(isOpenModal(modal)){
          // En efectos como Nira se abren dos capas a la vez: el aviso público
          // no puede robar el foco al diálogo privado que está por encima.
          if(topModal()!==modal)return;
          if(activeModal!==modal){returnFocus.set(modal,document.activeElement);activeModal=modal;}
          const first=modalFocusable(modal)[0];if(first&&!modal.contains(document.activeElement))first.focus({preventScroll:true});
        }else if(activeModal===modal){
          activeModal=topModal();
          const target=activeModal?modalFocusable(activeModal)[0]:returnFocus.get(modal);
          if(target?.isConnected && !target.closest('.hidden'))target.focus({preventScroll:true});
        }
      }).observe(modal,{attributes:true,attributeFilter:['class']});
    };
    modalIds.forEach(id=>observe($(id)));
    // La consulta privada se crea dinámicamente, así que también se observa al aparecer.
    new MutationObserver(()=>{const privateModal=$('modal-mirada-privada');if(privateModal&&!privateModal.dataset.focusReady){privateModal.dataset.focusReady='true';observe(privateModal);}})
      .observe(document.body,{childList:true});
    document.addEventListener('keydown',event=>{
      if(event.key!=='Tab')return;
      const modal=topModal();if(!modal)return;
      const items=modalFocusable(modal);if(!items.length){event.preventDefault();return;}
      if(event.shiftKey && (document.activeElement===items[0]||!modal.contains(document.activeElement))){event.preventDefault();items[items.length-1].focus();}
      else if(!event.shiftKey && (document.activeElement===items[items.length-1]||!modal.contains(document.activeElement))){event.preventDefault();items[0].focus();}
    },true);
  }

  function showScreen(id) {
    const changed=!!$(id)?.classList.contains("hidden");
    screens.forEach(s => { const el=$(s); if(el) el.classList.toggle("hidden",s!==id); });
    if(changed)window.scrollTo({top:0,behavior:"smooth"});
  }
  let toastTimer=null;
  function say(text="") {
    const el=$("mensaje-global");if(el)el.textContent=text;
    const toast=$("mensaje-flotante");if(!toast)return;
    clearTimeout(toastTimer);
    // Un error debe verse junto a los botones del juego, no al pie de una página larga.
    if(!text){toast.textContent='';toast.classList.add('hidden');return;}
    toast.textContent=String(text).slice(0,320);
    toast.classList.remove('hidden');
    toastTimer=window.setTimeout(()=>toast.classList.add('hidden'),9000);
  }
  function setStatus(text, cls="") { const el=$("estado-conexion"); if(el){el.textContent=text;el.className="connection "+cls;} }
  function fail(op, err) {
    console.error(`[${op}]`, err?.code || "", err?.message || err, err);
    const code=String(err?.code||'').toLowerCase();
    if(code.includes('permission_denied'))say(`${op}: No se ha podido completar la acción. Inténtalo de nuevo.`);
    else if(code.includes('network')||code.includes('disconnected'))say(`${op}: No hay conexión. Comprueba Internet y vuelve a intentarlo.`);
    else if(code.startsWith('auth/'))say(`${op}: Error de autenticación. Reabre la aplicación.`);
    else say(`${op}: ${String(err?.message||err||'Operación no disponible').slice(0,240)}`);
  }
  // Contadores globales ocultos. El incremento es sencillo y se ejecuta en el servidor.
  // Spark no garantiza que un cliente malicioso no pueda falsificarlos.
  async function incrementStat(field) {
    if(!user || !db)throw new Error('Es necesaria una sesión válida para registrar estadísticas.');
    await db.ref(`estadisticasGlobales/${field}`).set(firebase.database.ServerValue.increment(1));
  }
  // v1.07: contador y marca en una actualización multipath atómica.
  // Si el servidor rechaza la operación, no se deja una marca falsa de éxito.
  // Si dos clientes intentan contabilizar el mismo evento, la regla de la
  // marca permite una sola escritura. La seguridad antifraude sigue siendo parcial.
  const finishingRegistrations=new Map();
  // El estado de una sala finalizada puede emitir decenas de eventos (presencia,
  // revancha, reconexión). Una vez confirmado el evento histórico no repetir
  // escrituras que Firebase rechazará por duplicadas.
  const countedFinals=new Set();
  // Reintento de estadísticas sin tormentas de escrituras cuando Firebase
  // rechaza repetidamente una marca. La primera recuperación sigue inmediata.
  const finalRetryState=new Map();
  function finalRetryAllowed(key){return serverNow()>=Number(finalRetryState.get(key)?.next||0);}
  function finalRetryFailed(key){
    const failures=(finalRetryState.get(key)?.failures||0)+1;
    const delay=failures<2?0:Math.min(60000,10000*2**Math.min(3,failures-2));
    finalRetryState.set(key,{failures,next:serverNow()+delay});
  }
  function finalRetryRecovered(key){finalRetryState.delete(key);}
  async function registerCreatedRoomOnce(code) {
    try {
      await db.ref().update({
        [`eventosCreados/${code}`]:user.uid,
        'estadisticasGlobales/salasCreadas':firebase.database.ServerValue.increment(1)
      });
    } catch(e) {
      if(!permissionDenied(e))throw e;
      // Mantener compatibilidad con reglas anteriores: los contadores seguían
      // siendo simples. No se repite en otro navegador una creación ya creada.
      // Si la transacción llegó al servidor pero perdió la respuesta, la
      // marca puede existir: en ese caso NO ejecutar el incremento heredado.
      try {
        const existing=(await db.ref(`eventosCreados/${code}`).once('value')).val();
        if(existing===user.uid)return;
      } catch(readError) {
        if(!permissionDenied(readError))throw readError;
      }
      console.warn('Contabilización atómica de creación no disponible; usando contador heredado.',e);
      await incrementStat('salasCreadas');
    }
  }
  async function registerFinishedRoomOnce(code, data) {
    if(!user||!data?.jugadores?.[user.uid]||data.juego?.estado!=='finalizada')return;
    const number=Number(data.numeroPartida||1),key=`${code}_${number}`;
    if(finishingRegistrations.has(key))return finishingRegistrations.get(key);
    const task=(async()=>{
      if(!countedFinals.has(key)&&finalRetryAllowed(key)){
        try {
          // Marca e incremento inseparables; si falla, la partida se puede
          // reintentar en la siguiente actualización del observador.
          await db.ref().update({
            [`eventosContabilizados/${code}/${number}`]:1,
            'estadisticasGlobales/partidasFinalizadas':firebase.database.ServerValue.increment(1)
          });
          countedFinals.add(key);
          finalRetryRecovered(key);
        } catch(e) {
          if(permissionDenied(e)) {
            // Una segunda sesión puede haber contabilizado el mismo evento.
            try {
              const marker=(await db.ref(`eventosContabilizados/${code}/${number}`).once('value')).val();
              if(marker===1){countedFinals.add(key);finalRetryRecovered(key);}
              else {finalRetryFailed(key);console.warn('El resultado sigue pendiente de contabilización.',key,e);}
            } catch(readError) {finalRetryFailed(key);console.warn('No se pudo verificar el evento finalizado',key,readError);}
          } else {finalRetryFailed(key);console.warn('Error de contabilización final; se podrá reintentar',key,e);}
        }
      }
      if(indexedFinals.has(key))return;
      try {
        await db.ref(`salasFinalizadas/${code}`).update({
          creadaEn:data.creadaEn,finalizadaEn:data.juego.finalizadaEn||serverNow(),
          creadorUid:data.creadorUid,numeroPartida:number
        });
        indexedFinals.add(key);
      } catch(e) {console.warn('No se pudo indexar la sala finalizada',code,e);}
    })().finally(()=>finishingRegistrations.delete(key));
    finishingRegistrations.set(key,task);
    return task;
  }
  // Comprobaciones de solo LECTURA. Nunca escribe índices antes de crear la sala.
  // Consultamos primero las salas del creador (v1.01 y reglas de v1.03).
  // Si los permisos del servidor lo impiden, la restricción por UID queda
  // temporalmente sin verificar, pero la creación legítima no se bloquea.
  async function checkCreationLimits(){
    checkLocalCooldown();
    let active=null;
    try {
      const snap=await db.ref('salas').orderByChild('creadorUid').equalTo(user.uid).once('value');
      const records=snap.val()||{};
      active=Object.values(records).filter(d=>d&&d.estado!=='cerrada'&&!Core.shouldDelete(d,serverNow())).length;
    } catch(e) {
      if(!permissionDenied(e))throw e;
      legacyRulesMode=true;
      try {
        const idx=(await db.ref(`usuarioSalas/${user.uid}`).once('value')).val()||{};
        let count=0;
        for(const code of Object.keys(idx)){
          try {
            const data=(await db.ref(`salas/${code}`).once('value')).val();
            if(data&&data.creadorUid===user.uid&&data.estado!=='cerrada'&&!Core.shouldDelete(data,serverNow()))count++;
          }catch(readError){
            if(!permissionDenied(readError))throw readError;
            // No contar un registro que el cliente no puede verificar.
            console.warn('NEXUS: sala de índice sin permiso de lectura',code);
          }
        }
        active=count;
      } catch(indexError){
        if(!permissionDenied(indexError))throw indexError;
        console.warn('NEXUS: no se puede verificar el límite por UID con las reglas actuales.');
      }
    }
    if(active!==null&&active>=ROOM_LIMIT)throw new Error('Has alcanzado el máximo de tres salas activas.');
  }
  // Estos índices y estadísticas son secundarios: su error no invalida una sala
  // que ya existe en Realtime Database.
  async function recordSuccessfulCreation(code){
    const tasks=[
      ['usuarioSalas',db.ref(`usuarioSalas/${user.uid}/${code}`).set(firebase.database.ServerValue.TIMESTAMP)],
      ['limiteUsuarios',db.ref(`limiteUsuarios/${user.uid}/ultimaCreacionEn`).set(firebase.database.ServerValue.TIMESTAMP)],
      ['estadisticas',registerCreatedRoomOnce(code)]
    ];
    const results=await Promise.allSettled(tasks.map(([,p])=>p));
    results.forEach((r,i)=>{
      if(r.status==='rejected'){
        if(permissionDenied(r.reason))legacyRulesMode=true;
        console.warn('NEXUS: registro secundario no disponible:',tasks[i][0],r.reason);
      }
    });
  }
  // Una decisión puede quedar pendiente mientras el jugador cambia de sala,
  // recarga identidad o abandona la pantalla. Jamás escribir en otra sala.
  function captureGameContext() {
    return {code:currentCode,uid:user?.uid,epoch:roomNavigationEpoch};
  }
  function isGameContextCurrent(context) {
    return !!context && !!context.code && currentCode===context.code &&
      user?.uid===context.uid && roomNavigationEpoch===context.epoch;
  }
  async function commitGame(before, next, guard, context) {
    if(!isGameContextCurrent(context))
      throw new Error('La acción pertenece a una sala o sesión anterior. Se ha cancelado sin alterar la partida actual.');
    if(temporarilyOffline())throw new Error('Se ha perdido la conexión. Espera a que vuelva antes de jugar.');
    if(Core.expired(room?.creadaEn,serverNow()))
      throw new Error('La sala ya ha cumplido 48 horas y no acepta jugadas.');
    const expected=Number(before.version||0);
    const action=Core.code()+String(serverNow());
    // La referencia queda anclada ANTES de la primera operación asíncrona.
    const target=db.ref(`salas/${context.code}/juego`);
    const result=await target.transaction(actual=>{
      if(!isGameContextCurrent(context) || !actual ||
         Number(actual.version||0)!==expected || !guard(actual))return;
      return cleanFirebaseValue({...next,version:expected+1,ultimaAccionId:action});
    },undefined,false);
    if(!result.committed)throw new Error('La partida o la sesión ha cambiado. Se ha cancelado esta acción para evitar sobrescribir cartas.');
    return result.snapshot.val();
  }
  // Firebase Realtime Database rechaza propiedades con valor undefined.
  // Algunas resoluciones (por ejemplo, una carta Guerrero sin adivinación) podían
  // construir eventoVisual con campos opcionales undefined y bloquear toda la jugada.
  function cleanFirebaseValue(value) {
    if (Array.isArray(value)) return value.map(item => item === undefined ? null : cleanFirebaseValue(item));
    if (value && typeof value === "object") {
      const clean = {};
      Object.entries(value).forEach(([key, item]) => {
        if (item !== undefined && typeof item !== "function") clean[key] = cleanFirebaseValue(item);
      });
      return clean;
    }
    return value;
  }
  function randomCode() { return Core.code(); }
  function validateName(name) { Core.safeName(name); }
  function samePlayerName(a,b){
    try{return Core.nameKey(a)===Core.nameKey(b);}
    catch(_){return false;} // Una ficha antigua incompleta no bloquea la sala.
  }
  async function ensureUser() {
    if(auth.currentUser) { user=auth.currentUser; return user; }
    const cred=await auth.signInAnonymously();
    user=cred.user; return user;
  }
  function detach() {
    if(roomRef && roomCallback) roomRef.off("value",roomCallback);
    roomRef=null; roomCallback=null;
    lastRenderedHistoryKey=''; lastHandKey=''; lastFinalKey=''; lastPlayersRenderKey=''; lastPlayedCardsKey='';
  }
  async function deleteRoomIfEligible(code, data=null) {
    const ref=db.ref(`salas/${code}`);
    // Si otra sesión ya borró la sala, liberar los índices que hayan quedado.
    if(!data){try{data=(await ref.once('value')).val();}catch(_){return false;}}
    if(data&&!Core.shouldDelete(data,serverNow()))return false;
    try {
      // Antes de borrar una partida recién finalizada, confirmar que su
      // contador quedó registrado. Sin el marcador, un corte de red haría
      // desaparecer la única evidencia necesaria para el reintento.
      // Las salas antiguas sin acceso al marcador mantienen la compatibilidad.
      if(data?.juego?.estado==='finalizada' && data?.jugadores?.[user?.uid]){
        const number=Number(data.numeroPartida||1),event=db.ref(`eventosContabilizados/${code}/${number}`);
        try{
          let counted=(await event.once('value')).val()===1;
          if(!counted){
            await registerFinishedRoomOnce(code,data);
            counted=(await event.once('value')).val()===1;
          }
          if(!counted){
            console.warn('Se conserva la partida finalizada para reintentar el contador histórico.',code,number);
            return false;
          }
        }catch(error){
          if(!permissionDenied(error)){
            console.warn('La contabilización final no se puede comprobar; la sala queda pendiente de limpieza.',code,error);
            return false;
          }
          // Reglas anteriores: la lectura de marcadores está prohibida.
          // No bloquear toda la limpieza de salas heredadas por ello.
          console.warn('Marcador de partida no accesible con reglas heredadas; limpieza de compatibilidad.',code);
        }
      }
      if(data){
        if(Core.expired(data.creadaEn,serverNow())){
          // Antigüedad absoluta: no puede renovarse, por lo que un borrado
          // directo también funciona cuando las reglas no dan lectura al hijo.
          await ref.remove();
        }else{
          // La revancha puede empezar entre la lectura del índice y el
          // borrado: revalidar el estado *en la transacción* impide borrarla.
          const result=await ref.transaction(live=>
            live && Core.shouldDelete(live,serverNow()) ? null : undefined,
            undefined,false);
          if(!result.committed)return false;
        }
      }
      // Los identificadores históricos compactos NO se borran con la sala:
      // una pestaña atrasada o un código reutilizado podría contabilizar la
      // misma partida por segunda vez si se destruyera la marca de deduplicación.
      // Se limpian solo índices transitorios; no contienen cartas ni manos.
      await Promise.allSettled([
        db.ref(`salasFinalizadas/${code}`).remove(),
        ...(data?.creadorUid===user?.uid?[db.ref(`usuarioSalas/${user.uid}/${code}`).remove()]:[])
      ]);
      return true;
    }catch(e){console.warn('La limpieza no pudo eliminar la sala',code,e);return false;}
  }
  async function expireRoomIfNeeded(code,data) {
    if(!Core.shouldDelete(data,serverNow()))return false;
    return await deleteRoomIfEligible(code,data);
  }
  async function cleanupExpiredRooms() {
    if(!db||!user)return;
    try {
      // La consulta del servidor solo permite leer salas de más de 48 horas.
      const cutoff=serverNow()-ROOM_TTL_MS-60000; // margen frente al reloj del servidor
      const snap=await db.ref('salas').orderByChild('creadaEn').endAt(cutoff).limitToFirst(50).once('value');
      for(const child of Object.values(snap.val()||{})){
        if(child?.codigo)await deleteRoomIfEligible(child.codigo,child);
      }
    } catch(e){console.warn('La limpieza por antigüedad no está disponible con las reglas actuales.',e);}
    try {
      // Solo las salas FINALIZADAS aparecen en este índice sin cartas privadas.
      const finals=(await db.ref('salasFinalizadas').orderByChild('creadorUid').equalTo(user.uid).once('value')).val()||{};
      for(const [code,info] of Object.entries(finals)) {
        const first=Number(info.primeraSolicitudEn||0);
        const base=first>=Number(info.finalizadaEn||0)?first:Number(info.finalizadaEn||0);
        const deadline=Math.min(Number(info.creadaEn||0)+ROOM_TTL_MS,base+REMATCH_MS);
        if(!base||serverNow()<deadline)continue;
        // Releer el estado actual evita borrar una revancha nueva usando un
        // índice antiguo, y conserva la prórroga real de la primera solicitud.
        // El helper también limpia marcadores e índices, no solo /salas.
        await deleteRoomIfEligible(code);
      }
    }catch(e){console.warn('La limpieza de partidas finalizadas no pudo completarse.',e);}
  }
  // Presencia recuperable: activar onDisconnect antes de marcar conectado.
  // También se llama al entrar por una sala recordada, no solo al reconectar.
  const presenceInFlight=new Map();
  async function bindPresence(code,uid){
    const expectedEpoch=roomNavigationEpoch;
    const key=`${code}/${uid}`;
    const previous=presenceInFlight.get(key);
    if(previous){
      if(previous.epoch===expectedEpoch)return previous.task;
      // Una sesión antigua puede estar cancelando su onDisconnect todavía.
      // Esperar a que termine antes de registrar el de la nueva sesión.
      return previous.task.catch(()=>{}).then(()=>
        expectedEpoch===roomNavigationEpoch && currentCode===code && user?.uid===uid
          ? bindPresence(code,uid):undefined);
    }
    const task=(async()=>{
      const ref=db.ref(`salas/${code}/jugadores/${uid}`);
      const snap=await ref.once('value');
      if(!snap.exists()||snap.val()?.reingresoBloqueado||currentCode!==code||user?.uid!==uid||expectedEpoch!==roomNavigationEpoch)return;
      await ref.onDisconnect().update({conectado:false,desconectadoEn:firebase.database.ServerValue.TIMESTAMP});
      if(currentCode!==code||user?.uid!==uid||expectedEpoch!==roomNavigationEpoch){await ref.onDisconnect().cancel();return;}
      await ref.update({conectado:true,salioEn:null,desconectadoEn:null});
      // Una salida durante la escritura no debe dejar un onDisconnect antiguo.
      if(currentCode!==code||user?.uid!==uid||expectedEpoch!==roomNavigationEpoch)
        await ref.onDisconnect().cancel().catch(()=>{});
    })().finally(()=>{if(presenceInFlight.get(key)?.task===task)presenceInFlight.delete(key);});
    presenceInFlight.set(key,{epoch:expectedEpoch,task});return task;
  }
  function listen(code) {
    cancelPendingReentry();
    ++autoResumeEpoch;
    detach(); const listenEpoch=++roomNavigationEpoch; currentCode=code; roomRef=db.ref(`salas/${code}`);
    try{localStorage.setItem('nexus.ultimaSala',code);}catch(_){}
    roomCallback=snap=>{
      if(listenEpoch!==roomNavigationEpoch || currentCode!==code)return;
      if(!snap.exists()){
        const last=readSavedResult(code);
        detach();room=null;currentCode=null;
        if(last){renderSavedResult(last);say('La sala ya no está disponible. Se conserva el último resultado en este dispositivo.');}
        else{say('La sala ya no existe o ha caducado.');showScreen('pantalla-inicio');}
        return;
      }
      const data=snap.val();
      if(isPublicMode(data.tipoSala)&&data.estado==='cerrada'){
        detach();room=null;currentCode=null;
        try{localStorage.removeItem('nexus.ultimaSala');}catch(_){}
        showScreen('pantalla-inicio');
        say('La sala pública se ha cerrado. Puedes buscar otra partida.');
        return;
      }
      if(Core.shouldDelete(data,serverNow())){
        // Mantener el resultado visible, aunque la contabilización no esté
        // disponible. No abandonar una sala cuya limpieza realmente falló.
        room=data;room.codigo=code;
        if(data.juego?.estado==='finalizada'){
          showScreen('pantalla-juego');
          renderFinalRanking(data.juego);
        }
        expireRoomIfNeeded(code,data).then(deleted=>{
          if(currentCode!==code)return;
          if(deleted){
            // La eliminación activa el observador con snapshot vacío; si
            // todavía no llegó, garantizar la navegación en cualquier caso.
            const last=readSavedResult(code);
            detach();room=null;currentCode=null;
            if(last)renderSavedResult(last);
            else{showScreen('pantalla-inicio');say('La sala ha caducado.');}
          }else{
            say('La sala ha caducado y su limpieza está pendiente. No se pueden realizar más jugadas.');
            // La siguiente reconexión u otra notificación volverá a intentar
            // la limpieza, sin descartar el evento de victoria.
          }
        }).catch(e=>console.warn('Error comprobando la caducidad de la sala',e));
        return;
      }
      if(data.jugadores?.[user?.uid]?.reingresoBloqueado){
        detach();room=null;currentCode=null;showScreen('pantalla-inicio');
        say('No puedes volver a entrar: el anfitrión ha bloqueado tu reingreso.');return;
      }
      room=data;room.codigo=code;
      // Si una segunda pestaña de este usuario sigue conectada, puede reparar
      // el falso «desconectado» causado por el cierre de la primera pestaña.
      if(realtimeConnected && data.jugadores?.[user?.uid]?.conectado===false &&
         !data.jugadores[user.uid].reingresoBloqueado)
        bindPresence(code,user.uid).catch(e=>console.warn('No se pudo restablecer la presencia desde esta pestaña',e));
      if(typeof room.reingresoAbierto!=='boolean')room.reingresoAbierto=true;
      if(room.estado==='jugando'){renderGame();
        if(room.juego?.ultimaResolucionPublica?.reaccionZevranResuelta && room.juego.cartaJugada && !room.juego.reaccionZevran){
          queueMicrotask(()=>endTurn(false,null,room.juego.turnoUid));
        }
      }else renderLobby();
      if(data.jugadores?.[user?.uid] && data.juego?.estado==='finalizada')
        registerFinishedRoomOnce(code,data).catch(e=>console.warn('Estadística de fin no disponible',e));
    };
    roomRef.on('value',roomCallback,err=>{
      if(listenEpoch!==roomNavigationEpoch || currentCode!==code)return;
      console.warn('No se pudo leer la sala',err);
      const saved=readSavedResult(code);
      detach();room=null;currentCode=null;
      if(saved)renderSavedResult(saved);else{showScreen('pantalla-inicio');say('Ya no tienes acceso a esta sala.');}
    });
    if(user&&realtimeConnected)bindPresence(code,user.uid).catch(e=>console.warn('No se pudo restaurar la presencia',e));
  }
  // El anfitrión puede recuperarse tras 60 segundos de desconexión confirmada.
  // La reclamación se hace sobre un SOLO campo en RTDB; las reglas deben validarla.
  const HOST_TAKEOVER_DELAY_MS=60000;
  function hostTakeoverState(data,uid=user?.uid,now=serverNow()){
    const oldHost=data?.jugadores?.[data?.creadorUid];
    const claimant=data?.jugadores?.[uid];
    if(!data||!uid||!oldHost||!claimant||data.creadorUid===uid||claimant.conectado!==true||oldHost.conectado!==false || !['esperando','jugando'].includes(data.estado)||Core.expired(data.creadaEn,now))return null;
    const offline=Number(oldHost.desconectadoEn||oldHost.salioEn||0);
    if(!offline || offline>now)return null;
    return {ready:now-offline>=HOST_TAKEOVER_DELAY_MS,remaining:Math.max(0,HOST_TAKEOVER_DELAY_MS-(now-offline))};
  }
  function renderHostTakeover(){
    const state=hostTakeoverState(room);
    ['btn-asumir-anfitrion-lobby','btn-asumir-anfitrion-juego'].forEach(id=>{
      const button=$(id);if(!button)return;
      button.classList.toggle('hidden',!state);
      if(!state)return;
      button.disabled=!state.ready;
      button.textContent=state.ready?'Asumir anfitrión':`Anfitrión desconectado: ${Math.ceil(state.remaining/1000)} s`;
    });
  }
  async function assumeHost(){
    const context=captureGameContext();
    if(!isGameContextCurrent(context))return;
    try{
      const ref=db.ref(`salas/${context.code}`);
      const snap=await ref.once('value'),data=snap.val();
      if(!isGameContextCurrent(context))return; // El usuario ya está en otra sala.
      if(!hostTakeoverState(data,context.uid,serverNow())?.ready)throw new Error('El anfitrión todavía puede reconectarse. Espera el plazo de seguridad.');
      const claim=await ref.child('creadorUid').transaction(previous=>
        isGameContextCurrent(context)&&previous===data.creadorUid?context.uid:undefined,undefined,false);
      if(!claim.committed){if(isGameContextCurrent(context))throw new Error('Otro jugador ha recuperado el control o el anfitrión ha vuelto.');return;}
      // Nunca indexar la sala visible AHORA; la transferencia se hizo en el
      // código capturado antes de iniciar la operación.
      db.ref(`usuarioSalas/${context.uid}/${context.code}`).set(firebase.database.ServerValue.TIMESTAMP)
        .catch(e=>console.warn('No se pudo indexar la sala transferida',e));
      if(isGameContextCurrent(context))say('Has asumido el control de la sala.');
    }catch(error){if(isGameContextCurrent(context))fail('No se pudo transferir el anfitrión',error);}
  }
  function playersOf(data=room) { return Object.values(data?.jugadores || {}); }
  async function removeOfflineLobbyPlayer(uid,silent=false){
    const context=captureGameContext();
    if(!isGameContextCurrent(context))return;
    try{
      const ref=db.ref(`salas/${context.code}`);
      const data=(await ref.once('value')).val();
      if(!isGameContextCurrent(context))return;
      if(!data||data.creadorUid!==context.uid||data.estado!=='esperando'||data.jugadores?.[uid]?.conectado!==false)
        throw new Error('Solo el anfitrión puede retirar a jugadores desconectados de la sala de espera.');
      const removed=data.jugadores[uid];
      // No borrar a ciegas: otro navegador puede haber reconectado al jugador
      // desde que se leyó la sala. El servidor comprueba el estado ACTUAL.
      const claim=await ref.child(`jugadores/${uid}`).transaction(live=>
        isGameContextCurrent(context)&&live?.uid===uid&&live?.conectado===false?null:undefined,
        undefined,false);
      if(!claim.committed){if(isGameContextCurrent(context))throw new Error('El jugador se ha reconectado o la sala ha cambiado. No se le ha retirado.');return;}
      // Las reservas solo se liberan si siguen perteneciendo al UID retirado.
      await Promise.allSettled([
        releasePlayerName(ref,removed.nombre,uid),
        releaseSeat(ref,removed.slot,uid)
      ]);
      if(isGameContextCurrent(context)&&!silent)say('Jugador desconectado retirado de la sala de espera.');
    }catch(error){
      if(isGameContextCurrent(context)){
        if(silent)console.warn('Retirada automática pendiente',uid,error);
        else fail('No se pudo retirar al jugador',error);
      }
    }
  }
  function renderLobby() {
    if(!room) return;
    $("codigo-sala").textContent=room.codigo;
    const players=playersOf();
    $("estado-lobby").textContent=`${players.length} jugadores · máximo ${room.maxJugadores||Core.MAX_PLAYERS}`;
    const list=$("lista-jugadores"); list.replaceChildren();
    players.forEach(p=>{
      const li=document.createElement("li"), name=document.createElement("span");
      name.textContent=(p.nombre || "Jugador")+(p.conectado===false?" · desconectado":""); if(p.conectado===false)li.classList.add("player-offline");li.appendChild(name);
      if(p.uid===room.creadorUid){const tag=document.createElement("span");tag.className="creador";tag.textContent="ANFITRIÓN";li.appendChild(tag);}
      if(room.creadorUid===user?.uid && room.estado==='esperando' && p.uid!==user.uid && p.conectado===false){
        const kick=document.createElement('button');kick.className='secondary small-button';kick.type='button';kick.textContent='Retirar desconectado';
        kick.setAttribute('aria-label',`Retirar a ${p.nombre||'jugador'} de la sala de espera`);
        kick.addEventListener('click',()=>removeOfflineLobbyPlayer(p.uid));li.appendChild(kick);
      }
      list.appendChild(li);
    });
    renderHostTakeover();
    const host=room.creadorUid===user?.uid, connected=players.filter(p=>p.conectado===true).length;
    const canStart=Core.canStartWithPlayers(room.jugadores);
    const publicMode=isPublicMode(room.tipoSala);
    $('pantalla-lobby').classList.toggle('is-public',publicMode);
    $('tipo-sala-publica')?.classList.toggle('hidden',!publicMode);
    if(publicMode)$('tipo-sala-publica').textContent=room.tipoSala==='duelo'?'⚔ Duelo aleatorio · 2 jugadores':'⚡ Partida rápida · hasta 8 jugadores';
    $("btn-iniciar-partida").classList.toggle('hidden',publicMode);
    $("btn-iniciar-partida").disabled=!(host && canStart && room.estado==="esperando");
    $("btn-iniciar-partida").textContent=host?"Iniciar partida":"Esperando al anfitrión";
    $("estado-partida").textContent=host?(connected<2?"Se necesitan al menos dos jugadores conectados.":connected!==players.length?"Hay jugadores desconectados. Deben volver o salir de la sala antes de empezar.":"Todos están aquí. Pulsa Iniciar partida: el mazo se adapta a los jugadores presentes."):"El anfitrión iniciará la partida cuando todos estén conectados.";
    showScreen("pantalla-lobby");
    if(publicMode)updatePublicLobby();
  }
  function ensureQuickCountdown(){
    if(!room||room.tipoSala!=='rapida'||room.estado!=='esperando'||
       room.creadorUid!==user?.uid||Number(room.inicioRapidaEn)>0||
       Object.values(room.jugadores||{}).filter(p=>p?.conectado===true).length<2||
       !currentCode||publicCountdownInFlight===currentCode||
       serverNow()-publicCountdownLastAttempt<5000)return;
    const code=currentCode;
    publicCountdownLastAttempt=serverNow();
    publicCountdownInFlight=code;
    db.ref(`salas/${code}/inicioRapidaEn`).transaction(current=>
      current===null&&currentCode===code&&room?.estado==='esperando'&&room?.creadorUid===user?.uid
        ?firebase.database.ServerValue.TIMESTAMP:undefined,undefined,false
    ).catch(error=>console.warn('Inicio de cuenta atrás pendiente',error))
      .finally(()=>{if(publicCountdownInFlight===code)publicCountdownInFlight='';});
  }
  function closeExpiredPublicLobby(){
    if(!room||room.creadorUid!==user?.uid||!Core.publicLobbyStale(room,serverNow())||
       !currentCode||publicClosureInFlight===currentCode||
       serverNow()-publicClosureLastAttempt<6000)return;
    const code=currentCode;
    publicClosureLastAttempt=serverNow();
    publicClosureInFlight=code;
    db.ref(`salas/${code}/estado`).transaction(value=>
      value==='esperando'?'cerrada':undefined,undefined,false
    ).catch(error=>console.warn('No se pudo cerrar sala pública caducada',error))
      .finally(()=>{if(publicClosureInFlight===code)publicClosureInFlight='';});
  }
  function removeDisconnectedPublicPlayers(){
    if(!room||room.estado!=='esperando'||!isPublicMode(room.tipoSala)||
       room.creadorUid!==user?.uid||!currentCode)return;
    const code=currentCode,now=serverNow();
    for(const player of Object.values(room.jugadores||{})){
      if(player?.uid===user.uid||player?.conectado!==false)continue;
      const disconnected=Number(player.desconectadoEn||player.salioEn||0);
      if(!disconnected||disconnected>now||
         now-disconnected<Core.PUBLIC_DISCONNECT_GRACE_MS)continue;
      const key=`${code}/${player.uid}`;
      if(publicOfflineEvictions.has(key)||now-Number(publicOfflineLastAttempt.get(key)||0)<10000)continue;
      publicOfflineLastAttempt.set(key,now);
      publicOfflineEvictions.add(key);
      removeOfflineLobbyPlayer(player.uid,true)
        .finally(()=>publicOfflineEvictions.delete(key));
    }
  }
  function updatePublicLobby(){
    if(!room||room.estado!=='esperando'||!isPublicMode(room.tipoSala)||!user||!currentCode)return;
    if(Core.publicLobbyStale(room,serverNow())){
      if(room.creadorUid===user.uid){
        $('estado-partida').textContent='La búsqueda ha caducado. Cerrando sala…';
        closeExpiredPublicLobby();
      }else{
        leaveRoom();
        say('La búsqueda ha caducado. Puedes iniciar una nueva partida.');
      }
      return;
    }
    const mode=room.tipoSala,players=Object.values(room.jugadores||{});
    const connected=players.filter(p=>p.conectado===true).length;
    if(room.creadorUid===user.uid){
      removeDisconnectedPublicPlayers();
      if(mode==='rapida')ensureQuickCountdown();
    }
    const ready=Core.canStartWithPlayers(room.jugadores);
    const now=serverNow(),label=$('estado-partida'),deadline=Core.publicMatchDeadline(room);
    if(mode==='rapida'){
      if(deadline===null)label.textContent='Esperando rivales… La cuenta atrás de un minuto comienza cuando se une el segundo jugador.';
      else if(now<deadline)label.textContent=`Partida rápida · ${connected} jugadores · comienzo en ${formatClock(deadline-now)} (máximo 8).`;
      else label.textContent=ready?`Iniciando partida con ${connected} jugadores…`:'Cuenta atrás terminada. Esperando que vuelvan los jugadores desconectados o sean retirados.';
    }else{
      label.textContent=ready?'Rival encontrado. Iniciando duelo automáticamente…':'Esperando rival. El duelo comienza al entrar el segundo jugador.';
    }
    if(room.creadorUid!==user.uid){
      const takeover=hostTakeoverState(room,user.uid,now);
      if(takeover?.ready && now-Number(publicHostAttempts.get(currentCode)||0)>=12000){
        publicHostAttempts.set(currentCode,now);
        assumeHost().catch(e=>console.warn('Relevo público pendiente',e));
      }
      return;
    }
    if(temporarilyOffline()||!Core.publicShouldStart(room,now))return;
    if(publicStartInFlight||now-Number(publicStartAttempts.get(currentCode)||0)<6000)return;
    publicStartAttempts.set(currentCode,now);
    publicStartInFlight=true;
    Promise.resolve(startGame()).finally(()=>{publicStartInFlight=false;});
  }
  function makeDeck(playerCount=0) {
    // En partidas de dos jugadores se retiran estas 11 cartas del mazo completo.
    // Se excluyen antes de quemar/repartir, por lo que tampoco pueden aparecer en rondas posteriores.
    const ids=Core.cardsForPlayers(Number(playerCount));
    return ids.map((id,i)=>({id,value:Number(id[0]),name:cardName(id),characteristic:CARD_META[id]?.[1]||"Carta",character:CARD_META[id]?.[2]||"",effect:cardEffect(id),image:`assets/cartas/${id}.jpg`,uid:`${id}-${i}`}));
  }
  const CARD_META = {
    "01":[0,"Espíritu animal","El Llorón"],
    "02":[0,"Asesino","La Sombra Errante"],
    "11":[1,"Guerrero","Kael, el Saqueador"],
    "12":[1,"Guerrero","Varek"],
    "13":[1,"Guerrero","Drakor"],
    "14":[1,"Guerrero","Brakk"],
    "15":[1,"Guerrero","Fenrir"],
    "16":[1,"Guerrero","Darius"],
    "17":[1,"Guerrero","Aelyra"],
    "18":[1,"Guerrero","Kaelen"],
    "21":[2,"Curioso","Nira"],
    "22":[2,"Curioso","Orien"],
    "23":[2,"Curioso","Tovin"],
    "31":[3,"Estratega","Qyron"],
    "32":[3,"Estratega","Silas"],
    "33":[3,"Estratega","Zevran"],
    "41":[4,"Aliado","Cormac"],
    "42":[4,"Aliado","Maeve"],
    "43":[4,"Aliado","Jaxen"],
    "51":[5,"Gemelo","Lyra"],
    "52":[5,"Gemelo","Korath"],
    "61":[6,"Rey","Valerius"],
    "62":[6,"Rey","Malikor"],
    "71":[7,"Lady","Vanya"],
    "72":[7,"Lady","Elowen"],
    "81":[8,"Khaleesi","Lyanna"],
    "91":[9,"Dragón","Bahamut"]
  };
  function cardName(id) { const m=CARD_META[String(id)]; return m ? `${m[1]} · ${m[2]}` : `Carta ${id}`; }
  function cardEffect(id) {
    const effects={
      "01":"Elige a un jugador. Si gana la ronda, tú sumas un punto adicional. Aparece una gota azul junto a su nombre durante la ronda.",
      "02":"Si un efecto te fuera a eliminar mientras conservas esta carta, descártala, roba otra carta y no mueres.",
      "11":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.","12":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado. Si alguien conserva a El Llorón, lo descarta.","13":"Elige un jugador y un valor distinto de 1 u 8. Si aciertas, queda eliminado.","14":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.","15":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.","16":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.","17":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.",
      "18":"Si un efecto te fuera a eliminar, descarta Kaelen, roba otra carta y no mueres.",
      "21":"Elige un jugador y mira su carta en secreto.","22":"Elige hasta dos jugadores y mira sus cartas. Con dos jugadores en la partida solo puedes mirar la del otro jugador.","23":"Elige un jugador y mira su carta en secreto.",
      "31":"Compara tu carta con la de otro jugador. La de menor valor queda eliminada.","32":"Compara tu carta con la de otro jugador. La de menor valor queda eliminada.","33":"Elige si debe morir la carta mayor o la menor y luego elige un jugador para comparar. Si te atacan con un 3 o un 7 mientras conservas esta carta, puedes redirigir el ataque a otro jugador.",
      "41":"Quedas protegido hasta que vuelva a comenzar tu siguiente turno. No puedes ser elegido como objetivo.","42":"Quedas protegido hasta que vuelva a comenzar tu siguiente turno. No puedes ser elegido como objetivo. Al final de ronda sumas +1 al valor de tu carta.","43":"Quedas protegido hasta que vuelva a comenzar tu siguiente turno. No puedes ser elegido como objetivo.",
      "51":"Elige a otro jugador y comprueba su carta. Si conserva la otra carta de valor 5 (Lyra o Korath), ganas la ronda inmediatamente. Si no tiene el otro 5, debe descartar su carta: si descarta a Lyanna (8), queda eliminado de la ronda; si descarta cualquier otra carta, roba una carta de reemplazo. La carta 5 que has jugado permanece descartada como cualquier carta jugada.","52":"Elige a otro jugador y comprueba su carta. Si conserva la otra carta de valor 5 (Lyra o Korath), ganas la ronda inmediatamente. Si no tiene el otro 5, debe descartar su carta: si descarta a Lyanna (8), queda eliminado de la ronda; si descarta cualquier otra carta, roba una carta de reemplazo. La carta 5 que has jugado permanece descartada como cualquier carta jugada.",
      "61":"Elige a otro jugador e intercambia tu carta con la suya.","62":"Reúne las cartas que conservan todos los jugadores vivos y repártelas de nuevo al azar entre ellos. Si Bahamut te ataca mientras conservas esta carta, el propietario de Bahamut queda eliminado.",
      "71":"Compara tu carta con la de otro jugador. La de mayor valor queda eliminada.","72":"Si conservas un 5 o un 6, debes descartar esta carta. También puedes descartarla voluntariamente.","81":"Si descartas esta carta por el efecto de otra carta o voluntariamente, quedas eliminado de la ronda.","91":"Elige a un jugador no protegido. Si tiene un 8, no ocurre nada. Si tiene a Malikor, muere quien jugó Bahamut; si tiene a Kaelen, este se salva descartándose y robando otra; en otro caso queda eliminado."
    }; return effects[String(id)] || "Consulta las reglas de esta carta.";
  }
  function cardImagePath(card) {
    const id=String(card?.id || '').trim();
    return window.CARD_IMAGE_DATA?.[id] || card?.image || (id ? `assets/cartas/${id}.jpg` : '');
  }
  function makeFallbackCard(card, compact=false) {
    const fallback=document.createElement('div'); fallback.className=compact?'fallback-mini':'fallback-card';
    const value=document.createElement('strong'); value.className='value'; value.textContent=card?.value ?? '?'; fallback.appendChild(value);
    const name=document.createElement(compact?'span':'h3'); name.textContent=card?.name || `Carta ${card?.id || ''}`; fallback.appendChild(name);
    if(!compact){const effect=document.createElement('p');effect.textContent=card?.effect || cardEffect(card?.id);fallback.appendChild(effect);}
    return fallback;
  }
  function makeCardVisual(card, compact=false) {
    const wrap=document.createElement(compact?'div':'button');
    if(!compact){wrap.type='button';wrap.className='playing-card';wrap.addEventListener('dblclick',()=>showCardDetails(card));wrap.title='Pulsa para jugar; doble clic para ampliar la carta';}
    else wrap.className='played-card';
    const path=cardImagePath(card);
    if(path){const img=document.createElement('img');if(!compact)img.className='card-image';img.src=path;img.alt=card?.name||`Carta ${card?.id||''}`;img.loading='lazy';img.onerror=()=>{img.remove();wrap.insertBefore(makeFallbackCard(card,compact),wrap.firstChild);};wrap.appendChild(img);}
    else wrap.appendChild(makeFallbackCard(card,compact));
    if(compact){const copy=document.createElement('div');copy.className='played-card-copy';const name=document.createElement('strong');name.textContent=card?.name||`Carta ${card?.id||''}`;copy.appendChild(name);const number=document.createElement('small');number.textContent=`Número/valor: ${card?.value ?? '—'}`;copy.appendChild(number);const effect=document.createElement('span');effect.textContent=card?.effect||cardEffect(card?.id);copy.appendChild(effect);wrap.appendChild(copy);}
    else {const info=document.createElement('div');info.className='card-info';const value=document.createElement('span');value.className='value';value.textContent=card?.value ?? '?';info.appendChild(value);const name=document.createElement('span');name.className='card-name';name.textContent=card?.name||`Carta ${card?.id||''}`;info.appendChild(name);wrap.appendChild(info);}
    return wrap;
  }
  function showCardDetails(card) {
    const modal=$('modal-carta'),content=$('contenido-modal-carta');if(!modal||!content)return;
    content.replaceChildren();const path=cardImagePath(card);
    if(path){const img=document.createElement('img');img.className='modal-card-image';img.src=path;img.alt=card?.name||'Carta';img.onerror=()=>{img.remove();content.insertBefore(makeFallbackCard(card,false),content.firstChild);};content.appendChild(img);}
    else content.appendChild(makeFallbackCard(card,false));
    const title=document.createElement('h3');title.textContent=card?.name||`Carta ${card?.id||''}`;content.appendChild(title);
    const number=document.createElement('p');number.textContent=`Número/valor: ${card?.value ?? '—'}`;content.appendChild(number);
    const effect=document.createElement('p');effect.textContent=card?.effect||cardEffect(card?.id);content.appendChild(effect);
    modal.classList.remove('hidden');
  }
  function allCards() {
    return Object.keys(CARD_META).map(id=>({id,value:Number(id[0]),name:cardName(id),characteristic:CARD_META[id][1],character:CARD_META[id][2],effect:cardEffect(id),image:`assets/cartas/${id}.jpg`}));
  }
  let catalogIndex=0;
  function showCatalogCard(index) {
    const cards=allCards();catalogIndex=(index+cards.length)%cards.length;
    const card=cards[catalogIndex],modal=$('modal-carta'),content=$('contenido-modal-carta');if(!modal||!content)return;
    catalogDetailReturn = true;
    $('modal-reglas')?.classList.add('hidden');
    content.replaceChildren();
    const image=document.createElement('img');image.className='modal-card-image';image.src=card.image;image.alt=card.name;image.onerror=()=>image.remove();content.appendChild(image);
    const title=document.createElement('h2');title.textContent=`${card.value} · ${card.characteristic} · ${card.character}`;content.appendChild(title);
    const effect=document.createElement('p');effect.textContent=card.effect;content.appendChild(effect);
    const nav=document.createElement('div');nav.className='catalog-navigation';nav.setAttribute('aria-label','Navegación entre cartas');
    const prev=document.createElement('button');prev.className='secondary';prev.textContent='← Carta anterior';prev.onclick=()=>showCatalogCard(catalogIndex-1);
    const next=document.createElement('button');next.className='secondary';next.textContent='Carta siguiente →';next.onclick=()=>showCatalogCard(catalogIndex+1);
    const close=document.createElement('button');close.className='primary';close.textContent='Cerrar';close.onclick=()=>{modal.classList.add('hidden');if(catalogDetailReturn){$('modal-reglas')?.classList.remove('hidden');catalogDetailReturn=false;}};
    nav.append(prev,next);content.appendChild(nav);const closeRow=document.createElement('div');closeRow.className='catalog-close-row';closeRow.appendChild(close);content.appendChild(closeRow);modal.classList.remove('hidden');
  }
  function renderCatalog() {
    const root=$('catalogo-cartas');if(!root)return;root.replaceChildren();
    allCards().forEach((card,index)=>{
      const b=document.createElement('button');b.type='button';b.className='catalog-card';
      const img=document.createElement('img');img.src=card.image;img.alt=card.name;img.onerror=()=>img.remove();b.appendChild(img);
      const title=document.createElement('strong');title.textContent=`${card.value} · ${card.character}`;b.appendChild(title);
      const sub=document.createElement('span');sub.textContent=card.characteristic;b.appendChild(sub);
      b.onclick=()=>showCatalogCard(index);root.appendChild(b);
    });
  }
  function addHistoryEntry(game, text, kind='') {
    if (!game || typeof game !== "object") throw new Error("El estado de la partida no es válido.");
    if (!Array.isArray(game.historial)) game.historial = [];
    game.historial.push({texto:text,timestamp:Date.now(),tipo:kind});
    if(game.historial.length>300)game.historial=game.historial.slice(-300);
  }

  // Normaliza los arrays del estado compartido. Algunas salas creadas con versiones
  // anteriores pueden no contener todavía todos los campos del motor actual.
  function normalizeGameForAction(game, uid) {
    if (!game || typeof game !== "object") throw new Error("No se ha encontrado el estado de la partida.");
    if (!game.manos || typeof game.manos !== "object") game.manos = {};
    if (!Array.isArray(game.manos[uid])) game.manos[uid] = [];
    if (!Array.isArray(game.jugadas)) game.jugadas = [];
    if (!Array.isArray(game.historial)) game.historial = [];
    if (!Array.isArray(game.mazo)) game.mazo = [];
    if (!game.puntos || typeof game.puntos !== "object") game.puntos = {};
    if (!game.protegidos || typeof game.protegidos !== "object") game.protegidos = {};
    if (!game.eliminados || typeof game.eliminados !== "object") game.eliminados = {};
    return game;
  }
  let lastRenderedHistoryKey='';
  let lastHandKey='',lastFinalKey='',lastPlayersRenderKey='',lastPlayedCardsKey='';
  function renderHistory(game) {
    const entries=game.historial||[], last=entries[entries.length-1]||{};
    const key=[currentCode,room?.numeroPartida,game.ronda,entries.length,last.timestamp,last.texto].join('|');
    if(key===lastRenderedHistoryKey)return;
    lastRenderedHistoryKey=key;
    const targets=[$('historial-partida'),$('historial-completo')].filter(Boolean);
    targets.forEach(list=>{list.replaceChildren();const visible=list.id==='historial-partida'?entries.slice(-5):entries;visible.slice().reverse().forEach(entry=>{const li=document.createElement('li');if(entry.tipo)li.classList.add('event-'+entry.tipo);const time=document.createElement('time');time.textContent=new Date(entry.timestamp||Date.now()).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit',second:'2-digit'});li.appendChild(time);li.appendChild(document.createTextNode(entry.texto||'Acción de la partida'));list.appendChild(li);});});
  }
  let timerInterval=null, timeoutInProgress=false;
  // Todos los participantes conectados pueden ayudar a resolver un tiempo agotado.
  // La versión de la partida decide cuál de las solicitudes gana; nunca se roba
  // ni se elimina dos veces a un jugador por la misma expiración.
  async function handleTimeout() {
    if(timeoutInProgress||!room||!user||!currentCode)return;
    const actionContext=captureGameContext();
    timeoutInProgress=true;
    try {
      const snap=await db.ref(`salas/${currentCode}`).once('value');
      const data=snap.val(),g=data?.juego;
      if(!g||g.estado!=='jugando'||!g.temporizadorActivo||g.partidaPausada||g.reaccionZevran||!data.jugadores?.[user.uid])return;
      const victim=g.turnoUid;
      if(!victim||!data.jugadores[victim])return;
      const elapsed=serverNow()-Number(g.turnoStartedAt||serverNow());
      if(elapsed<Number(g.tiempoRestanteMs??Core.turnDurationMs(g.duracionTurnoMs)))return;
      if(!g.cartaJugada){
        const before=structuredClone(g);
        g.manos[victim]=[];g.cartaJugada=true;g.cartaRobada=true;
        const name=data.jugadores[victim].nombre||'El jugador';
        addHistoryEntry(g,`${name} agotó su tiempo (${Core.turnDurationMs(g.duracionTurnoMs)/60000} min) y queda eliminado de la ronda.`,'effect');
        g.eventoVisual={id:Date.now()+Math.random(),tipo:'ataque',texto:`${name} agotó el tiempo y queda eliminado de la ronda.`};
        await commitGame(before,g,latest=>latest.turnoUid===victim && !latest.cartaJugada && latest.estado==='jugando' && !latest.partidaPausada && serverNow()-Number(latest.turnoStartedAt||serverNow())>=Number(latest.tiempoRestanteMs??Core.turnDurationMs(latest.duracionTurnoMs)),actionContext);
      }
      // También recupera el caso de cierre entre eliminación y avance de turno.
      if(isGameContextCurrent(actionContext))await endTurn(false,victim);
    } catch(e) {console.warn('No se pudo aplicar o resolver el tiempo agotado',e);}
    finally {timeoutInProgress=false;}
  }
  function updateTimerUI(game) {
    const label=$('temporizador-turno'),pause=$('btn-pausar');if(!label||!pause)return;
    const active=!!game.temporizadorActivo&&game.estado!=='finalizada';
    label.classList.toggle('hidden',!active);pause.classList.toggle('hidden',!active);
    pause.textContent=game.partidaPausada?'Reanudar partida':'Pausar partida';
    pause.disabled=room?.creadorUid!==user?.uid||!!game.reaccionZevran;
    pause.title=pause.disabled?'Solo el anfitrión puede pausar la partida.':'';
    if(!active){label.textContent='';return;}
    if(game.partidaPausada){label.textContent=`PARTIDA PAUSADA · Quedaban ${formatClock(Number(game.tiempoRestanteMs??Core.turnDurationMs(game.duracionTurnoMs)))}`;return;}
    const elapsed=serverNow()-Number(game.turnoStartedAt||serverNow()),left=Math.max(0,Number(game.tiempoRestanteMs??Core.turnDurationMs(game.duracionTurnoMs))-elapsed);
    label.textContent=`Tiempo restante: ${formatClock(left)}`;
    if(game.reaccionZevran){label.textContent='Ataque en reacción · Zevran';return;}
    if(left<=0&&room?.jugadores?.[user?.uid]&&!Core.expired(room.creadaEn,serverNow())&&!temporarilyOffline())handleTimeout();
  }
  function formatClock(ms){const total=Math.max(0,Math.ceil(ms/1000));return `${String(Math.floor(total/60)).padStart(2,'0')}:${String(total%60).padStart(2,'0')}`;}
  async function togglePause() {
    const actionContext=captureGameContext();
    try{
      const snap=await db.ref(`salas/${currentCode}`).once('value'),data=snap.val(),g=data?.juego;
      if(data?.creadorUid!==user?.uid)throw new Error('Solo el anfitrión puede pausar o reanudar la partida.');
      if(!g||!g.temporizadorActivo||g.estado==='finalizada')return;
      if(g.reaccionZevran)throw new Error('Espera a que se resuelva Zevran antes de pausar.');
      const before=structuredClone(g);
      if(!g.partidaPausada){const elapsed=serverNow()-Number(g.turnoStartedAt||serverNow());g.tiempoRestanteMs=Math.max(0,Number(g.tiempoRestanteMs??Core.turnDurationMs(g.duracionTurnoMs))-elapsed);g.partidaPausada=true;}
      else {g.partidaPausada=false;g.turnoStartedAt=serverNow();}
      addHistoryEntry(g,g.partidaPausada?'La partida se ha pausado.':'La partida se ha reanudado.');
      await commitGame(before,g,latest=>latest.estado==='jugando',actionContext);
    }catch(e){if(isGameContextCurrent(actionContext))fail('No se pudo pausar/reanudar la partida',e);}
  }
  function readSavedResult(code) {
    try { const raw=localStorage.getItem(`nexus.resultado.${code}`); return raw?JSON.parse(raw):null; }
    catch(e){return null;}
  }
  function saveResult(result) {
    try {
      localStorage.setItem(`nexus.resultado.${result.code}`,JSON.stringify(result));
      localStorage.setItem('nexus.ultimoResultado',JSON.stringify(result));
    }catch(e){console.warn('No se pudo guardar el resultado local',e);}
  }
  function buildResult(game) {
    const ranking=Object.values(room.jugadores||{}).map(p=>({name:p.nombre||'Jugador',points:Number(game.puntos?.[p.uid]||0),uid:p.uid})).sort((a,b)=>b.points-a.points);
    return {code:room.codigo,number:Number(room.numeroPartida||1),finishedAt:Number(game.finalizadaEn||serverNow()),ranking};
  }
  function fillRanking(result) {
    const ranking=result.ranking||[];
    const max=ranking[0]?.points||0,winners=ranking.filter(p=>p.points===max);
    $('texto-ganador').textContent=winners.length===1?`Ganador: ${winners[0].name} · ${max} puntos`:`Empate en cabeza: ${winners.map(p=>p.name).join(', ')} · ${max} puntos`;
    const list=$('ranking-final');list.replaceChildren();
    ranking.forEach((p,i)=>{const li=document.createElement('li');li.textContent=`${p.name} — ${p.points} puntos`;if(p.points===max)li.classList.add('rank-winner');list.appendChild(li);});
  }
  function renderSavedResult(result){
    if(!result)return;
    showScreen('pantalla-juego');fillRanking(result);
    $('acciones-finales').replaceChildren();
    const exit=document.createElement('button');exit.className='primary full';exit.textContent='Volver al inicio';
    exit.onclick=()=>leaveRoom();$('acciones-finales').appendChild(exit);
    $('evento-visual')?.classList.add('hidden');$('pantalla-final').classList.remove('hidden');
  }
  function updateRematchClock() {
    if(!room||room.juego?.estado!=='finalizada')return;
    const label=$('acciones-finales')?.querySelector('.rematch-status');
    if(!label)return;
    const deadline=Core.rematchDeadline(room),remaining=Math.max(0,Number(deadline||0)-serverNow());
    const count=Object.values(room.solicitudesRevancha||{}).filter(x=>x?.solicitada).length;
    label.textContent=remaining>0?`Revancha disponible durante ${formatClock(remaining)}. ${count} jugador(es) la han solicitado.`:'El plazo de revancha ha terminado.';
    $('acciones-finales')?.querySelectorAll('[data-rematch-action]').forEach(button=>{if(!remaining)button.disabled=true;});
  }
  function renderFinalRanking(game) {
    const modal=$('pantalla-final');if(!modal)return;
    if(game.estado!=='finalizada'){lastFinalKey='';modal.classList.add('hidden');return;}
    const finalKey=JSON.stringify([currentCode,room.numeroPartida,game.finalizadaEn,game.puntos,room.solicitudesRevancha,room.primeraSolicitudRevanchaEn,room.creadorUid,user?.uid]);
    if(finalKey===lastFinalKey){updateRematchClock();return;}
    lastFinalKey=finalKey;
    const result=buildResult(game);saveResult(result);$('btn-ultimo-resultado')?.classList.remove('hidden');fillRanking(result);
    const actions=$('acciones-finales');actions.replaceChildren();
    const deadline=Core.rematchDeadline(room),remain=Math.max(0,Number(deadline||0)-serverNow());
    const status=document.createElement('p');status.className='rematch-status';
    const requests=Object.entries(room.solicitudesRevancha||{}).filter(([,r])=>r?.solicitada).map(([uid])=>uid);
    const requested=requests.includes(user?.uid);
    status.textContent=remain>0?`Revancha disponible durante ${formatClock(remain)}. ${requests.length} jugador(es) la han solicitado.`:'El plazo de revancha ha terminado.';
    actions.appendChild(status);
    if(remain>0 && room.jugadores?.[user?.uid]) {
      const replay=document.createElement('button');replay.className='primary full';
      replay.textContent=requested?'Revancha solicitada':'Volver a jugar';replay.disabled=requested;replay.dataset.rematchAction='request';
      replay.onclick=()=>requestRematch();actions.appendChild(replay);
      if(room.creadorUid===user.uid && requested && requests.length>=2) {
        const accept=document.createElement('button');accept.className='primary full';accept.textContent='Iniciar revancha con quienes han aceptado';accept.dataset.rematchAction='start';
        accept.onclick=()=>acceptRematch();actions.appendChild(accept);
      }
    }
    const exit=document.createElement('button');exit.className='secondary full';exit.textContent='Salir';
    exit.onclick=()=>leaveRoom();actions.appendChild(exit);
    $('evento-visual')?.classList.add('hidden');modal.classList.remove('hidden');
  }
  async function requestRematch() {
    const context=captureGameContext();
    try {
      if(!isGameContextCurrent(context))return;
      const ref=db.ref(`salas/${context.code}`),data=(await ref.once('value')).val();
      if(!isGameContextCurrent(context))return;
      if(!data||!Core.rematchOpen(data,serverNow()))throw new Error('El plazo para solicitar revancha ha terminado.');
      if(!data.jugadores?.[context.uid])throw new Error('No perteneces a esta partida.');
      const own=ref.child(`solicitudesRevancha/${context.uid}`);
      const claim=await own.transaction(old=>isGameContextCurrent(context)?old||{solicitada:true,nombre:data.jugadores[context.uid].nombre,timestamp:firebase.database.ServerValue.TIMESTAMP}:undefined,undefined,false);
      if(!isGameContextCurrent(context))return;
      if(!claim.committed && !claim.snapshot.exists())throw new Error('No se registró la solicitud.');
      // La primera petición fija el plazo adicional: pulsar de nuevo no lo prorroga.
      const first=ref.child('primeraSolicitudRevanchaEn');
      await first.transaction(value=>isGameContextCurrent(context)&&value===null?firebase.database.ServerValue.TIMESTAMP:undefined,undefined,false);
      if(!isGameContextCurrent(context))return;
      const firstAt=Number((await first.once('value')).val()||serverNow());
      if(!isGameContextCurrent(context))return;
      await db.ref(`salasFinalizadas/${context.code}`).update({
        creadaEn:data.creadaEn,finalizadaEn:data.juego.finalizadaEn,
        creadorUid:data.creadorUid,primeraSolicitudEn:firstAt,
        numeroPartida:Number(data.numeroPartida||1)
      }).catch(e=>console.warn('No se actualizó el índice de revanchas',e));
      if(isGameContextCurrent(context))say('Revancha solicitada. Los demás jugadores disponen de 10 minutos desde la primera solicitud.');
    }catch(e){if(isGameContextCurrent(context))fail('No se pudo solicitar revancha',e);}
  }
  async function acceptRematch() {
    const context=captureGameContext();
    try {
      if(!isGameContextCurrent(context))return;
      const ref=db.ref(`salas/${context.code}`);
      let rejection='';
      const result=await ref.transaction(data=>{
        rejection='';
        if(!isGameContextCurrent(context))return;
        if(!data){rejection='La sala ya no existe.';return;}
        if(data.creadorUid!==context.uid){rejection='Solo el anfitrión puede iniciar otra partida.';return;}
        if(!data.solicitudesRevancha?.[context.uid]?.solicitada){rejection='El anfitrión también debe pulsar Volver a jugar.';return;}
        if(!Core.rematchOpen(data,serverNow())){rejection='El plazo de revancha ha terminado.';return;}
        const participants=Object.entries(data.jugadores||{})
          .filter(([uid,p])=>p?.conectado===true && data.solicitudesRevancha?.[uid]?.solicitada===true)
          .map(([uid,p])=>({...p,uid}));
        if(participants.length<2||participants.length>Core.MAX_PLAYERS){rejection='Se necesitan entre 2 y 8 jugadores conectados que hayan solicitado revancha.';return;}
        const deck=Core.shuffle(makeDeck(participants.length)),burned=deck.pop(),hands={},scores={};
        participants.forEach(player=>{hands[player.uid]=[deck.pop()];scores[player.uid]=0;});
        const first=participants[Core.integerBelow(participants.length)];
        const game={ronda:1,mazo:deck,manos:hands,puntos:scores,turnoUid:first.uid,cartaRobada:false,cartaJugada:false,jugadas:[],historial:[],eliminados:{},cartaQuemada:burned,temporizadorActivo:!!data.temporizadorActivo,duracionTurnoMs:Core.turnDurationMs(data.duracionTurnoMs),tiempoRestanteMs:Core.turnDurationMs(data.duracionTurnoMs),turnoStartedAt:serverNow(),partidaPausada:false,estado:'jugando',version:0};
        addHistoryEntry(game,`Nueva partida. Empieza ${first.nombre}.`);
        if(!Core.beginTurn(game))throw new Error('No se pudo repartir la segunda carta inicial.');
        // Eliminamos índices transitorios de quienes no aceptaron la revancha;
        // no conservar reservas, nombres ni solicitudes de la partida anterior.
        const accepted=new Set(participants.map(p=>p.uid));
        if(data.asientos) data.asientos=Object.fromEntries(Object.entries(data.asientos).filter(([,seat])=>accepted.has(seat?.uid)));
        if(data.nombresReservados) data.nombresReservados=Object.fromEntries(Object.entries(data.nombresReservados).filter(([,value])=>accepted.has(value?.uid)));
        data.jugadores=Object.fromEntries(participants.map(player=>[player.uid,player]));
        data.estado='jugando';data.numeroPartida=Number(data.numeroPartida||1)+1;data.juego=game;
        data.solicitudesRevancha=null;data.primeraSolicitudRevanchaEn=null;data.solicitudesReingreso=null;
        return cleanFirebaseValue(data);
      },undefined,false);
      if(!result.committed){if(isGameContextCurrent(context))throw new Error(rejection||'La sala ha cambiado. Vuelve a intentarlo.');return;}
      await db.ref(`salasFinalizadas/${context.code}`).remove().catch(()=>{});
      if(isGameContextCurrent(context)){
        $('pantalla-final')?.classList.add('hidden');say('La revancha ha comenzado con los jugadores que la solicitaron.');
      }
    }catch(e){if(isGameContextCurrent(context))fail('No se pudo iniciar la revancha',e);}
  }
  function renderReentryControls() {
    const button=$('btn-reingreso'),panel=$('panel-solicitudes-reingreso');
    if(!button||!room||!user)return;
    const isHost=room.creadorUid===user.uid,open=room.reingresoAbierto!==false;
    button.disabled=!isHost;
    button.classList.toggle('open',open);button.classList.toggle('closed',!open);
    button.textContent=open?'Reingresos abiertos':'Reingresos cerrados';
    button.title=isHost?'Permite o bloquea solicitudes para volver a entrar.':'Solo el anfitrión puede cambiar los reingresos.';
    if(!panel)return;
    panel.replaceChildren();
    const requests=Object.entries(room.solicitudesReingreso||{}).filter(([,r])=>r?.estado==='pendiente');
    if(!isHost||!requests.length){panel.classList.add('hidden');return;}
    panel.classList.remove('hidden');
    const heading=document.createElement('h3');heading.textContent='Solicitudes para volver a entrar';panel.appendChild(heading);
    requests.forEach(([requesterUid,request])=>{
      const row=document.createElement('div');row.className='reentry-request-row';
      const text=document.createElement('p');text.textContent=`${request.nombre||'Jugador'} quiere volver a entrar a la partida.`;row.appendChild(text);
      const accept=document.createElement('button');accept.className='primary';accept.textContent='Aceptar';accept.onclick=()=>resolveReentry(requesterUid,true);row.appendChild(accept);
      const remove=document.createElement('button');remove.className='secondary danger';remove.textContent='Eliminar jugador';remove.onclick=()=>resolveReentry(requesterUid,false);row.appendChild(remove);
      panel.appendChild(row);
    });
  }
  function migratePlayerState(g, oldUid, newUid) {
    if(oldUid===newUid)return;
    const keyed=['manos','puntos','protegidos','eliminados'];
    keyed.forEach(key=>{if(g[key]&&Object.prototype.hasOwnProperty.call(g[key],oldUid)){g[key][newUid]=g[key][oldUid];delete g[key][oldUid];}});
    if(g.apuestasTheon&&Object.prototype.hasOwnProperty.call(g.apuestasTheon,oldUid)){g.apuestasTheon[newUid]=g.apuestasTheon[oldUid];delete g.apuestasTheon[oldUid];}
    Object.keys(g.apuestasTheon||{}).forEach(uid=>{if(g.apuestasTheon[uid]===oldUid)g.apuestasTheon[uid]=newUid;});
    ['turnoUid','forcedWinnerUid','bonusFinalUid'].forEach(key=>{if(g[key]===oldUid)g[key]=newUid;});
    // Si hay un efecto que requiere respuesta (Zevran), la nueva sesión debe
    // heredar también su papel: de lo contrario la reacción quedaría bloqueada.
    const translate=obj=>{
      if(!obj||typeof obj!=='object')return;
      ['uid','jugadorUid','objetivoUid','atacanteUid','defensorUid','turnoUid',
       'comparacionActorUid','comparacionObjetivoUid'].forEach(key=>{
        if(obj[key]===oldUid)obj[key]=newUid;
      });
    };
    (g.jugadas||[]).forEach(translate);
    translate(g.reaccionZevran);
    translate(g.eventoVisual);
    translate(g.ultimaResolucionPublica);
  }
  async function resolveReentry(requesterUid, accept) {
    const context=captureGameContext();
    try {
      if(!isGameContextCurrent(context))return;
      const ref=db.ref(`salas/${context.code}`);let reason='';
      const result=await ref.transaction(data=>{
        reason='';
        if(!isGameContextCurrent(context))return;
        if(!data||data.creadorUid!==context.uid){reason='Solo el anfitrión puede resolver reingresos.';return;}
        const request=data.solicitudesReingreso?.[requesterUid];
        if(!request||request.estado!=='pendiente'){reason='La solicitud ya no está pendiente.';return;}
        const oldUid=request.objetivoUid,newUid=request.solicitanteUid;
        if(accept){
          if(oldUid!==newUid){
            const old=data.jugadores?.[oldUid];if(!old){reason='No se encuentra el jugador original.';return;}
            // Una solicitud falsificada no puede sustituir a un jugador bloqueado,
            // conectado o al anfitrión, ni apropiarse de la identidad de otro.
            if(old.reingresoBloqueado===true || oldUid===data.creadorUid ||
               old.conectado===true || data.jugadores?.[newUid] ||
               !samePlayerName(old.nombre,request.nombre) ||
               request.solicitanteUid!==requesterUid){
              reason='El reingreso no corresponde a un participante desconectado y autorizado.';return;
            }
            data.jugadores[newUid]={...old,uid:newUid,nombre:old.nombre,conectado:true,reingresoBloqueado:false};
            delete data.jugadores[newUid].salioEn;
            delete data.jugadores[newUid].desconectadoEn;
            delete data.jugadores[oldUid];
            // La propiedad de la plaza y del nombre debe migrarse en la MISMA
            // transacción que las cartas: otro jugador no puede reclamarla entre pasos.
            const seat=old.slot && data.asientos?.[String(old.slot)];
            if(seat?.uid===oldUid)seat.uid=newUid;
            const nameReservation=data.nombresReservados?.[Core.nameKey(old.nombre||request.nombre)];
            if(nameReservation?.uid===oldUid)nameReservation.uid=newUid;
            if(data.juego)migratePlayerState(data.juego,oldUid,newUid);
          }else if(data.jugadores?.[oldUid]){data.jugadores[oldUid].conectado=true;delete data.jugadores[oldUid].salioEn;}
          request.estado='aceptada';
          if(data.juego)addHistoryEntry(data.juego,`${request.nombre} ha vuelto a entrar en la partida.`,'effect');
        } else {
          if(data.jugadores?.[oldUid]){
            data.jugadores[oldUid].reingresoBloqueado=true;data.jugadores[oldUid].conectado=false;
            if(data.juego?.manos)data.juego.manos[oldUid]=[];
          }
          const g=data.juego;
          if(g&&g.turnoUid===oldUid){
            const alive=Object.values(data.jugadores||{}).filter(p=>p.uid!==oldUid&&(g.manos?.[p.uid]||[]).length);
            if(alive.length){g.turnoUid=alive[0].uid;g.cartaRobada=false;g.cartaJugada=false;
              if(g.temporizadorActivo){g.tiempoRestanteMs=Core.turnDurationMs(g.duracionTurnoMs);g.turnoStartedAt=serverNow();}
              Core.beginTurn(g);
            }
          }
          if(g)addHistoryEntry(g,`${request.nombre} ha sido eliminado por el anfitrión.`,'warning');
          request.estado='rechazada';
        }
        request.resueltaEn=serverNow();
        if(data.juego)data.juego.version=Number(data.juego.version||0)+1;
        return cleanFirebaseValue(data);
      },undefined,false);
      if(!result.committed && isGameContextCurrent(context))throw new Error(reason||'El estado de la sala ha cambiado.');
    }catch(e){if(isGameContextCurrent(context))fail('No se pudo resolver el reingreso',e);}
  }
  async function toggleReentry() {
    const context=captureGameContext();
    try {
      if(!isGameContextCurrent(context)||room?.creadorUid!==context.uid)return;
      const ref=db.ref(`salas/${context.code}`),snap=await ref.once('value'),data=snap.val();
      if(!isGameContextCurrent(context))return;
      if(!data||data.creadorUid!==context.uid)throw new Error('Solo el anfitrión puede cambiar esta opción.');
      const result=await ref.child('reingresoAbierto').transaction(previous=>
        isGameContextCurrent(context)?previous===false:undefined,undefined,false);
      if(!result.committed){if(isGameContextCurrent(context))throw new Error('La sala ha cambiado.');return;}
      if(isGameContextCurrent(context))say(result.snapshot.val()?'Se han abierto los reingresos.':'Se han cerrado los reingresos.');
    }catch(e){if(isGameContextCurrent(context))fail('No se pudo cambiar el acceso de reingreso',e);}
  }
  function roomInviteUrl() {
    // Solo se invita a la sala activa: no copiar el texto de un panel
    // vacío ni reutilizar códigos de salas abandonadas.
    const code=String(currentCode||room?.codigo||'').toUpperCase();
    if(!/^[A-HJ-NP-Z2-9]{6}$/.test(code))
      throw new Error('No hay una sala válida para invitar jugadores.');
    const url=new URL(window.location.pathname,window.location.origin);
    url.searchParams.set('sala',code);
    return url.href;
  }
  async function invitePlayers(){
    const button=$('btn-invitar-jugadores');
    if(button?.disabled)return;
    try{
      const url=roomInviteUrl();
      if(button)button.disabled=true;
      try{
        await navigator.clipboard.writeText(url);
        say('Enlace completo copiado. Compártelo con tus amigos: solo tendrán que escribir su nombre.');
      }catch(error){
        // El portapapeles puede estar deshabilitado por permisos del navegador.
        // No afirmar que se copió cuando hubo un error real.
        window.prompt('Copia este enlace para invitar a tus amigos:',url);
        say('El navegador no permitió copiar automáticamente. Selecciona y copia el enlace mostrado.');
      }
    }catch(error){fail('No se pudo preparar la invitación',error);}
    finally{if(button)button.disabled=false;}
  }

  function showHandCardActions(index) {
    const game=room?.juego, mine=(game?.manos||{})[user?.uid]||[], card=mine[index];
    if(!card)return;
    selectedCard=index;showCardDetails(card);
    const content=$('contenido-modal-carta');content.querySelector('.card-actions')?.remove();
    const actions=document.createElement('div');actions.className='card-actions';
    const play=document.createElement('button');play.className='primary full';
    const forced=Core.mandatoryDiscardId(mine);
    const playable=Core.canPlayCard(mine,index);
    play.textContent=playable?'Jugar esta carta':'Debes descartar Elowen (7)';
    play.disabled=!playable;
    if(forced&&!playable){
      const hint=document.createElement('p');hint.className='help';
      hint.textContent='Al conservar un 5 o un 6, Elowen debe descartarse obligatoriamente.';
      actions.appendChild(hint);
    }
    play.addEventListener('click',()=>{ if(playCardBusy||endTurnBusy||!playable)return; $('modal-carta').classList.add('hidden'); playCard(index); });actions.appendChild(play);
    const other=document.createElement('button');other.className='secondary full';other.textContent='Ver la otra carta';other.disabled=mine.length<2;
    other.addEventListener('click',()=>showHandCardActions(index===0?1:0));actions.appendChild(other);
    content.appendChild(actions);
  }
  let lastCounterKey='';
  function renderRoundCardCounter(game) {
    const root=$('contador-cartas-ronda');if(!root)return;
    const playerCount=playersOf().length;
    const counts={};Core.cardsForPlayers(playerCount).forEach(id=>{const value=Number(id[0]);counts[value]=(counts[value]||0)+1;});
    const played={};(game.jugadas||[]).filter(x=>x.esJugada===true).forEach(x=>{const value=Number(x.carta?.value??String(x.carta?.id||'')[0]);if(Number.isFinite(value))played[value]=(played[value]||0)+1;});
    const counterKey=JSON.stringify({playerCount,counts,played});
    if(counterKey===lastCounterKey)return;
    lastCounterKey=counterKey;root.replaceChildren();
    root.classList.toggle('two-player',playerCount===2);
    for(let value=0;value<=9;value++){
      if(!counts[value])continue; // No mostrar valores que no existen en el mazo de dos jugadores.
      const item=document.createElement('div');item.className='round-counter-item';
      const label=document.createElement('strong');label.textContent=String(value);item.appendChild(label);
      const count=document.createElement('span');count.textContent=`${played[value]||0}/${counts[value]||0}`;item.appendChild(count);root.appendChild(item);
    }
  }
  function renderGame() {
    if(!room) return;
    showScreen('pantalla-juego');
    const game=room.juego||{};
    const expired=Core.expired(room.creadaEn,serverNow());
    const offline=temporarilyOffline();
    updateTimerUI(game);renderFinalRanking(game);renderReentryControls();renderZevranReaction(game);renderHostTakeover();
    const currentPlayer=room.jugadores?.[game.turnoUid];
    $('panel-mi-mano')?.classList.toggle('is-my-turn',
      game.estado==='jugando' && game.turnoUid===user?.uid && !expired);
    const turnLabel=$('indicador-turno');if(turnLabel)turnLabel.textContent=game.estado==='finalizada'?'Partida finalizada':(game.turnoUid===user?.uid?'TU TURNO':`Turno de ${currentPlayer?.nombre||'otro jugador'}`);
    $('numero-ronda').textContent=game.ronda||1;
    $('cartas-restantes').textContent=(game.mazo||[]).length;
    $('objetivo-puntos').textContent=game.objetivoPuntos||room.puntosObjetivo||5;
    renderRoundCardCounter(game);
    // Presencia, estadísticas y mensajes llegan muy a menudo. Evitar recrear
    // cada carta de los rivales y sus enlaces si nada visual ha cambiado.
    const playersRenderKey=JSON.stringify([currentCode,room.numeroPartida,game.ronda,
      room.jugadores,game.turnoUid,game.puntos,game.protegidos,game.apuestasTheon,
      Object.fromEntries(Object.entries(game.manos||{}).map(([uid,cards])=>[uid,(cards||[]).length])),game.jugadas]);
    if(playersRenderKey!==lastPlayersRenderKey){
    lastPlayersRenderKey=playersRenderKey;
    const zone=$('zona-jugadores');zone.replaceChildren();
    playersOf().forEach(p=>{
      const tile=document.createElement('div');tile.className='player-tile'+(p.uid===game.turnoUid?' active':'')+((game.protegidos||{})[p.uid]?' protected':'')+(p.conectado===false?' player-offline':'');
      const head=document.createElement('div');head.className='player-head';const nameWrap=document.createElement('div');nameWrap.className='player-name-wrap';const n=document.createElement('strong');n.textContent=p.nombre||'Jugador';const dead=(game.manos?.[p.uid]||[]).length===0;if(dead){n.classList.add('player-dead-name');n.title='Eliminado durante esta ronda';}nameWrap.appendChild(n);if((game.protegidos||{})[p.uid]){const prot=document.createElement('span');prot.className='protection-label';prot.textContent='PROTEGIDO';nameWrap.appendChild(prot);}if((game.apuestasTheon||{})[p.uid]){const drop=document.createElement('span');drop.className='teardrop';drop.textContent='💧';drop.title='Si este jugador gana la ronda, el jugador que jugó la carta 0 obtiene un punto adicional.';nameWrap.appendChild(drop);}head.appendChild(nameWrap);const badge=document.createElement('span');badge.className='pill';badge.textContent=p.conectado===false?'DESCONECTADO':p.uid===game.turnoUid?'EN TURNO':'EN MESA';head.appendChild(badge);tile.appendChild(head);
      const score=document.createElement('span');score.className='player-score';score.textContent=`Puntuación: ${(game.puntos||{})[p.uid]||0} / ${room.puntosObjetivo||5}`;tile.appendChild(score);
      const stack=document.createElement('div');stack.className='player-played';const title=document.createElement('span');title.className='played-title';title.textContent='Cartas jugadas';stack.appendChild(title);
      const cards=(game.jugadas||[]).filter(x=>x.uid===p.uid);
      if(!cards.length){const empty=document.createElement('small');empty.className='muted';empty.textContent='Todavía no ha jugado cartas.';stack.appendChild(empty);}
      cards.forEach(x=>{const visual=makeCardVisual(x.carta||{},true);visual.classList.add('played-card-clickable');visual.tabIndex=0;visual.setAttribute('role','button');visual.title='Ver qué ocurrió al jugar esta carta';visual.addEventListener('click',()=>showPlayedDetails(x));visual.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();showPlayedDetails(x);}});if(x.cartaVista && x.uid!==user?.uid){/* no revelar la carta vista a otros jugadores */}stack.appendChild(visual);});tile.appendChild(stack);zone.appendChild(tile);
    });
    }
    // Las notificaciones de presencia y estadísticas no deben destruir los botones
    // de la mano mientras el usuario mantiene el foco o está pulsando uno.
    const hand=$('mi-mano'),mine=(game.manos||{})[user?.uid]||[];
    const handKey=JSON.stringify([currentCode,room.numeroPartida,game.ronda,user?.uid,game.turnoUid,game.cartaRobada,game.cartaJugada,game.estado,expired,offline,selectedCard,mine]);
    if(handKey!==lastHandKey){
      lastHandKey=handKey;hand.replaceChildren();
      mine.forEach((card,index)=>{const b=makeCardVisual(card,false);b.disabled=false; b.title=game.turnoUid===user?.uid&&game.cartaRobada&&!game.cartaJugada?'Consultar y jugar esta carta':'Consultar esta carta';b.classList.toggle('selected',selectedCard===index);b.addEventListener('click',()=>{if(!expired&&!offline&&game.turnoUid===user?.uid&&game.cartaRobada&&!game.cartaJugada){showHandCardActions(index);}else showCardDetails(card);});hand.appendChild(b);});
    }
    const playedKey=JSON.stringify([currentCode,room.numeroPartida,game.ronda,(game.jugadas||[]).slice(-8)]);
    if(playedKey!==lastPlayedCardsKey){
      lastPlayedCardsKey=playedKey;
      const played=$('cartas-jugadas');played.replaceChildren();
      (game.jugadas||[]).slice().reverse().slice(0,8).forEach(x=>{
        const item=document.createElement('span');item.className='pill';
        item.textContent=`${x.nombre}: ${(x.carta||{}).name||'Carta'} (${(x.carta||{}).value??'—'})`;
        played.appendChild(item);
      });
    }
    renderHistory(game);
    if(game.reaccionZevran){$('evento-visual')?.classList.add('hidden');lastVisualEvent=game.eventoVisual?.id;}
    else if(game.estado!=='finalizada')showSharedEvent(game);
    const myTurn=game.turnoUid===user?.uid&&!game.partidaPausada&&!expired&&!offline;
    // Compatibilidad: las salas iniciadas antes de v1.16 pueden tener aún
    // un turno pendiente de robo. Se repara una sola vez por transacción.
    if(myTurn&&!game.cartaRobada&&!game.cartaJugada&&!game.reaccionZevran&&
       (game.mazo||[]).length>0&&!autoDrawInFlight){
      autoDrawInFlight=true;
      queueMicrotask(()=>drawCard().finally(()=>{autoDrawInFlight=false;}));
    }
    const actionTitle=$('estado-barra'),actionDetail=$('detalle-barra');
    if(actionTitle&&actionDetail){
      if(game.estado==='finalizada'){actionTitle.textContent='Partida terminada';actionDetail.textContent='Consulta el resultado o solicita revancha.';}
      else if(expired){actionTitle.textContent='Sala caducada';actionDetail.textContent='Ha cumplido 48 horas. La limpieza se realizará al recuperar la conexión.';}
      else if(offline){actionTitle.textContent='Sin conexión';actionDetail.textContent='Se han bloqueado las acciones para no repetir jugadas. Esperando reconexión.';}
      else if(game.reaccionZevran){actionTitle.textContent='Reacción de Zevran';actionDetail.textContent=game.reaccionZevran.defensorUid===user?.uid?'Elige a quién redirigir el ataque.':'El defensor debe decidir la redirección.';}
      else if(game.partidaPausada){actionTitle.textContent='Partida pausada';actionDetail.textContent='Espera a que el anfitrión reanude.';}
      else if(!myTurn){actionTitle.textContent='Esperando turno';actionDetail.textContent=`Ahora juega ${currentPlayer?.nombre||'otro jugador'}.`;}
      else if(!game.cartaRobada){actionTitle.textContent='Preparando tu turno';actionDetail.textContent='La segunda carta se roba automáticamente.';}
      else if(!game.cartaJugada){
        actionTitle.textContent='¡Te toca jugar!';
        actionDetail.textContent=Core.mandatoryDiscardId(mine)
          ?'Debes descartar Elowen (7) porque tienes una carta de valor 5 o 6.'
          :'Ya tienes dos cartas. Selecciona una para jugarla.';
      }
      else{actionTitle.textContent='Jugada confirmada';actionDetail.textContent='Pasando automáticamente al siguiente jugador…';}
    }
    $('mensaje-turno').textContent=game.estado==='finalizada'?(game.eventoVisual?.texto||'La partida ha terminado.'):(myTurn?(game.cartaRobada?'Elige una carta para consultar su efecto y jugarla.':'Recibiendo automáticamente tu segunda carta…'):'Esperando el turno de otro jugador.');
    if(game.partidaPausada)$('mensaje-turno').textContent='Partida pausada por un jugador.';
  }
  let lastVisualEvent=null, visualTimer=null;
  function showSharedEvent(game) {
    const ev=game.eventoVisual;if(!ev||ev.id===lastVisualEvent)return;
    lastVisualEvent=ev.id;
    const root=$('evento-visual');if(!root)return;
    root.replaceChildren();root.className='event-overlay';
    const close=document.createElement('button');close.className='event-close';close.textContent='×';close.setAttribute('aria-label','Cerrar aviso');close.onclick=()=>root.classList.add('hidden');root.appendChild(close);
    const title=document.createElement('h2');
    title.textContent=ev.tipo==='ronda'?'Resolución de la jugada y fin de ronda':ev.tipo==='comparacion'?'Resolución de la comparación':ev.tipo==='ataque'?'Resolución del ataque':'Resolución de la carta';
    root.appendChild(title);
    if(ev.jugadorNombre){const actor=document.createElement('p');actor.className='event-actor';actor.textContent=`Jugador que ha jugado: ${ev.jugadorNombre}`;root.appendChild(actor);}
    if(ev.carta){const label=document.createElement('h3');label.textContent='Carta jugada';root.appendChild(label);root.appendChild(makeCardVisual(ev.carta,true));}
    if(ev.objetivoNombre){const target=document.createElement('p');target.textContent=`Jugador objetivo: ${ev.objetivoNombre}`;root.appendChild(target);}
    const canSeeComparison=ev.comparacionActorUid===user?.uid||ev.comparacionObjetivoUid===user?.uid;
    if(canSeeComparison&&(ev.cartaComparadaActor||ev.carta2)){const label=document.createElement('h3');label.textContent='Cartas comparadas (solo visibles para los dos jugadores implicados)';root.appendChild(label);if(ev.cartaComparadaActor)root.appendChild(makeCardVisual(ev.cartaComparadaActor,true));if(ev.carta2)root.appendChild(makeCardVisual(ev.carta2,true));}
    if(ev.cartaDescartada){const label=document.createElement('h3');label.textContent='Carta descartada por el efecto';root.appendChild(label);root.appendChild(makeCardVisual(ev.cartaDescartada,true));}
    if(ev.cartaRevelada){const label=document.createElement('h3');label.textContent='Carta revelada a todos';root.appendChild(label);root.appendChild(makeCardVisual(ev.cartaRevelada,true));}
    if(ev.numeroElegido!==undefined){const guess=document.createElement('p');guess.textContent=`Valor adivinado: ${ev.numeroElegido} · ${ev.acierto?'¡Acierto!':'Fallo'}`;root.appendChild(guess);}
    const text=document.createElement('p');text.className='event-resolution';text.textContent=ev.texto||'La carta se ha jugado.';root.appendChild(text);
    // La carta quemada va inmediatamente encima de la puntuación, no al principio del aviso.
    if(ev.cartaQuemada){const label=document.createElement('h3');label.textContent='Carta quemada al inicio de la ronda';root.appendChild(label);root.appendChild(makeCardVisual(ev.cartaQuemada,true));}
    if(ev.puntuaciones){const label=document.createElement('h3');label.textContent='Puntuación actual';root.appendChild(label);const list=document.createElement('ul');Object.entries(ev.puntuaciones).forEach(([uid,pts])=>{const li=document.createElement('li');li.textContent=`${(room?.jugadores?.[uid]?.nombre)||'Jugador'}: ${pts} puntos`;list.appendChild(li);});root.appendChild(list);}
    const done=document.createElement('button');done.className='primary full';done.textContent='Cerrar';done.onclick=()=>root.classList.add('hidden');root.appendChild(done);
    root.classList.remove('hidden');root.classList.add('event-pop');clearTimeout(visualTimer);
  }
  // Plazas únicas por transacción: dos usuarios no pueden reservar el mismo asiento.
  // Las salas antiguas, sin `asientos`, mantienen el protocolo heredado.
  async function reserveSeat(ref,data,uid){
    if(!data.asientos)return null;
    const seats=(await ref.child('asientos').once('value')).val()||{};
    const existing=Object.entries(seats).find(([,entry])=>entry?.uid===uid);
    if(existing)return existing[0];
    for(let i=2;i<=Number(data.maxJugadores||0);i++){
      const slot=String(i),candidate=ref.child(`asientos/${slot}`);
      let claim;
      const orphanCutoff=serverNow()-180000;
      try {
        claim=await candidate.transaction(value=>{
          if(value===null)return {uid,creadaEn:firebase.database.ServerValue.TIMESTAMP};
          // Solo recuperar una reserva sin jugador y que lleve >= 3 minutos.
          // Las reglas comprueban EN EL SERVIDOR que el dueño original siga
          // sin tener ficha: una lectura antigua del cliente no es suficiente.
          const reservedBy=String(value?.uid||'');
          if(reservedBy!==uid && Number(value?.creadaEn||0)>0 &&
             Number(value.creadaEn)<=orphanCutoff && !data.jugadores?.[reservedBy])
            return {uid,creadaEn:firebase.database.ServerValue.TIMESTAMP};
          return;
        },undefined,false);
      }
      catch(error){
        if(permissionDenied(error)){
          // Reglas anteriores: no existe aún autorización para la reserva
          // atómica. No romper el acceso de v1.05; conservar el control heredado.
          console.warn('La reserva de plazas requiere reglas Firebase v1.07; modo de compatibilidad sin aforo atómico.',error);
          return null;
        }
        throw error;
      }
      if(claim.committed)return slot;
    }
    throw new Error('La sala está completa. Otro jugador ha reservado la última plaza.');
  }
  async function releaseSeat(ref,slot,uid){
    if(!slot)return;
    await ref.child(`asientos/${slot}`).transaction(value=>value?.uid===uid?null:undefined,undefined,false);
  }
  // En las salas nuevas, cada nombre se reserva en una única ruta mediante
  // transacción. Dos incorporaciones simultáneas no pueden reclamar el mismo
  // nombre. Las salas heredadas conservan el control anterior por compatibilidad.
  async function reservePlayerName(ref,data,name,uid){
    if(!data.nombresReservados)return null;
    const key=Core.nameKey(name), target=ref.child(`nombresReservados/${key}`);
    const cutoff=serverNow()-180000;
    try{
      const claimed=await target.transaction(old=>{
        if(old?.uid===uid)return old;
        if(old && !(Number(old.creadaEn||0)>0 && Number(old.creadaEn)<=cutoff && !data.jugadores?.[old.uid]))return;
        return {uid,creadaEn:firebase.database.ServerValue.TIMESTAMP};
      },undefined,false);
      if(!claimed.committed)throw new Error('Ese nombre acaba de ser elegido por otro jugador. Elige otro.');
      return key;
    }catch(error){
      if(!permissionDenied(error))throw error;
      // Una base sin reglas actualizadas no debe impedir unirse. Aquí no se
      // afirma que se garantice la unicidad ante dos entradas simultáneas.
      console.warn('Reserva atómica de nombre no autorizada; comprobación heredada.',error);
      return null;
    }
  }
  async function releasePlayerName(ref,name,uid){
    if(!name)return;
    await ref.child(`nombresReservados/${Core.nameKey(name)}`).transaction(old=>old?.uid===uid?null:undefined,undefined,false);
  }
  async function createRoom(options={}) {
    if(busy)return null;
    const publicMode=isPublicMode(options.mode)?options.mode:null;
    cancelPendingReentry(true);
    // Evita que una restauración automática pendiente secuestre la pantalla.
    ++autoResumeEpoch;
    busy=true;say('');creationError('');$('btn-generar-partida').disabled=true;
    let stage='validar datos',createdCode=null;
    try {
      const name=Core.safeName(publicMode?options.name:$('nombre-creador').value);
      const target=publicMode?5:Number($('puntos-objetivo').value);
      const timerOption=publicMode?'60':($('temporizador-activo')?.value||'no');
      const timerOn=timerOption!=='no';
      const turnDuration=Core.turnDurationMs(timerOption==='60'?60000:120000);
      if(!['no','60','120'].includes(timerOption))throw new Error('Elige un temporizador válido.');
      if(!Number.isInteger(target)||target<1||target>20)throw new Error('El objetivo debe estar entre 1 y 20 puntos.');
      stage='autenticación anónima';
      await ensureUser();
      stage='comprobación de límites';
      await checkCreationLimits();
      // ÚNICA operación imprescindible para crear: transacción en la sala.
      // La transacción requiere que Firebase permita leer y escribir
      // /salas/CODIGO. Nunca se cambia por set() a ciegas: evita colisiones.
      for(let i=0;i<(options.candidateCode?1:10)&&!createdCode;i++) {
        const candidate=options.candidateCode||randomCode(),ref=db.ref(`salas/${candidate}`);
        const data={codigo:candidate,creadorUid:user.uid,versionCreacion:'1.21',tipoSala:publicMode||'privada',numeroPartida:1,maxJugadores:publicMode==='duelo'?2:Core.MAX_PLAYERS,puntosObjetivo:target,temporizadorActivo:timerOn,duracionTurnoMs:turnDuration,reingresoAbierto:true,estado:'esperando',creadaEn:firebase.database.ServerValue.TIMESTAMP,asientos:{'1':{uid:user.uid,creadaEn:firebase.database.ServerValue.TIMESTAMP}},nombresReservados:{[Core.nameKey(name)]:{uid:user.uid,creadaEn:firebase.database.ServerValue.TIMESTAMP}},jugadores:{[user.uid]:{uid:user.uid,nombre:name,conectado:true,slot:'1',unidoEn:firebase.database.ServerValue.TIMESTAMP}}};
        stage=`transacción en /salas/${candidate}`;
        const claim=await ref.transaction(previous=>previous===null?data:undefined,undefined,false);
        if(claim.committed)createdCode=candidate;
      }
      if(!createdCode){
        if(publicMode)return null;
        throw new Error('No se pudo crear un código de sala único.');
      }
      if(publicMode&&typeof options.stillCurrent==='function'&&!options.stillCurrent()){
        await db.ref(`salas/${createdCode}/estado`).set('cerrada')
          .catch(e=>console.warn('Sala pública cancelada pendiente de cierre',e));
        return null;
      }
      markSuccessfulCreation();
      stage='mostrar sala';
      listen(createdCode);say('');
      // Registrar estadísticas/índices DESPUÉS de crear y mostrar la sala.
      // Evita reproducir el bloqueo de v1.02 cuando falta una regla auxiliar.
      recordSuccessfulCreation(createdCode).catch(e=>console.warn('NEXUS: error en los índices secundarios',e));
      return createdCode;
    }catch(e){
      console.error('NEXUS: error al crear sala',stage,e?.code||'',e?.message||e);
      if(publicMode){
        if(createdCode){
          await db.ref(`salas/${createdCode}/estado`).set('cerrada')
            .catch(error=>console.warn('Cierre de sala pública incompleta pendiente',error));
        }
        const status=$('estado-emparejamiento');
        if(status)status.textContent='No hemos podido abrir una sala. Comprueba tu conexión e inténtalo otra vez.';
        return null;
      }
      if(createdCode){
        // La sala ya está creada; no afirmar lo contrario ni intentar crear otra.
        say(`La sala ${createdCode} se ha creado, pero no se pudo abrir. Recarga la página y utiliza ese código.`);
      }else if(permissionDenied(e)){
        const message='No se ha podido crear la sala. Vuelve a intentarlo en unos instantes.';
        say(message);creationError(message);
      }else if(String(e?.code||'')==='auth/operation-not-allowed'){
        const message='No se ha podido conectar. Cierra y vuelve a abrir la aplicación.';
        say(message);creationError(message);
      }else{
        fail('Error al crear la sala',e);
        creationError(String(e?.message||'No se ha podido crear la sala. Comprueba la conexión.'));
      }
    }finally{busy=false;$('btn-generar-partida').disabled=false;}
    return null;
  }
  async function joinRoom(options={}) {
    if(busy){if(!options.quiet)say('Hay otra operación en curso. Termina la acción anterior antes de entrar a una sala.');return false;}
    cancelPendingReentry(true);
    ++autoResumeEpoch;
    const joinEpoch=autoResumeEpoch;
    busy=true;say('');$('btn-unirse').disabled=true;
    const code=String(options.code??$('codigo-partida').value).trim().toUpperCase();
    let joinStage='comprobar el nombre y el código';
    try {
      const name=Core.safeName(options.name??$('nombre-jugador').value);
      if(!/^[A-HJ-NP-Z2-9]{6}$/.test(code))throw new Error('El código debe tener 6 caracteres válidos.');
      joinStage='autenticación de Firebase';
      await ensureUser();
      joinStage='lectura de la sala';
      const ref=db.ref(`salas/${code}`);
      let data;
      try { data=(await ref.once('value')).val(); }
      catch(e) {
        if(!permissionDenied(e))throw e;
        // Para reingresar se consulta solo la ficha pública, NO las manos ni el mazo.
        const paths=['estado','creadaEn','creadorUid','maxJugadores','reingresoAbierto','jugadores'];
        const values=await Promise.all(paths.map(path=>ref.child(path).once('value').then(s=>s.val())));
        data=Object.fromEntries(paths.map((path,i)=>[path,values[i]]));
        if(!data.estado)throw new Error('No existe la sala o no tienes acceso.');
      }
      if(!data)throw new Error('No existe una sala con ese código.');
      if(options.mode&&!Core.publicCanJoin(data,options.mode,serverNow()))
        throw new Error('La sala pública ya está llena, cerrada o ha comenzado.');
      if(Core.expired(data.creadaEn,serverNow())){await deleteRoomIfEligible(code,data);throw new Error('La sala ha caducado a las 48 horas.');}
      const existing=data.jugadores||{};
      // El inicio anónimo se comparte entre pestañas del mismo perfil de navegador.
      // No permitir que otro nombre entre con el UID de quien creó la sala:
      // parecía una segunda incorporación, pero no agregaba ningún jugador.
      if(existing[user.uid] && !samePlayerName(existing[user.uid].nombre,name)){
        throw new Error(`Este navegador ya participa en la sala como "${existing[user.uid].nombre}". Para añadir otro jugador usa otro dispositivo, otro navegador o una ventana de incógnito.`);
      }
      if(data.estado==='jugando') {
        if(data.juego?.estado==='finalizada'&&!Core.rematchOpen(data,serverNow()))throw new Error('La sala ya ha terminado.');
        const same=existing[user.uid];
        if(same){if(same.reingresoBloqueado)throw new Error('El anfitrión ha bloqueado tu reingreso a esta partida.');await ref.child(`jugadores/${user.uid}`).update({conectado:true,salioEn:null});listen(code);return;}
        if(data.juego?.estado==='finalizada')throw new Error('Solo los participantes de la partida pueden solicitar revancha.');
        if(!data.reingresoAbierto)throw new Error('El anfitrión ha cerrado los reingresos.');
        const previous=Object.values(existing).find(p=>samePlayerName(p.nombre,name));
        if(!previous)throw new Error('Para reingresar utiliza el mismo nombre de la partida.');
        if(previous.reingresoBloqueado)throw new Error('El anfitrión ha bloqueado este jugador.');
        if(previous.conectado)throw new Error('Ese jugador continúa conectado.');
        if(previous.uid===data.creadorUid)throw new Error('El anfitrión debe recuperar su sesión original en el mismo navegador; no se permite apropiarse de ella por nombre.');
        const requestId=Core.code()+String(serverNow());
        await ref.child(`solicitudesReingreso/${user.uid}`).set({solicitanteUid:user.uid,objetivoUid:previous.uid,nombre:name,estado:'pendiente',requestId,solicitadaEn:firebase.database.ServerValue.TIMESTAMP});
        const reqRef=ref.child(`solicitudesReingreso/${user.uid}`);
        const requesterUid=user.uid;
        const sameRequest=()=>autoResumeEpoch===joinEpoch && user?.uid===requesterUid &&
          (!currentCode||currentCode===code);
        const onAnswer=async answer=>{
          if(!sameRequest()){cancelPendingReentry();return;}
          const val=answer.val();if(!val)return;
          if(val.estado==='aceptada'){
            cancelPendingReentry();
            // La limpieza del registro es secundaria: no bloquea la entrada.
            await reqRef.remove().catch(e=>console.warn('No se pudo retirar la solicitud resuelta',e));
            if(!sameRequest())return;
            listen(code);say('El anfitrión ha aceptado tu reingreso.');
          } else if(val.estado==='rechazada'){
            cancelPendingReentry();
            if(sameRequest())say('El anfitrión ha rechazado tu reingreso.');
          }
        };
        pendingReentry={ref:reqRef,callback:onAnswer,requestId};
        reqRef.on('value',onAnswer);say('Solicitud enviada al anfitrión.');return;
      }
      if(data.estado!=='esperando')throw new Error('La sala ya no está disponible.');
      if(!existing[user.uid] && Object.keys(existing).length>=Number(data.maxJugadores))throw new Error('La sala está completa.');
      if(!existing[user.uid] && Object.values(existing).some(p=>samePlayerName(p.nombre,name)))
        throw new Error('Ese nombre ya está utilizado en la sala. Elige otro para evitar confusiones.');
      if(!existing[user.uid]){
        joinStage='reserva de una plaza';
        const slot=await reserveSeat(ref,data,user.uid);
        let nameReservation=null;
        try{
          joinStage='reserva del nombre';
          nameReservation=await reservePlayerName(ref,data,name,user.uid);
          // Revalidar contra el servidor tras reservar, por si un usuario de
          // una versión heredada entró durante la operación anterior.
          const live=(await ref.child('jugadores').once('value')).val()||{};
          if(Object.entries(live).some(([otherUid,p])=>otherUid!==user.uid && samePlayerName(p.nombre,name)))
            throw new Error('Ese nombre ya está utilizado en la sala.');
          joinStage='registro del nuevo jugador';
          await ref.child(`jugadores/${user.uid}`).set({uid:user.uid,nombre:name,conectado:true,slot,unidoEn:firebase.database.ServerValue.TIMESTAMP});
        }catch(error){
          // Una escritura puede haberse confirmado en Firebase aunque la
          // conexión se corte antes de recibir su acuse. En ese caso NUNCA
          // liberar su asiento o nombre: crearíamos una plaza doble.
          let savedPlayer=null,readConfirmed=false;
          try{
            savedPlayer=(await ref.child(`jugadores/${user.uid}`).once('value')).val();
            readConfirmed=true;
          }catch(readError){
            console.warn('No se puede confirmar si el jugador llegó a guardarse; se conservan las reservas para su recuperación segura.',readError);
          }
          if(savedPlayer?.uid===user.uid){
            listen(code);
            if(!options.quiet)say('Te has unido correctamente a la partida.');
            return true;
          }
          if(readConfirmed){
            if(nameReservation)await releasePlayerName(ref,name,user.uid).catch(e=>console.warn('No se pudo liberar la reserva de nombre',e));
            await releaseSeat(ref,slot,user.uid).catch(e=>console.warn('No se pudo liberar la plaza reservada',e));
          }
          throw error;
        }
      }else {
        joinStage='reconexión de la sesión existente';
        await ref.child(`jugadores/${user.uid}/conectado`).set(true);
      }
      listen(code);
      if(existing[user.uid]&&!options.quiet)
        say('Has recuperado tu sesión anterior. Las pestañas normales del mismo navegador no cuentan como jugadores distintos.');
      return true;
    }catch(e){
      if(options.quiet){console.warn('NEXUS: sala pública descartada',code,joinStage,e?.message||e);return false;}
      if(permissionDenied(e)){
        console.error('NEXUS: permiso denegado al unirse', {paso:joinStage,codigo:code},e);
        say('No se ha podido entrar en la sala. Comprueba que sigue disponible y vuelve a intentarlo.');
      } else fail(`Error al unirse a la sala (${joinStage})`,e);
    }
    finally{busy=false;$('btn-unirse').disabled=false;}
    return false;
  }
  function openMatchmaking(mode){
    if(!isPublicMode(mode)||currentCode)return;
    ++matchmakingEpoch;++autoResumeEpoch;
    matchMode=mode;
    const duel=mode==='duelo';
    $('titulo-emparejamiento').textContent=duel?'Duelo aleatorio':'Partida rápida';
    $('explicacion-emparejamiento').textContent=duel
      ?'Encuentra un rival y comienza automáticamente un duelo 1 contra 1 con el mazo especial. Cada turno dura 1 minuto.'
      :'Se buscan entre 2 y 8 jugadores. Cuando entra el segundo comienza una cuenta atrás de 60 segundos. Cada turno dura 1 minuto.';
    let saved='';try{saved=localStorage.getItem('nexus.nombrePublico')||'';}catch(_){}
    $('nombre-emparejamiento').value=saved||$('nombre-creador')?.value||'';
    $('btn-buscar-emparejamiento').disabled=false;
    $('btn-buscar-emparejamiento').textContent=duel?'Buscar rival':'Buscar partida';
    $('estado-emparejamiento').textContent='';
    showScreen('pantalla-emparejamiento');
    $('nombre-emparejamiento').focus({preventScroll:true});
  }
  function cancelMatchmaking(){
    ++matchmakingEpoch;++autoResumeEpoch;
    matchMode=null;
    $('btn-buscar-emparejamiento').disabled=false;
    $('estado-emparejamiento').textContent='';
    showScreen('pantalla-inicio');
  }
  async function startMatchmaking(){
    const mode=matchMode,epoch=++matchmakingEpoch,button=$('btn-buscar-emparejamiento'),
      status=$('estado-emparejamiento');
    if(!isPublicMode(mode)||button.disabled)return;
    let name;
    try{name=Core.safeName($('nombre-emparejamiento').value);}
    catch(e){status.textContent=e.message;return;}
    try{localStorage.setItem('nexus.nombrePublico',name);}catch(_){}
    button.disabled=true;
    const stillCurrent=()=>epoch===matchmakingEpoch&&matchMode===mode;
    const tryJoin=async (code,found)=>{
      if(!stillCurrent()||!Core.publicCanJoin(found,mode,serverNow()))return false;
      status.textContent='Partida encontrada. Entrando…';
      return await joinRoom({code,name,mode,quiet:true});
    };
    try{
      status.textContent='Buscando otros jugadores…';
      await ensureUser();
      if(!stillCurrent())return;
      // Buscar directamente en los códigos compartidos de las últimas franjas.
      // Solo se accede a salas concretas, no se enumeran salas privadas.
      const candidates=Core.publicRoomCandidates(mode,serverNow());
      for(let offset=0;offset<candidates.length;offset+=8){
        if(!stillCurrent())return;
        const batch=candidates.slice(offset,offset+8);
        const found=await Promise.all(batch.map(async code=>{
          try{return {code,data:(await db.ref(`salas/${code}`).once('value')).val()};}
          catch(error){console.debug('Candidato público no disponible',code,error?.code||'');return {code,data:null};}
        }));
        for(const candidate of found){
          if(!stillCurrent())return;
          if(await tryJoin(candidate.code,candidate.data))return;
        }
      }
      if(!stillCurrent())return;
      status.textContent='Preparando una sala para recibir rivales…';
      // Una transacción decide quién es el anfitrión; los demás se unen.
      for(let lane=0;lane<Core.PUBLIC_LANES;lane++){
        if(!stillCurrent())return;
        const code=Core.publicRoomCode(mode,serverNow(),lane);
        let existing=null;
        try{existing=(await db.ref(`salas/${code}`).once('value')).val();}
        catch(e){console.debug('Plaza no accesible',code,e?.code||'');continue;}
        if(existing){
          if(await tryJoin(code,existing))return;
          continue;
        }
        const created=await createRoom({mode,name,candidateCode:code,stillCurrent});
        if(created){
          if(!stillCurrent()&&currentCode===created)leaveRoom();
          return;
        }
        if(!stillCurrent())return;
        // Si hubo dos solicitudes simultáneas, entrar en la ganadora.
        let winner=null;
        try{winner=(await db.ref(`salas/${code}`).once('value')).val();}
        catch(_){}
        if(await tryJoin(code,winner))return;
      }
      if(stillCurrent())status.textContent='No hay plazas disponibles en este momento. Vuelve a buscar partida.';
    }catch(error){
      if(!stillCurrent())return;
      console.error('NEXUS: búsqueda pública no completada',error);
      status.textContent='No hemos podido conectar con otros jugadores. Revisa la conexión y vuelve a intentarlo.';
    }finally{
      if(stillCurrent())button.disabled=false;
    }
  }
  async function startGame() {
    say('');
    const context=captureGameContext();
    try {
      if(temporarilyOffline())throw new Error('No hay conexión con Firebase. No se puede iniciar la partida.');
      await ensureUser();
      if(!isGameContextCurrent(context))return;
      const ref=db.ref(`salas/${context.code}`);let problem='';
      const result=await ref.transaction(data=>{
        problem='';
        if(!isGameContextCurrent(context))return;
        if(!data||data.creadorUid!==context.uid){problem='Solo el anfitrión puede comenzar.';return;}
        if(data.estado!=='esperando'||Core.expired(data.creadaEn,serverNow())){problem='La sala no está disponible.';return;}
        const players=Object.values(data.jugadores||{});
        if(players.length<2){problem='Se necesitan al menos dos jugadores conectados.';return;}
        if(players.length>Core.MAX_PLAYERS){problem='Máximo 8 jugadores por partida.';return;}
        if(!Core.canStartWithPlayers(data.jugadores)){problem='Hay jugadores desconectados. Deben volver o salir antes de empezar.';return;}
        if(isPublicMode(data.tipoSala)&&!Core.publicShouldStart(data,serverNow())){
          problem='La partida comenzará automáticamente cuando termine la espera.';return;
        }
        const deck=Core.shuffle(makeDeck(players.length)),burned=deck.pop(),hands={},scores={};
        players.forEach(player=>{hands[player.uid]=[deck.pop()];scores[player.uid]=0;});
        const first=players[Core.integerBelow(players.length)];
        const game={ronda:1,mazo:deck,manos:hands,puntos:scores,turnoUid:first.uid,cartaRobada:false,cartaJugada:false,jugadas:[],historial:[],eliminados:{},cartaQuemada:burned,temporizadorActivo:!!data.temporizadorActivo,duracionTurnoMs:Core.turnDurationMs(data.duracionTurnoMs),tiempoRestanteMs:Core.turnDurationMs(data.duracionTurnoMs),turnoStartedAt:serverNow(),partidaPausada:false,estado:'jugando',version:0};
        addHistoryEntry(game,`La partida comienza con ${players.length} jugadores. Empieza ${first.nombre||'el primer jugador'}.`);
        if(!Core.beginTurn(game))throw new Error('No se pudo repartir la segunda carta inicial.');
        data.estado='jugando';data.juego=game;return cleanFirebaseValue(data);
      },undefined,false);
      if(!result.committed && isGameContextCurrent(context))throw new Error(problem||'La partida ya ha comenzado.');
    }catch(e){
      if(isGameContextCurrent(context)){
        if(isPublicMode(room?.tipoSala))console.warn('Inicio automático pendiente',e);
        else fail('No se pudo iniciar la partida',e);
      }
    }
  }
  async function drawCard() {
    const actionContext=captureGameContext();
    try {
      if(temporarilyOffline())throw new Error('No hay conexión con Firebase. La carta no se ha robado.');
      const data=(await db.ref(`salas/${currentCode}`).once('value')).val(),g=data?.juego;
      if(!g||g.estado!=='jugando'||g.turnoUid!==user?.uid)throw new Error('No es tu turno.');
      if(Core.expired(data.creadaEn,serverNow()))throw new Error('La sala ha caducado.');
      if(g.partidaPausada)throw new Error('La partida está pausada.');
      const before=structuredClone(g);normalizeGameForAction(g,user.uid);
      if(g.cartaRobada||g.cartaJugada)throw new Error('Ya has robado en este turno.');
      if(!g.mazo.length)throw new Error('No quedan cartas en el mazo.');
      if(!g.manos[user.uid].length)throw new Error('Has sido eliminado de esta ronda.');
      const card=g.mazo.pop();g.manos[user.uid].push(card);g.cartaRobada=true;
      addHistoryEntry(g,`${data.jugadores?.[user.uid]?.nombre||'Un jugador'} roba una carta.`);
      await commitGame(before,g,latest=>latest.turnoUid===user.uid&&!latest.cartaRobada&&!latest.cartaJugada&&latest.estado==='jugando',actionContext);
    }catch(e){if(isGameContextCurrent(actionContext))fail('No se pudo robar carta',e);}
  }
  function eligibleTargets(g, data, actorUid, allowProtected=false, excludedUids=[]) {
    const excluded=new Set(excludedUids||[]);
    return Object.values(data.jugadores||{}).filter(p=>p.uid!==actorUid && !excluded.has(p.uid) && (g.manos?.[p.uid]||[]).length>0 && (allowProtected || !(g.protegidos||{})[p.uid]));
  }
  function chooseFromDropdown(title, options, placeholder='Selecciona una opción') {
    return new Promise(resolve=>{
      const modal=$('modal-carta'), content=$('contenido-modal-carta');
      if(!modal||!content){resolve(null);return;}
      content.replaceChildren();
      const h=document.createElement('h2');h.textContent=title;content.appendChild(h);
      const select=document.createElement('select');select.className='choice-select';select.setAttribute('aria-label',title);
      const empty=document.createElement('option');empty.value='';empty.textContent=placeholder;select.appendChild(empty);
      options.forEach(o=>{const opt=document.createElement('option');opt.value=String(o.value);opt.textContent=o.label;select.appendChild(opt);});
      content.appendChild(select);
      const row=document.createElement('div');row.className='button-row';
      const ok=document.createElement('button');ok.className='primary';ok.textContent='Confirmar';ok.disabled=true;select.addEventListener('change',()=>{ok.disabled=!select.value;});
      const cancel=document.createElement('button');cancel.className='secondary';cancel.textContent='Cancelar';
      let finished=false;
      const finish=value=>{
        if(finished)return;finished=true;pendingChoiceCancel=null;
        modal.classList.add('hidden');content.replaceChildren();resolve(value);
      };
      pendingChoiceCancel=()=>finish(null);
      ok.onclick=()=>finish(select.value===''?null:select.value);cancel.onclick=()=>finish(null);
      row.append(ok,cancel);content.appendChild(row);modal.classList.remove('hidden');queueMicrotask(()=>{if(!finished&&isOpenModal(modal))select.focus({preventScroll:true});});
    });
  }
  async function chooseTarget(g, data, actorUid, promptText='Elige el jugador objetivo', allowProtected=false, entry=null, excludedUids=[]) {
    const targets=eligibleTargets(g,data,actorUid,allowProtected,excludedUids);
    if(!targets.length) {
      if(entry) entry.noEligibleTargets=true;
      return null;
    }
    // Si solo existe un objetivo válido, se selecciona automáticamente.
    // Evita mostrar un selector innecesario en partidas de dos jugadores,
    // cuando quedan dos vivos o cuando la protección deja una única opción.
    if(targets.length===1) {
      if(entry) entry.noEligibleTargets=false;
      return targets[0];
    }
    const picked=await chooseFromDropdown(promptText,targets.map(p=>({value:p.uid,label:p.nombre||'Jugador'})),'Elige un jugador');
    if(entry) entry.noEligibleTargets=false;
    return picked?targets.find(p=>p.uid===picked)||null:null;
  }
  function announce(g, tipo, texto, extra={}) {
    g.eventoVisual={id:Date.now()+Math.random(),tipo,texto,...extra};
  }
  // La consulta privada usa su propio modal: no compite con la ficha de la carta
  // jugada ni con el aviso público de resolución. Solo se crea en el navegador
  // del jugador que ejecuta el efecto y no se guarda en Firebase.
  function showPrivatePeek(seenCards, fallbackName='Jugador') {
    const previousFocused=document.activeElement;
    const seen=Array.isArray(seenCards)?seenCards:[{target:{nombre:fallbackName},targetCard:seenCards}];
    if(!seen.length)return;
    let modal=document.getElementById('modal-mirada-privada');
    if(!modal){
      modal=document.createElement('div');modal.id='modal-mirada-privada';modal.className='private-peek-overlay';modal.setAttribute('role','dialog');modal.setAttribute('aria-modal','true');modal.setAttribute('aria-label','Consulta privada de cartas');
      document.body.appendChild(modal);
    }
    modal.replaceChildren();
    const panel=document.createElement('div');panel.className='private-peek-panel';
    const closeTop=document.createElement('button');closeTop.className='event-close';closeTop.type='button';closeTop.textContent='×';closeTop.setAttribute('aria-label','Cerrar consulta privada');closeTop.onclick=()=>modal.classList.add('hidden');panel.appendChild(closeTop);
    const title=document.createElement('h2');title.textContent='Consulta privada';panel.appendChild(title);
    const note=document.createElement('p');note.textContent='Estas cartas aparecen solo en tu pantalla. Cierra esta ventana cuando hayas terminado.';panel.appendChild(note);
    const list=document.createElement('div');list.className='private-peek-cards';
    seen.forEach(item=>{
      if(!item||!item.targetCard)return;
      const section=document.createElement('section');section.className='private-peek-item';
      const name=document.createElement('h3');name.textContent=`Carta de ${item.target?.nombre||fallbackName}`;section.appendChild(name);
      const visual=makeCardVisual(item.targetCard,false);visual.disabled=true;visual.classList.add('private-peek-card');section.appendChild(visual);list.appendChild(section);
    });
    panel.appendChild(list);
    const close=document.createElement('button');close.className='primary full';close.type='button';close.textContent='Cerrar';close.onclick=()=>modal.classList.add('hidden');panel.appendChild(close);
    modal.appendChild(panel);modal.classList.remove('hidden');
    // El diálogo se crea dinámicamente: el observador genérico no detecta
    // su primera apertura. Dar foco al cierre y recordar dónde devolverlo.
    queueMicrotask(()=>{
      if(isOpenModal(modal)){
        returnFocus.set(modal,previousFocused);
        activeModal=modal;
        closeTop.focus({preventScroll:true});
      }
    });
  }
  function showPlayedDetails(entry) {
    const modal=$('modal-carta'),content=$('contenido-modal-carta');if(!modal||!content)return;
    content.replaceChildren();const title=document.createElement('h2');title.textContent=`${entry.nombre||'Jugador'} jugó ${entry.carta?.name||`la carta ${entry.carta?.id||''}`}`;content.appendChild(title);
    const card=makeCardVisual(entry.carta||{},false);card.disabled=true;content.appendChild(card);
    const detail=document.createElement('p');detail.textContent=entry.resultado||'Carta jugada.';content.appendChild(detail);
    if(entry.cartaVista){if(entry.uid===user?.uid){const sub=document.createElement('p');sub.textContent=`Carta que viste de ${entry.objetivoNombre||'tu objetivo'}:`;content.appendChild(sub);content.appendChild(makeCardVisual(entry.cartaVista,false));}else{const sub=document.createElement('p');sub.textContent='Carta del objetivo: oculta (solo la puede volver a ver quien jugó la carta).';content.appendChild(sub);const blank=document.createElement('div');blank.className='hidden-card-placeholder';blank.textContent='CARTA OCULTA';content.appendChild(blank);}}
    modal.classList.remove('hidden');
  }
  function eliminateOrSave(g, data, uid, cause, entry) {
    const hand=g.manos?.[uid]||[]; const held=hand[0];
    if(!held) return {saved:false, message:`${data.jugadores?.[uid]?.nombre||'El jugador'} ya estaba eliminado.`};
    if(String(held.id)==="02" || String(held.id)==="18") {
      const discarded=hand.shift();
      if(!Array.isArray(g.jugadas))g.jugadas=[];
      g.jugadas.push({uid,nombre:data.jugadores?.[uid]?.nombre||'Jugador',carta:discarded,esDescarte:true,resultado:`Descartó ${discarded.name} y se salvó del efecto: ${cause}.`});
      const replacement=(g.mazo||[]).pop();g.manos[uid]=replacement?[replacement]:[];
      return {saved:!!replacement,message:replacement?`${data.jugadores?.[uid]?.nombre||'El jugador'} descarta ${discarded.name}, roba otra carta y no muere.`:`${data.jugadores?.[uid]?.nombre||'El jugador'} descarta ${discarded.name}, pero no quedan cartas para reponer su mano y queda fuera de esta ronda.`};
    }
    if(!Array.isArray(g.jugadas))g.jugadas=[];
    if(String(held.id)==="81") { g.jugadas.push({uid,nombre:data.jugadores?.[uid]?.nombre||'Jugador',carta:held,esDescarte:true,resultado:`Lyanna fue descartada por un efecto y su jugador queda eliminado.`}); }
    g.manos[uid]=[]; return {saved:false,message:`${data.jugadores?.[uid]?.nombre||'El jugador'} queda eliminado.`};
  }
  async function resolveCardEffect(g, data, actorUid, card, entry) {
    const actorName=(data.jugadores?.[actorUid]||{}).nombre||'Jugador';
    const id=String(card.id), value=Number(card.value??id[0]);
    const addPlayed=(uid,c,result)=>{if(!Array.isArray(g.jugadas))g.jugadas=[];g.jugadas.push({uid,nombre:data.jugadores?.[uid]?.nombre||'Jugador',carta:c,esDescarte:true,resultado:result,timestamp:Date.now()});};
    if(id==='01'){
      const target=await chooseTarget(g,data,actorUid,'El Llorón: elige a cualquier jugador vivo al que llorar, incluso si está protegido.',true,entry);
      if(target){g.apuestasTheon=g.apuestasTheon||{};g.apuestasTheon[target.uid]=actorUid;entry.objetivoUid=target.uid;entry.objetivoNombre=target.nombre;entry.resultado=`${actorName} llora por ${target.nombre}. Si gana la ronda, ${actorName} obtiene un punto adicional.`;announce(g,'carta',entry.resultado,{carta:card});}else{entry.cancelled=true;entry.resultado='No se eligió un jugador. La carta no se ha jugado.';}
      return;
    }
    if(id==='02'||id==='18'){
      entry.resultado=id==='02'
        ?'La Sombra Errante queda descartada. Su habilidad defensiva se aplica solo al conservarla.'
        :'Kaelen queda descartado. Su habilidad defensiva se aplica solo mientras lo conservas.';
      return;
    }
    if(value===1){
      const target=await chooseTarget(g,data,actorUid,'Guerrero: elige un jugador para adivinar su carta.',false,entry);if(!target){entry.cancelled=true;entry.resultado='No se eligió objetivo. La carta no se ha jugado.';return;}
      const raw=await chooseFromDropdown('Adivina el valor de la carta de '+(target.nombre||'tu objetivo'),[0,2,3,4,5,6,7,8,9].filter(n=>id!=='13'||n!==8).map(n=>({value:n,label:String(n)})),'Elige un valor (no se puede elegir 1)');if(raw===null){entry.cancelled=true;entry.resultado='Adivinación cancelada. La carta no se ha jugado.';return;}
      const guess=Number(raw);
      const targetCard=(g.manos?.[target.uid]||[])[0];if(!targetCard)throw new Error('El jugador seleccionado ya no tiene una carta en la mano.');const targetValue=Number(targetCard.value??String(targetCard.id)[0]);const hit=targetValue===guess;entry.objetivoUid=target.uid;entry.objetivoNombre=target.nombre;entry.numeroElegido=guess;
      if(hit){const res=eliminateOrSave(g,data,target.uid,`ataque de ${actorName}`,entry);entry.resultado=`${actorName} eligió ${target.nombre} y adivinó ${guess}: acierto. ${res.message}`;}else entry.resultado=`${actorName} eligió ${target.nombre} y adivinó ${guess}: fallo.`;
      if(id==='12'){
        for(const [uid,cards] of Object.entries(g.manos||{})){
          const lloron=(cards||[]).find(c=>String(c.id)==='01');
          if(!lloron)continue;
          g.manos[uid]=(g.manos[uid]||[]).filter(c=>c!==lloron);
          addPlayed(uid,lloron,`${data.jugadores?.[uid]?.nombre||'Jugador'} descarta a El Llorón por Varek.`);
          const replacement=(g.mazo||[]).pop();
          if(replacement)g.manos[uid].push(replacement);
          entry.resultado+=` El Llorón de ${data.jugadores?.[uid]?.nombre||'un jugador'} fue descartado${replacement?' y reemplazado':''}.`;
        }
      }
      addHistoryEntry(g,entry.resultado,'effect');announce(g,'ataque',entry.resultado,{carta:card,numeroElegido:guess,acierto:hit});return;
    }
    if(value===2){
      const requestedCount=id==='22'?2:1;
      // Orien solo puede mirar jugadores distintos y nunca pregunta por un segundo
      // objetivo cuando solo queda un rival elegible (partida de dos jugadores).
      const available=eligibleTargets(g,data,actorUid,false);
      const count=Math.min(requestedCount,available.length);const seen=[];
      // Si no hay ningún rival seleccionable (porque solo queda el propio jugador
      // o porque el único rival vivo está protegido), la carta se juega y se
      // descarta normalmente, pero su efecto no hace nada.
      if(count===0){
        entry.resultado=`${actorName} juega ${card.name||'la carta 2'}, pero no hay ningún jugador válido al que mirar. La carta se descarta sin efecto.`;
        entry.cartasVistas=[];
        addHistoryEntry(g,entry.resultado,'effect');
        announce(g,'carta',entry.resultado,{carta:card});
        return;
      }
      for(let i=0;i<count;i++){
        const excluded=seen.map(x=>x.target.uid);
        const target=await chooseTarget(g,data,actorUid,`Curioso: elige al jugador ${i+1} de ${count} cuya carta quieres ver en secreto.`,false,entry,excluded);
        if(!target){if(i===0){entry.cancelled=true;entry.resultado='No se eligió ningún jugador. La carta no se ha jugado.';}break;}
        const targetCard=(g.manos?.[target.uid]||[])[0];
        if(targetCard){seen.push({target,targetCard});entry.cartaVista=targetCard;entry.objetivoUid=target.uid;entry.objetivoNombre=target.nombre;}
      }
      entry.cartasVistas=seen.map(x=>({uid:x.target.uid,nombre:x.target.nombre,carta:x.targetCard}));
      if(!seen.length){entry.cancelled=true;entry.resultado='No se eligió objetivo. La carta no se ha jugado.';return;}
      entry.resultado=`${actorName} miró en secreto la carta de ${seen.map(x=>x.target.nombre).join(' y ')}.`;
      addHistoryEntry(g,entry.resultado,'effect');announce(g,'carta',`${entry.resultado} Solo ${actorName} puede verlas.`,{carta:card});
      // Se abre después de reunir todas las cartas elegidas, incluido el caso Orien.
      if(seen.length)showPrivatePeek(seen);
      return;
    }
    if(value===3||id==='71'){
      let dieRule=id==='71'?'higher':'lower';if(id==='33'){const answer=await chooseFromDropdown('Zevran: ¿qué carta debe morir?',[{value:'mayor',label:'La carta de mayor valor'},{value:'menor',label:'La carta de menor valor'}],'Elige una opción');if(answer===null){entry.cancelled=true;entry.resultado='Comparación cancelada. La carta no se ha jugado.';return;}dieRule=answer==='mayor'?'higher':'lower';}
      let target=await chooseTarget(g,data,actorUid,`Estratega: elige a un jugador para comparar (muere la carta ${dieRule==='higher'?'mayor':'menor'}).`,false,entry);if(!target){entry.cancelled=true;entry.resultado='No se eligió objetivo. La carta no se ha jugado.';return;}
      // La redirección solo la decide quien conserva Zevran, desde SU sesión.
      // Antes se pedía al atacante y podía falsear la decisión.
      const heldByTarget=(g.manos?.[target.uid]||[])[0];
      if(String(heldByTarget?.id)==='33'){
        const options=eligibleTargets(g,data,actorUid,false,[target.uid]);
        entry.cartaRevelada=heldByTarget; // Zevran se revela a todos, pero NO se descarta.
        if(options.length){
          const id=Core.code();
          g.reaccionZevran={id,atacanteUid:actorUid,defensorUid:target.uid,objetivoOriginalUid:target.uid,
            reglaComparacion:dieRule,cartaAtacanteId:String(card.id),
            entradaId:entry.timestamp,creadaEn:serverNow(),venceEn:serverNow()+90000};
          entry.reaccionPendienteId=id;
          entry.objetivoUid=target.uid;entry.objetivoNombre=target.nombre;
          entry.resultado=`${target.nombre} revela a Zevran y debe redirigir el ataque desde su dispositivo.`;
          addHistoryEntry(g,entry.resultado,'effect');
          announce(g,'carta',entry.resultado,{carta:card,cartaRevelada:heldByTarget});
          return;
        }
        // Si no existe un tercer objetivo válido, no hay redirección posible.
        entry.resultado=`${target.nombre} revela a Zevran, pero no existe otro objetivo válido. `;
      }
      const mine=(g.manos?.[actorUid]||[])[0],theirs=(g.manos?.[target.uid]||[])[0];if(!mine||!theirs){entry.resultado='No se pudo comparar: falta una carta.';return;}
      const mv=Number(mine.value)+(id==='42'?1:0),tv=Number(theirs.value);let loser=null;if(mv!==tv)loser=(dieRule==='higher'?(mv>tv?actorUid:target.uid):(mv<tv?actorUid:target.uid));
      entry.objetivoUid=target.uid;entry.objetivoNombre=target.nombre;entry.cartaComparadaActor=mine;entry.cartaComparada=theirs;
      entry.comparacionActorUid=actorUid;entry.comparacionObjetivoUid=target.uid;
      const redirectPrefix=entry.redirigidoPor?`Zevran de ${entry.redirigidoPor} redirigió el ataque. `:'';if(loser){const res=eliminateOrSave(g,data,loser,`comparación de ${actorName}`,entry);entry.resultado=`${redirectPrefix}Comparación resuelta entre ${actorName} y ${target.nombre}. ${res.message}`;}else entry.resultado=`${redirectPrefix}Comparación entre ${actorName} y ${target.nombre}: empate; nadie muere.`;
      addHistoryEntry(g,entry.resultado,'effect');announce(g,'comparacion',entry.resultado,{comparacionActorUid:actorUid,comparacionObjetivoUid:target.uid,cartaComparadaActor:mine,carta2:theirs});return;
    }
    if(value===4){g.protegidos=g.protegidos||{};g.protegidos[actorUid]=true;if(id==='42'){g.bonusFinalUid=actorUid;}entry.resultado=`${actorName} queda PROTEGIDO hasta que vuelva a comenzar su turno.`;addHistoryEntry(g,entry.resultado,'effect');announce(g,'carta',entry.resultado,{carta:card});return;}
    if(value===5){
      const target=await chooseTarget(g,data,actorUid,'Gemelo: elige un jugador.',false,entry);if(!target){entry.cancelled=true;entry.resultado='No se eligió objetivo. La carta no se ha jugado.';return;}const held=(g.manos?.[target.uid]||[])[0];entry.objetivoUid=target.uid;entry.objetivoNombre=target.nombre;if(!held){entry.resultado=`${target.nombre} ya está eliminado.`;return;}
      if(Number(held.value)===5){g.forcedWinnerUid=actorUid;entry.resultado=`${target.nombre} tenía el otro 5. ${actorName} gana la ronda.`;announce(g,'ronda',entry.resultado,{carta:card});}
      else {addPlayed(target.uid,held,`${target.nombre} descarta ${held.name} por el efecto de ${actorName}.`);entry.cartaDescartada=held;if(Number(held.value)===8){g.manos[target.uid]=[];entry.resultado=`${target.nombre} descarta a Lyanna (8) y queda eliminado.`;}else{const replacement=(g.mazo||[]).pop();g.manos[target.uid]=replacement?[replacement]:[];entry.resultado=replacement?`${target.nombre} descarta ${held.name} y roba una carta de reemplazo.`:`${target.nombre} descarta ${held.name}, pero no quedan cartas para robar; queda eliminado.`;}announce(g,'carta',entry.resultado,{carta:held});}addHistoryEntry(g,entry.resultado,'effect');return;
    }
    if(id==='62'){
      const alive=Object.keys(data.jugadores||{}).filter(uid=>(g.manos?.[uid]||[]).length>0);const pool=Core.shuffle(alive.map(uid=>g.manos[uid][0]));alive.forEach((uid,i)=>g.manos[uid]=[pool[i]]);entry.resultado=`${actorName} jugó al Malikor: las cartas de los jugadores vivos se repartieron de nuevo al azar.`;addHistoryEntry(g,entry.resultado,'effect');announce(g,'carta',entry.resultado,{carta:card});return;
    }
    if(id==='61'){
      const target=await chooseTarget(g,data,actorUid,'Valerius: elige a un jugador para intercambiar las cartas.',false,entry);if(!target){entry.cancelled=true;entry.resultado='No se eligió objetivo. La carta no se ha jugado.';return;}const mine=(g.manos?.[actorUid]||[])[0],theirs=(g.manos?.[target.uid]||[])[0];if(mine&&theirs){g.manos[actorUid]=[theirs];g.manos[target.uid]=[mine];entry.objetivoUid=target.uid;entry.objetivoNombre=target.nombre;entry.resultado=`${actorName} intercambió su carta con ${target.nombre}.`;announce(g,'carta',entry.resultado,{carta:card});}return;
    }
    if(id==='72') {const hand=g.manos?.[actorUid]||[];const other=hand[0];if([5,6].includes(Number(other?.value))){entry.resultado=`Elowen se descarta obligatoriamente porque conservas un ${other.value}.`;}else{const ans=window.confirm('¿Quieres descartar Elowen voluntariamente? Pulsa Aceptar para descartarla o Cancelar para conservarla.');if(!ans){entry.cancelled=true;entry.resultado='Elowen se conserva en la mano.';return;}}return;}
    if(id==='81'){g.manos[actorUid]=[];entry.resultado=`${actorName} descarta voluntariamente a Lyanna (8) y queda eliminado de la ronda.`;addHistoryEntry(g,entry.resultado,'effect');announce(g,'carta',entry.resultado,{carta:card});return;}
    if(id==='91'){
      const target=await chooseTarget(g,data,actorUid,'Bahamut: elige un jugador no protegido para atacar.',false,entry);if(!target){entry.cancelled=true;entry.resultado='No se eligió objetivo. La carta no se ha jugado.';return;}const held=(g.manos?.[target.uid]||[])[0];entry.objetivoUid=target.uid;entry.objetivoNombre=target.nombre;
      if(String(held?.id)==='62'){g.manos[actorUid]=[];entry.resultado=`${target.nombre} revela a Malikor: el poder de Bahamut se vuelve contra ${actorName}, que queda eliminado.`;}
      else if(Number(held?.value)===8)entry.resultado=`${target.nombre} tiene a Lyanna (8): Bahamut no puede eliminarlo.`;
      else if(String(held?.id)==='18'){const res=eliminateOrSave(g,data,target.uid,'ataque de Bahamut',entry);entry.resultado=`${target.nombre} tenía a Kaelen. ${res.message}`;}
      else {const res=eliminateOrSave(g,data,target.uid,`ataque de Bahamut de ${actorName}`,entry);entry.resultado=res.message;}
      addHistoryEntry(g,entry.resultado,'effect');announce(g,'ataque',entry.resultado,{carta:card});return;
    }
  }
  let zevranReplyBusy=false, zevranRecoveryBusy=false;
  function zevranOptions(g,data,pending){
    return eligibleTargets(g,data,pending.atacanteUid,false,[pending.defensorUid]);
  }
  function applyZevranRedirect(g,data,pending,targetUid,automatic=false){
    const options=zevranOptions(g,data,pending);
    const target=options.find(p=>p.uid===targetUid);
    if(!target){
      if(targetUid!==null || options.length)throw new Error('El nuevo objetivo de Zevran ya no es válido.');
      const entry=(g.jugadas||[]).find(e=>e.reaccionPendienteId===pending.id);
      if(!entry)throw new Error('No se encuentra el ataque pendiente de Zevran.');
      entry.resultado='Zevran se revela, pero ya no existe ningún objetivo alternativo. El ataque se descarta sin efecto.';
      delete entry.reaccionPendienteId;
      addHistoryEntry(g,entry.resultado,'effect');
      const ev={id:Date.now()+Math.random(),tipo:'carta',texto:entry.resultado,carta:entry.carta,cartaRevelada:entry.cartaRevelada,reaccionZevranResuelta:true};
      g.ultimaResolucionPublica=ev;g.eventoVisual=ev;delete g.reaccionZevran;
      return;
    }
    const actor=data.jugadores[pending.atacanteUid],defender=data.jugadores[pending.defensorUid];
    const mine=(g.manos?.[pending.atacanteUid]||[])[0],theirs=(g.manos?.[target.uid]||[])[0];
    if(!mine||!theirs)throw new Error('Falta una carta para resolver la redirección.');
    const rule=pending.reglaComparacion;
    const mv=Number(mine.value),tv=Number(theirs.value);
    const loser=mv===tv?null:(rule==='higher'?(mv>tv?pending.atacanteUid:target.uid):(mv<tv?pending.atacanteUid:target.uid));
    const entry=(g.jugadas||[]).find(e=>e.reaccionPendienteId===pending.id);
    if(!entry)throw new Error('No se encuentra el ataque que debe resolver Zevran.');
    entry.objetivoOriginalNombre=defender?.nombre||'Jugador';
    entry.redirigidoPor=defender?.nombre||'Jugador';
    entry.objetivoUid=target.uid;entry.objetivoNombre=target.nombre;
    entry.comparacionActorUid=pending.atacanteUid;entry.comparacionObjetivoUid=target.uid;
    entry.cartaComparadaActor=mine;entry.cartaComparada=theirs;
    const prefix=`Zevran de ${defender?.nombre||'un jugador'} redirige el ataque hacia ${target.nombre}${automatic?' (recuperación por ausencia)':''}. `;
    if(loser){const res=eliminateOrSave(g,data,loser,'comparación redirigida por Zevran',entry);entry.resultado=prefix+res.message;}
    else entry.resultado=prefix+'Comparación empatada: nadie muere.';
    delete entry.reaccionPendienteId;
    addHistoryEntry(g,entry.resultado,'effect');
    const ev={id:Date.now()+Math.random(),tipo:'comparacion',texto:entry.resultado,
      jugadorUid:pending.atacanteUid,jugadorNombre:actor?.nombre||'Jugador',carta:entry.carta,
      objetivoNombre:target.nombre,cartaRevelada:entry.cartaRevelada,
      comparacionActorUid:pending.atacanteUid,comparacionObjetivoUid:target.uid,
      cartaComparadaActor:mine,carta2:theirs,reaccionZevranResuelta:true};
    delete entry.cartaComparadaActor;delete entry.cartaComparada;
    g.ultimaResolucionPublica=ev;g.eventoVisual=ev;
    delete g.reaccionZevran;
  }
  async function finishZevranReply(targetUid,automatic=false,expectedContext=null){
    const actionContext=expectedContext||captureGameContext();
    if(!isGameContextCurrent(actionContext))return;
    // La lectura y la escritura deben pertenecer a la misma sala, aun si el
    // usuario se cambia durante un selector o durante una espera de Firebase.
    const snapshot=(await db.ref(`salas/${actionContext.code}`).once('value')).val();
    if(!isGameContextCurrent(actionContext))return;
    const g=snapshot?.juego,pending=g?.reaccionZevran;
    if(!pending||g.estado!=='jugando')return;
    if(!automatic && pending.defensorUid!==actionContext.uid)throw new Error('Solo quien conserva a Zevran puede redirigir el ataque.');
    if(automatic && serverNow()<Number(pending.venceEn))return;
    if(!room||room.codigo!==actionContext.code)throw new Error('Ya no estás conectado a la sala original.');
    const before=structuredClone(g);
    applyZevranRedirect(g,snapshot,pending,targetUid,automatic);
    await commitGame(before,g,latest=>latest.reaccionZevran?.id===pending.id && latest.cartaJugada && latest.estado==='jugando',actionContext);
    if(isGameContextCurrent(actionContext))await endTurn(false,null,pending.atacanteUid);
  }
  async function answerZevran(){
    if(zevranReplyBusy||!room?.juego?.reaccionZevran)return;
    const actionContext=captureGameContext();
    zevranReplyBusy=true;
    try{
      const pending=room.juego.reaccionZevran;
      if(pending.defensorUid!==actionContext.uid)throw new Error('Esta reacción corresponde a otro jugador.');
      const options=zevranOptions(room.juego,room,pending);
      if(!options.length){await finishZevranReply(null,false,actionContext);return;}
      const picked=options.length===1?options[0].uid:await chooseFromDropdown('Zevran: redirige el ataque a otro jugador',options.map(p=>({value:p.uid,label:p.nombre||'Jugador'})),'Elige un nuevo objetivo');
      if(!picked||!isGameContextCurrent(actionContext))return;
      await finishZevranReply(picked,false,actionContext);
    }catch(e){if(isGameContextCurrent(actionContext))fail('No se pudo responder con Zevran',e);}finally{zevranReplyBusy=false;}
  }
  async function recoverZevranTimeout(){
    if(zevranRecoveryBusy||!room?.juego?.reaccionZevran||!currentCode||!user)return;
    const actionContext=captureGameContext();
    const pending=room.juego.reaccionZevran;
    if(serverNow()<Number(pending.venceEn)||!room.jugadores?.[actionContext.uid])return;
    zevranRecoveryBusy=true;
    try{
      const snapshot=(await db.ref(`salas/${actionContext.code}`).once('value')).val();
      if(!isGameContextCurrent(actionContext))return;
      const live=snapshot?.juego?.reaccionZevran;
      if(!live||serverNow()<Number(live.venceEn))return;
      const options=zevranOptions(snapshot.juego,snapshot,live).sort((a,b)=>a.uid.localeCompare(b.uid));
      await finishZevranReply(options.length?options[0].uid:null,true,actionContext);
    }catch(e){if(isGameContextCurrent(actionContext))console.warn('No se pudo recuperar la reacción de Zevran',e);}finally{zevranRecoveryBusy=false;}
  }
  // No recrear el botón de Zevran cada segundo: perdería el foco y podría
  // ignorar una pulsación mientras la persona intenta responder.
  let lastZevranPanelKey='';
  function renderZevranReaction(game){
    const panel=$('panel-reaccion-zevran');if(!panel)return;
    const pending=game.reaccionZevran;
    const key=pending?`${pending.id}:${pending.defensorUid}:${pending.venceEn}:${user?.uid}`:'';
    if(!pending){
      if(lastZevranPanelKey)panel.replaceChildren();
      lastZevranPanelKey='';panel.classList.add('hidden');return;
    }
    const seconds=Math.max(0,Math.ceil((Number(pending.venceEn)-serverNow())/1000));
    const clockText=`Tiempo para responder: ${seconds} s. Si vence, se aplicará un objetivo alternativo predeterminado.`;
    if(key===lastZevranPanelKey){
      const clock=panel.querySelector('[data-zevran-clock]');if(clock)clock.textContent=clockText;
      const button=panel.querySelector('button');if(button)button.disabled=zevranReplyBusy;
      return;
    }
    lastZevranPanelKey=key;panel.replaceChildren();panel.classList.remove('hidden');
    const text=document.createElement('p');
    text.textContent=pending.defensorUid===user?.uid?'Tienes a Zevran: debes elegir a quién redirigir el ataque. Tu carta permanecerá en la mano.':`Esperando a que ${(room?.jugadores?.[pending.defensorUid]?.nombre)||'el defensor'} redirija el ataque de Zevran.`;
    panel.appendChild(text);
    const clock=document.createElement('p');clock.dataset.zevranClock='';clock.textContent=clockText;panel.appendChild(clock);
    if(pending.defensorUid===user?.uid){const b=document.createElement('button');b.type='button';b.className='primary';b.textContent='Elegir nuevo objetivo';b.disabled=zevranReplyBusy;b.onclick=answerZevran;panel.appendChild(b);}
  }
  async function playCard(index) {
    if(playCardBusy || endTurnBusy)return;
    const actionContext=captureGameContext();
    playCardBusy=true;
    try {
      const snap=await db.ref(`salas/${currentCode}`).once("value"), data=snap.val(), g=data?.juego;
      if(!isGameContextCurrent(actionContext))return;
      if(!g||g.estado!=='jugando'||g.turnoUid!==user.uid) throw new Error("No es tu turno."); if(g.partidaPausada)throw new Error("La partida está pausada.");
      const before=structuredClone(g);normalizeGameForAction(g,user.uid);
      if(!g.cartaRobada) throw new Error('La segunda carta se está repartiendo automáticamente.');
      if(g.cartaJugada) throw new Error("Ya has jugado una carta en este turno.");
      g.manos=g.manos||{};g.manos[user.uid]=Array.isArray(g.manos[user.uid])?g.manos[user.uid]:[];g.jugadas=Array.isArray(g.jugadas)?g.jugadas:[];g.historial=Array.isArray(g.historial)?g.historial:[];g.protegidos=g.protegidos||{};g.apuestasTheon=g.apuestasTheon||{};
      const hand=g.manos[user.uid];
      if(index<0||index>=hand.length) throw new Error("La carta seleccionada ya no está en tu mano.");
      if(!Core.canPlayCard(hand,index))
        throw new Error('Debes descartar Elowen (7) antes de jugar tu otra carta.');
      const card=hand.splice(index,1)[0];
      card.value=Number(card.value??String(card.id)[0]);card.name=cardName(card.id);card.characteristic=CARD_META[String(card.id)]?.[1]||"Carta";card.character=CARD_META[String(card.id)]?.[2]||"";card.effect=cardEffect(card.id);
      const playerName=(data.jugadores?.[user.uid]||{}).nombre||"Jugador";
      const entry={uid:user.uid,nombre:playerName,carta:card,esJugada:true,resultado:`${playerName} jugó ${card.name||`la carta ${card.id||""}`}.`,timestamp:Date.now()};
      g.jugadas.push(entry);g.cartaJugada=true;g.manos[user.uid]=hand;g.ultimaCartaJugada=card;
      addHistoryEntry(g,`${playerName} juega ${card.name||`la carta ${card.id||""}`} (valor ${card.value??"—"}).`,"effect");
      // Aplicar el efecto real de la carta antes de guardar el estado compartido.
      await resolveCardEffect(g,data,user.uid,card,entry);
      // Sin objetivos válidos (por ejemplo, todos los rivales están protegidos), la carta se descarta
      // sin efecto y el turno continúa. Si el jugador cancela un selector con opciones, vuelve a su mano.
      if(entry.cancelled && entry.noEligibleTargets){
        entry.cancelled=false;
        entry.resultado='No hay jugadores válidos a los que aplicar este efecto (todos están protegidos o eliminados). La carta se descarta sin efecto.';
        addHistoryEntry(g,entry.resultado,'effect');
        announce(g,'carta',entry.resultado,{carta:card});
      } else if(entry.cancelled){
        g.jugadas=g.jugadas.filter(x=>x!==entry);
        g.manos[user.uid]=[...(g.manos[user.uid]||[]),card];
        g.cartaJugada=false;
        addHistoryEntry(g,entry.resultado||'Acción cancelada; la carta vuelve a la mano.','warning');
        selectedCard=null;
        say(entry.resultado||'Acción cancelada. Puedes volver a intentarlo.');
        return;
      }
      delete entry.noEligibleTargets;
      // Public resolution contains only information that may be shown to everyone.
      // Secret card peeks are intentionally excluded.
      const resolutionEvent={
        id:Date.now()+Math.random(),tipo:entry.numeroElegido!==undefined?'ataque':(entry.cartaComparada?'comparacion':'carta'),
        jugadorUid:user.uid,jugadorNombre:playerName,carta:card,
        objetivoNombre:entry.objetivoNombre||'',
        comparacionActorUid:entry.comparacionActorUid||null,
        comparacionObjetivoUid:entry.comparacionObjetivoUid||null,
        cartaComparadaActor:entry.cartaComparadaActor||null,
        carta2:entry.cartaComparada||null,
        cartaDescartada:entry.cartaDescartada||null,
        cartaRevelada:entry.cartaRevelada||null,
        numeroElegido:entry.numeroElegido,
        acierto:entry.numeroElegido!==undefined ? String(entry.resultado||'').toLowerCase().includes('adivinó') && String(entry.resultado||'').toLowerCase().includes('acierto') : undefined,
        texto:entry.resultado||`${playerName} jugó ${card.name||'una carta'}.`
      };
      // Never publish private peeks inside the shared room state.
      delete entry.cartaVista;delete entry.cartasVistas;
      // The comparison cards are kept only in the transient event, never in the public played-card history.
      if(entry.cartaComparadaActor||entry.cartaComparada){delete entry.cartaComparadaActor;delete entry.cartaComparada;}
      g.ultimaResolucionPublica=resolutionEvent;
      g.eventoVisual=resolutionEvent;
      await commitGame(before,g,latest=>latest.turnoUid===user.uid&&latest.cartaRobada&&!latest.cartaJugada&&latest.estado==='jugando',actionContext);selectedCard=null;
      // Si Zevran debe reaccionar, queda confirmado el ataque, pero el turno
      // NO avanza hasta que el defensor resuelva en su propio dispositivo.
      if(!g.reaccionZevran&&isGameContextCurrent(actionContext))await endTurn(true);
    } catch(e){if(isGameContextCurrent(actionContext))fail("No se pudo jugar la carta",e);}
    finally {playCardBusy=false;if(room?.juego)renderGame();}
  }
  async function endTurn(autoAfterPlay=false, timeoutVictimUid=null, proxyAfterZevranUid=null) {
    if(endTurnBusy || (playCardBusy && !autoAfterPlay))return;
    const actionContext=captureGameContext();
    endTurnBusy=true;
    const actingUid=timeoutVictimUid||proxyAfterZevranUid||user?.uid;
    try {
      const snap=await db.ref(`salas/${currentCode}`).once("value"), data=snap.val(), g=data?.juego;
      if(!g||g.estado!=='jugando'||g.turnoUid!==actingUid) throw new Error("No es tu turno."); if(g.partidaPausada)throw new Error("La partida está pausada.");
      if(g.reaccionZevran)throw new Error('Debe resolverse la reacción de Zevran antes de continuar.');
      if(proxyAfterZevranUid && (!g.ultimaResolucionPublica?.reaccionZevranResuelta || !data.jugadores?.[user?.uid]))throw new Error('No está autorizada la recuperación de esta reacción.');
      if(timeoutVictimUid && (!g.temporizadorActivo || !data?.jugadores?.[user?.uid] || serverNow()-Number(g.turnoStartedAt||serverNow())<Number(g.tiempoRestanteMs??Core.turnDurationMs(g.duracionTurnoMs)))) throw new Error('El turno todavía no ha agotado su tiempo.');
      if(!g.cartaJugada) throw new Error("Debe jugarse una carta antes de terminar el turno.");
      const before=structuredClone(g);
      const lastResolution=g.ultimaResolucionPublica||g.eventoVisual||null;
      const players=Object.values(data.jugadores||{}), index=players.findIndex(p=>p.uid===actingUid);
      const aliveNow=players.filter(p=>(g.manos?.[p.uid]||[]).length>0);
      const candidates=players.length ? Array.from({length:players.length},(_,step)=>players[(index+step+1)%players.length]).filter(p=>(g.manos?.[p.uid]||[]).length>0) : [];
      const next=candidates[0] || aliveNow[0] || players[(index+1+players.length)%Math.max(players.length,1)];
      if(!next) throw new Error("No hay jugadores disponibles para continuar la partida.");
      addHistoryEntry(g,`${(data.jugadores[actingUid]||{}).nombre||"El jugador"} termina su turno. Ahora juega ${(next||{}).nombre||"el siguiente jugador"}.`);
      g.turnoUid=next.uid; g.cartaRobada=false; g.cartaJugada=false; if(g.temporizadorActivo){g.tiempoRestanteMs=Core.turnDurationMs(g.duracionTurnoMs);g.turnoStartedAt=serverNow();}
      // La protección dura hasta que vuelve a empezar el turno de ese jugador.
      if(g.protegidos?.[next.uid]) delete g.protegidos[next.uid];
      // Cada jugador mantiene una carta en la mano. Las cartas jugadas quedan visibles en la mesa.
      if((g.manos[actingUid]||[]).length>1) g.manos[actingUid]=[g.manos[actingUid][g.manos[actingUid].length-1]];
      const livingNow=players.filter(p=>(g.manos?.[p.uid]||[]).length>0);
      // También se termina la ronda si TODOS han quedado eliminados, aunque el mazo tenga cartas.
      if(livingNow.length===1) g.forcedWinnerUid=livingNow[0].uid;
      if((g.mazo||[]).length===0 || g.forcedWinnerUid || livingNow.length===0) {
        const {winners,high}=Core.roundWinners(players,g.manos,g.bonusFinalUid,g.forcedWinnerUid);
        if(winners.length===1) {
          const winner=winners[0];g.puntos=g.puntos||{};g.puntos[winner.uid]=(g.puntos[winner.uid]||0)+1;
          Object.entries(g.apuestasTheon||{}).forEach(([targetUid,bonusUid])=>{if(targetUid===winner.uid && bonusUid!==winner.uid)g.puntos[bonusUid]=(g.puntos[bonusUid]||0)+1;});
          addHistoryEntry(g,`${winner.nombre} gana la ronda y suma un punto.`,'round');
          g.eventoVisual={...(lastResolution||{}),id:Date.now()+Math.random(),tipo:'ronda',nombre:winner.nombre,cartaQuemada:g.cartaQuemada||null,texto:`${lastResolution?.texto||'Se ha resuelto la última carta jugada.'}\n\nFin de ronda: ${winner.nombre} gana la ronda con una carta de valor ${high}.`,puntuaciones:{...g.puntos}};
          let objective=Number(g.objetivoPuntos||data.puntosObjetivo||5);
          let atObjective=players.filter(p=>Number(g.puntos[p.uid]||0)>=objective);
          if(atObjective.length>1){
            do { objective++; atObjective=players.filter(p=>Number(g.puntos[p.uid]||0)>=objective); } while(atObjective.length>1 && objective<1000);
            g.objetivoPuntos=objective;
            addHistoryEntry(g,`Empate en la puntuación objetivo: el objetivo sube a ${objective} puntos para todos los jugadores.`,'round');
            g.eventoVisual.texto+=`\n\nEmpate en la puntuación objetivo. El objetivo aumenta a ${objective} puntos para todos.`;
          }
          if(atObjective.length===1) {
            const matchWinner=atObjective[0];g.estado='finalizada';g.finalizadaEn=firebase.database.ServerValue.TIMESTAMP;
            g.eventoVisual.texto+=`\n\n¡${matchWinner.nombre} gana la partida! Ha alcanzado ${g.puntos[matchWinner.uid]} puntos (objetivo: ${objective}).`;
          } else {
            g.ronda=(g.ronda||1)+1;
            const newDeck=Core.shuffle(makeDeck(players.length)), newHands={};
            g.cartaQuemada=newDeck.pop();
            players.forEach(p=>{newHands[p.uid]=[newDeck.pop()];});
            g.mazo=newDeck;g.manos=newHands;g.cartaRobada=false;g.cartaJugada=false;g.jugadas=[];g.protegidos={};g.apuestasTheon={};g.eliminados={};g.forcedWinnerUid=null;g.bonusFinalUid=null;g.turnoUid=players[Core.integerBelow(players.length)].uid;if(g.temporizadorActivo){g.tiempoRestanteMs=Core.turnDurationMs(g.duracionTurnoMs);g.turnoStartedAt=serverNow();g.partidaPausada=false;}
          }
        } else {
          addHistoryEntry(g,'La ronda termina en empate; no se asigna punto.','round');
          g.eventoVisual={...(lastResolution||{}),id:Date.now()+Math.random(),tipo:'ronda',cartaQuemada:g.cartaQuemada||null,texto:`${lastResolution?.texto||'Se ha resuelto la última carta jugada.'}\n\nFin de ronda: la ronda termina en empate. Nadie suma puntos.`,puntuaciones:{...(g.puntos||{})}};
          g.ronda=(g.ronda||1)+1;const newDeck=Core.shuffle(makeDeck(players.length)),newHands={};g.cartaQuemada=newDeck.pop();players.forEach(p=>newHands[p.uid]=[newDeck.pop()]);
          g.mazo=newDeck;g.manos=newHands;g.cartaRobada=false;g.cartaJugada=false;g.jugadas=[];g.protegidos={};g.apuestasTheon={};g.eliminados={};g.forcedWinnerUid=null;g.bonusFinalUid=null;g.turnoUid=players[Core.integerBelow(players.length)].uid;if(g.temporizadorActivo){g.tiempoRestanteMs=Core.turnDurationMs(g.duracionTurnoMs);g.turnoStartedAt=serverNow();g.partidaPausada=false;}
        }
      }
      // IMPORTANTE: comprobar el fin de ronda ANTES de robar.
      // Si quedaba una sola carta, el siguiente jugador debe poder usarla.
      // Se roba dentro del mismo commit que cede el turno: un único paso
      // atómico para todos los dispositivos, sin botón ni doble robo.
      if(g.estado==='jugando'&&!Core.beginTurn(g))
        throw new Error('No se pudo preparar la segunda carta para el nuevo turno.');
      if(g.ultimaResolucionPublica?.reaccionZevranResuelta)g.ultimaResolucionPublica.reaccionZevranResuelta=false;
      await commitGame(before,g,latest=>latest.turnoUid===actingUid&&latest.cartaJugada&&latest.estado==='jugando'&&!latest.reaccionZevran,actionContext);

    } catch(e){if(isGameContextCurrent(actionContext))fail("No se pudo terminar el turno",e);}
    finally {endTurnBusy=false;if(room?.juego)renderGame();}
  }
  // Si el cliente se desconecta entre guardar una carta y avanzar turno,
  // recuperar el avance sin exigir ningún botón al jugador.
  function recoverCompletedTurn(game){
    if(!game||game.estado!=='jugando'||!game.cartaJugada||game.reaccionZevran||
       game.turnoUid!==user?.uid||temporarilyOffline()||playCardBusy||endTurnBusy){
      completedTurnKey='';completedTurnFirstSeen=0;return;
    }
    const key=[currentCode,room?.numeroPartida,game.ronda,game.turnoUid,game.version].join('|');
    const now=serverNow();
    if(completedTurnKey!==key){completedTurnKey=key;completedTurnFirstSeen=now;completedTurnLastAttempt=0;}
    if(now-completedTurnFirstSeen>=4000&&now-completedTurnLastAttempt>=4000){
      completedTurnLastAttempt=now;
      endTurn(false);
    }
  }
  function leaveRoom() {
    cancelPendingReentry(true);
    // Las decisiones abiertas no deben ejecutarse después de salir.
    if(pendingChoiceCancel)pendingChoiceCancel();
    ++roomNavigationEpoch;
    ++autoResumeEpoch;
    // Navegar primero: nunca bloquear el botón por latencia, permisos o desconexión de Firebase.
    const code=currentCode, uid=user?.uid, oldRef=roomRef;
    detach(); currentCode=null; room=null; selectedCard=null;
    expiryAttempts.delete(code);
    try{localStorage.removeItem('nexus.ultimaSala');}catch(_){}
    clearTimeout(visualTimer); lastVisualEvent=null;
    ['pantalla-final','evento-visual','modal-carta','modal-historial'].forEach(id=>$(id)?.classList.add('hidden'));
    say(''); showScreen('pantalla-inicio');
    if(!code || !uid || !db)return;
    // Cancelar la operación de desconexión de la sala abandonada.
    oldRef?.child(`jugadores/${uid}`).onDisconnect().cancel().catch(e=>console.warn('No se pudo cancelar onDisconnect',e));
    (async()=>{
      try {
        const ref=db.ref(`salas/${code}`);
        const snap=await ref.once('value'), data=snap.val();
        if(!data?.jugadores?.[uid])return;
        if(data.estado==='jugando' || data.creadorUid===uid)
          await ref.child(`jugadores/${uid}`).update({conectado:false,salioEn:firebase.database.ServerValue.TIMESTAMP});
        else {
          await ref.child(`jugadores/${uid}`).remove();
          await Promise.allSettled([
            releasePlayerName(ref,data.jugadores[uid].nombre,uid),
            releaseSeat(ref,data.jugadores[uid].slot,uid)
          ]);
        }
        if(data.creadorUid===uid&&data.estado!=='jugando'){
          const otherConnected=Object.values(data.jugadores||{}).some(p=>p.uid!==uid&&p.conectado===true);
          if(!isPublicMode(data.tipoSala)||!otherConnected)
            await ref.update({estado:'cerrada'});
          await db.ref(`usuarioSalas/${uid}/${code}`).remove().catch(()=>{});
        }
      }catch(e){console.warn('La salida visual se completó; no se pudo actualizar la sala en Firebase:',e);}
    })();
  }
  function wire() {
    setupModalKeyboard();
    $('btn-animaciones-juego')?.addEventListener('click',toggleMotion);
    ['btn-asumir-anfitrion-lobby','btn-asumir-anfitrion-juego'].forEach(id=>$(id)?.addEventListener('click',assumeHost));
    $("cerrar-modal-carta")?.addEventListener("click",closeCardModal);
    $("modal-carta")?.addEventListener("click",e=>{if(e.target.id==="modal-carta")closeCardModal();});
    document.addEventListener("keydown",e=>{if(e.key!=="Escape")return;
      if(isOpenModal($('modal-mirada-privada'))) $('modal-mirada-privada').classList.add('hidden');
      else if(!$("modal-carta")?.classList.contains("hidden"))closeCardModal();
      else if(!$("modal-historial")?.classList.contains("hidden"))$("modal-historial").classList.add("hidden");
      else if(!$("modal-reglas")?.classList.contains("hidden"))$("modal-reglas").classList.add("hidden");
      else if(!$("modal-como-jugar")?.classList.contains("hidden"))$("modal-como-jugar").classList.add("hidden");
      else if(!$("evento-visual")?.classList.contains("hidden"))$("evento-visual").classList.add("hidden");
    });
    $("btn-historial")?.addEventListener("click",()=>$("modal-historial")?.classList.remove("hidden"));
    $("cerrar-modal-historial")?.addEventListener("click",()=>$("modal-historial")?.classList.add("hidden"));
    $("btn-reglas")?.addEventListener("click",()=>{renderCatalog();$("modal-reglas")?.classList.remove("hidden");});
    $("btn-ver-cartas")?.addEventListener("click",()=>{renderCatalog();$("modal-reglas")?.classList.remove("hidden");});
    $("btn-como-jugar")?.addEventListener("click",()=>$("modal-como-jugar")?.classList.remove("hidden"));
    $("cerrar-reglas")?.addEventListener("click",()=>$("modal-reglas")?.classList.add("hidden"));
    $("cerrar-como-jugar")?.addEventListener("click",()=>$("modal-como-jugar")?.classList.add("hidden"));
    $('btn-partida-rapida')?.addEventListener('click',()=>openMatchmaking('rapida'));
    $('btn-duelo-aleatorio')?.addEventListener('click',()=>openMatchmaking('duelo'));
    $('btn-volver-emparejamiento')?.addEventListener('click',cancelMatchmaking);
    $('btn-buscar-emparejamiento')?.addEventListener('click',startMatchmaking);
    $('nombre-emparejamiento')?.addEventListener('keydown',e=>{if(e.key==='Enter')startMatchmaking();});
    $("btn-crear-partida").addEventListener("click",()=>{say("");showScreen("pantalla-crear");});
    $("btn-unirse-partida").addEventListener("click",()=>{say("");showScreen("pantalla-unirse");});
    $('btn-ultimo-resultado')?.addEventListener('click',()=>{
      try{const data=JSON.parse(localStorage.getItem('nexus.ultimoResultado')||'null');if(data)renderSavedResult(data);}
      catch(e){say('No se ha podido recuperar el último resultado.');}
    });
    $("btn-volver-inicio-crear").addEventListener("click",()=>{++autoResumeEpoch;cancelPendingReentry(true);showScreen("pantalla-inicio");});
    $("btn-volver-inicio-unirse").addEventListener("click",()=>{++autoResumeEpoch;cancelPendingReentry(true);showScreen("pantalla-inicio");});
    $("btn-generar-partida").addEventListener("click",createRoom); $("btn-pausar")?.addEventListener("click",togglePause);
    $("btn-unirse").addEventListener("click",joinRoom);
    $("codigo-partida").addEventListener("input",e=>{e.target.value=e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,6);});
    $('btn-invitar-jugadores')?.addEventListener('click',invitePlayers);
    $("btn-reingreso")?.addEventListener("click",toggleReentry);
    const invitedCode=new URLSearchParams(window.location.search).get('sala');if(invitedCode&&/^[A-HJ-NP-Z2-9]{6}$/i.test(invitedCode)){$('codigo-partida').value=invitedCode.toUpperCase();$('aviso-invitacion')?.classList.remove('hidden');showScreen('pantalla-unirse');window.setTimeout(()=>$('nombre-jugador')?.focus(),0);}
    $("btn-salir-sala").addEventListener("click",()=>{if(window.confirm("¿Quieres salir de esta sala?"))leaveRoom();});
    $("btn-salir-juego").addEventListener("click",()=>{if(window.confirm("¿Salir de la partida? Podrás volver con el mismo navegador si la sala sigue disponible."))leaveRoom();});
    $("btn-iniciar-partida").addEventListener("click",startGame);
  }
  let realtimeConnected=false, realtimeStateKnown=false;
  const temporarilyOffline=()=>realtimeStateKnown&&!realtimeConnected;
  const expiryAttempts=new Map();
  function checkLiveRoomExpiry(){
    const data=room,code=currentCode;
    if(!data||!code||!Core.expired(data.creadaEn,serverNow()))return;
    // La caducidad absoluta sigue activa aun sin nuevas notificaciones RTDB.
    const now=serverNow();
    if(now-Number(expiryAttempts.get(code)||0)<30000)return;
    expiryAttempts.set(code,now);
    if(data.juego?.estado==='jugando')renderGame();
    expireRoomIfNeeded(code,data).catch(e=>console.warn('Limpieza de sala caducada pendiente',e));
  }
  function renderConnectionStatus(){
    if(!user)setStatus('Iniciando sesión…');
    else if(realtimeConnected)setStatus('Conectado','ok');
    else setStatus('Sin conexión','bad');
  }
  function boot() {
    try {
      if(!window.firebase || !config) throw new Error("No se han cargado los scripts o la configuración de Firebase.");
      if(!firebase.apps.length) firebase.initializeApp(config);
      auth=firebase.auth(); db=firebase.database();
      db.ref('.info/serverTimeOffset').on('value',snap=>{serverOffset=Number(snap.val()||0);});
      db.ref('.info/connected').on('value',snap=>{
        const connected=snap.val();
        if(typeof connected!=='boolean')return;
        realtimeConnected=connected;
        realtimeStateKnown=true;
        renderConnectionStatus();
        if(room?.juego?.estado==='jugando')renderGame();
        // Reintentar las estadísticas pendientes cuando se recupera la red.
        if(connected&&room?.juego?.estado==='finalizada'){
          const key=`${currentCode}_${Number(room.numeroPartida||1)}`;
          finalRetryRecovered(key);
          registerFinishedRoomOnce(currentCode,room).catch(e=>console.warn('Reintento de estadística tras reconectar',e));
        }
        if(connected&&user&&currentCode){
          bindPresence(currentCode,user.uid).catch(err=>console.warn('No se pudo renovar la presencia tras la reconexión',err));
        }
      });
      auth.onAuthStateChanged(u=>{
        user=u||null;
        renderConnectionStatus();
        if(u){
          cleanupExpiredRooms().catch(e=>console.warn('Limpieza parcial',e));
          try {const remembered=localStorage.getItem('nexus.ultimaSala');
            if(remembered&&!currentCode&&/^[A-HJ-NP-Z2-9]{6}$/.test(remembered))
              (()=>{const restoringAt=autoResumeEpoch;
                db.ref(`salas/${remembered}`).once('value').then(s=>{
                  // No restaurar la sala antigua si el jugador ya ha intentado
                  // crear/unirse a otra, salir o abrir una sala diferente.
                  if(autoResumeEpoch!==restoringAt||currentCode||user?.uid!==u.uid)return;
                  const d=s.val();
                  if(d?.jugadores?.[u.uid]&&!d.jugadores[u.uid].reingresoBloqueado&&!Core.shouldDelete(d,serverNow()))listen(remembered);
                  else localStorage.removeItem('nexus.ultimaSala');
                }).catch(()=>{});
              })();
          }catch(_){}
        } else setStatus('Iniciando sesión…');
      });
      auth.signInAnonymously().catch(e=>{setStatus("Error de autenticación","bad");fail("No se pudo iniciar sesión anónima",e);});
      wire();
      initMotion();
      if(!timerInterval)timerInterval=window.setInterval(()=>{
        if(room?.juego){
          updateTimerUI(room.juego);
          if(room.juego.reaccionZevran){renderZevranReaction(room.juego);recoverZevranTimeout();}
          if(room.juego.estado==='finalizada'&&currentCode){
            const key=`${currentCode}_${Number(room.numeroPartida||1)}`;
            if(!countedFinals.has(key)&&finalRetryAllowed(key))
              registerFinishedRoomOnce(currentCode,room).catch(e=>console.warn('Reintento de estadística',e));
          }
        }
        if(room){renderHostTakeover();checkLiveRoomExpiry();recoverCompletedTurn(room.juego);if(room.estado==='esperando')updatePublicLobby();}
        updateRematchClock();
      },1000);
      // Algunos navegadores o vistas previas bloquean localStorage. No debe
      // impedir que arranque el juego ni que se pueda crear una sala.
      let lastResult=null;
      try{lastResult=localStorage.getItem('nexus.ultimoResultado');}
      catch(e){console.warn('No hay almacenamiento local; los resultados no se conservarán al cerrar el navegador.',e);}
      $('btn-ultimo-resultado')?.classList.toggle('hidden',!lastResult);
      if('serviceWorker' in navigator && window.isSecureContext && /^https?:$/.test(location.protocol))
        navigator.serviceWorker.register('service-worker.js').catch(e=>console.warn('Servicio offline no disponible',e));
      console.log("NEXUS v1.21 cargado.");
    } catch(e) {setStatus("Error de configuración","bad");fail("No se pudo iniciar la aplicación",e);}
  }
  document.addEventListener("DOMContentLoaded",boot);
})();
