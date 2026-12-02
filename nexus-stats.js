/* NEXUS v1.23 — métricas agregadas Firebase Spark, sin nombres ni códigos de sala. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const FRESH_MS = 90000;
  const PULSE_MS = 30000;
  let database, auth, uid = null, online = false, offset = 0;
  let presenceRef = null, roomToken = '', session = '';
  let totals = {}, presences = {}, observed = false, registeredUid = '';
  let unsubscribers = [], connecting = null, registering = null;
  let generation = 0;
  const numeric = n => Number.isSafeInteger(n) && n >= 0;
  const format = n => numeric(n) ? new Intl.NumberFormat('es-ES').format(n) : '—';

  function paint() {
    const now = Date.now() + offset;
    const active = new Set(), rooms = new Set();
    if (observed) {
      Object.entries(presences).forEach(([identity, sessions]) => {
        Object.values(sessions || {}).forEach(item => {
          if (!item || !Number.isFinite(Number(item.lastSeen)) ||
              Math.abs(now - Number(item.lastSeen)) > FRESH_MS) return;
          active.add(identity);
          if (/^[0-9a-f]{32}$/.test(String(item.inGame || ''))) rooms.add(item.inGame);
        });
      });
    }
    const values = {
      jugadores: totals.jugadoresTotales,
      activos: observed ? active.size : null,
      salas: observed ? rooms.size : null,
      partidas: totals.salasCreadas
    };
    Object.entries(values).forEach(([name, value]) => {
      const element = $('nexus-stat-' + name);
      if (element) element.textContent = format(value);
    });
  }

  function randomSession() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return [...bytes].map(n => n.toString(16).padStart(2, '0')).join('');
  }

  async function registerUniquePlayer() {
    if (!database || !uid || registeredUid === uid || registering) return;
    const expected = uid;
    const attempt = (async () => {
      try {
        const marker = database.ref('estadisticasJugadores/' + expected);
        if ((await marker.once('value')).exists()) {
          registeredUid = expected;
          return;
        }
        // Registro inmutable por UID; no necesita un contador global editable.
        await marker.set(true);
        registeredUid = expected;
      } catch (error) {
        // Si hubo otro registro simultáneo, el marcador confirma el éxito.
        try {
          if ((await database.ref('estadisticasJugadores/' + expected).once('value')).exists()) {
            registeredUid = expected;
            return;
          }
        } catch (_) {}
        console.warn('NEXUS: registro único pendiente de permisos o conexión', error?.code || error);
      }
    })();
    registering = attempt;
    try { await attempt; }
    finally { if (registering === attempt) registering = null; }
  }

  async function publishPresence() {
    if (!presenceRef || !online || !uid) return;
    try {
      await presenceRef.set({
        lastSeen: firebase.database.ServerValue.TIMESTAMP,
        inGame: roomToken
      });
    } catch (error) {
      console.warn('NEXUS: no se pudo actualizar la presencia', error?.code || error);
    }
  }

  async function connectPresence() {
    if (!database || !uid || !online || connecting) return connecting;
    const expectedUid = uid, epoch = generation;
    const task = (async () => {
      if (!presenceRef) {
        session = randomSession();
        const ref = database.ref('estadisticasPresencia/' + expectedUid + '/' + session);
        try {
          await ref.onDisconnect().remove();
        } catch (error) {
          console.warn('NEXUS: presencia pendiente de permisos', error?.code || error);
          return;
        }
        if (expectedUid !== uid || !online || epoch !== generation) {
          await ref.onDisconnect().cancel().catch(() => {});
          return;
        }
        presenceRef = ref;
      }
      await publishPresence();
    })();
    connecting = task;
    try { await task; }
    finally { if (connecting === task) connecting = null; }
  }

  function stopListening() {
    unsubscribers.forEach(off => off());
    unsubscribers = [];
    totals = {};
    observed = false;
    presences = {};
    paint();
  }

  function subscribeAuthenticated() {
    stopListening();
    for (const field of ['salasCreadas']) {
      const ref = database.ref('estadisticasGlobales/' + field);
      const onValue = snap => { totals[field] = snap.exists() ? snap.val() : 0; paint(); };
      ref.on('value', onValue, error => {
        delete totals[field];
        paint();
        console.warn('NEXUS: lectura de contador sin permiso', field, error?.code || error);
      });
      unsubscribers.push(() => ref.off('value', onValue));
    }
    const registry = database.ref('estadisticasJugadores');
    const onRegistry = snap => {
      totals.jugadoresTotales = snap.numChildren();
      paint();
    };
    registry.on('value', onRegistry, error => {
      delete totals.jugadoresTotales;
      paint();
      console.warn('NEXUS: registro de usuarios sin permisos', error?.code || error);
    });
    unsubscribers.push(() => registry.off('value', onRegistry));
    const presence = database.ref('estadisticasPresencia');
    const onPresence = snap => { presences = snap.val() || {}; observed = true; paint(); };
    presence.on('value', onPresence, error => {
      observed = false; presences = {}; paint();
      console.warn('NEXUS: estadísticas online sin permisos', error?.code || error);
    });
    unsubscribers.push(() => presence.off('value', onPresence));
  }

  function observeRoom(code, data) {
    roomToken = data?.estado === 'jugando' && /^[0-9a-f]{32}$/.test(String(data?.statsId || ''))
      ? data.statsId : '';
    publishPresence();
  }
  function leaveRoom() { roomToken = ''; publishPresence(); }

  function start() {
    if (!window.firebase || !window.FIREBASE_CONFIG) return;
    try {
      const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(window.FIREBASE_CONFIG);
      database = app.database();
      auth = app.auth();
      database.ref('.info/serverTimeOffset').on('value', snap => {
        offset = Number(snap.val() || 0); paint();
      });
      database.ref('.info/connected').on('value', snap => {
        online = snap.val() === true;
        if (!online) {
          presenceRef = null;
          generation++;
        } else if (uid) {
          connectPresence();
          registerUniquePlayer();
        }
        paint();
      });
      auth.onAuthStateChanged(current => {
        const nextUid = current?.uid || null;
        if (uid === nextUid) return;
        ++generation;
        presenceRef = null;
        uid = nextUid;
        registeredUid = '';
        if (!uid) {
          stopListening();
          return;
        }
        // Leer estadísticas SOLO después de que Firebase haya autenticado la sesión.
        subscribeAuthenticated();
        registerUniquePlayer();
        if (online) connectPresence();
      });
      window.setInterval(() => {
        paint();
        if (uid && online) {
          registerUniquePlayer();
          if (!presenceRef) connectPresence();
          else publishPresence();
        }
      }, PULSE_MS);
      window.addEventListener('pagehide', () => {
        if (presenceRef) presenceRef.remove().catch(() => {});
      });
    } catch (error) {
      console.warn('NEXUS: no se pudo inicializar el módulo de estadísticas', error);
    }
  }
  window.NexusStats = { observeRoom, leaveRoom };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else start();
})();
