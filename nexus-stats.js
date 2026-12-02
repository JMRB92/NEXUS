/* NEXUS: estadísticas agregadas, sin nombres ni códigos de sala públicos. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const FRESH_MS = 90000;
  let database, session, uid, roomToken = null, online = false;
  let presenceRef = null, interval = null, observed = false;
  let presences = {}, totals = {};
  const pad = n => Number.isSafeInteger(n) && n >= 0 ? new Intl.NumberFormat('es-ES').format(n) : '—';
  function paint() {
    const now = Date.now();
    const seen = new Map(), activeRooms = new Set();
    Object.entries(presences).forEach(([id, sessions]) => {
      Object.values(sessions || {}).forEach(item => {
        if (!item || Math.abs(now-Number(item.lastSeen || 0)) > FRESH_MS) return;
        seen.set(id,true);
        if (typeof item.inGame === 'string' && /^[a-f0-9]{32}$/.test(item.inGame))
          activeRooms.add(item.inGame);
      });
    });
    const data = {
      jugadores: totals.jugadoresTotales,
      activos: observed ? seen.size : null,
      salas: observed ? activeRooms.size : null,
      partidas: totals.salasCreadas
    };
    Object.entries(data).forEach(([key, value]) => {
      const node = $('nexus-stat-'+key);
      if (node) node.textContent = pad(value);
    });
  }
  function randomId() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return [...bytes].map(n => n.toString(16).padStart(2,'0')).join('');
  }
  async function registerUniquePlayer() {
    if (!database || !uid) return;
    try {
      const marker = database.ref('estadisticasJugadores/'+uid);
      if ((await marker.once('value')).exists()) return;
      await database.ref().update({
        ['estadisticasJugadores/'+uid]: true,
        'estadisticasGlobales/jugadoresTotales': firebase.database.ServerValue.increment(1)
      });
    } catch (error) {
      // Un segundo dispositivo o una regla aún no desplegada puede rechazarlo.
      console.warn('NEXUS: registro estadístico no disponible',error?.code||error);
    }
  }
  async function publishPresence() {
    if (!presenceRef || !online || !uid) return;
    try {
      await presenceRef.set({
        lastSeen: firebase.database.ServerValue.TIMESTAMP,
        inGame: roomToken || ''
      });
    } catch (error) {
      console.warn('NEXUS: presencia estadística no disponible',error?.code||error);
    }
  }
  async function connectPresence() {
    if (!database || !uid || !online) return;
    if (!presenceRef) {
      session = randomId();
      presenceRef = database.ref('estadisticasPresencia/'+uid+'/'+session);
      try { await presenceRef.onDisconnect().remove(); }
      catch (error) {
        console.warn('NEXUS: no se pudo registrar la desconexión estadística',error?.code||error);
        presenceRef = null; return;
      }
    }
    await publishPresence();
  }
  function observeRoom(code, data) {
    // Solo se muestra una partida si alguien está participando online;
    // statsId es un identificador aleatorio, nunca el código privado.
    roomToken = data?.estado === 'jugando' && /^[a-f0-9]{32}$/.test(data?.statsId || '')
      ? data.statsId : null;
    publishPresence();
  }
  function leaveRoom() {roomToken=null;publishPresence();}
  function start() {
    if (!window.firebase || !window.FIREBASE_CONFIG) return;
    try {
      const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(window.FIREBASE_CONFIG);
      database = app.database();
      for (const [field, key] of [['jugadoresTotales','jugadoresTotales'], ['salasCreadas','salasCreadas']]) {
        database.ref('estadisticasGlobales/'+field).on('value', snap => {
          totals[key]=snap.val();paint();
        }, error => {
          delete totals[key];paint();
          console.warn('NEXUS: lectura de contador no autorizada',field,error?.code||error);
        });
      }
      database.ref('estadisticasPresencia').on('value', snap => {
        presences=snap.val()||{};observed=true;paint();
      }, () => {observed=false;presences={};paint();});
      database.ref('.info/connected').on('value', snap => {
        online=snap.val()===true;
        if(online) connectPresence();
        else presenceRef=null;
        paint();
      });
      app.auth().onAuthStateChanged(async current => {
        if(!current){uid=null;roomToken=null;paint();return;}
        if(uid===current.uid)return;
        uid=current.uid;
        await registerUniquePlayer();
        if(online)connectPresence();
      });
      interval=setInterval(() => {paint();publishPresence();},30000);
      window.addEventListener('pagehide',()=>{if(presenceRef)presenceRef.remove().catch(()=>{});});
    } catch(error){console.warn('NEXUS: estadísticas no disponibles',error);}
  }
  window.NexusStats={observeRoom,leaveRoom};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});
  else start();
})();
