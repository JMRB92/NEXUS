/* NEXUS v1.22 — cartas obligatorias y sala pública robusta. Sin Firebase ni efectos secundarios. */
(function (root) {
  'use strict';
  const ROOM_TTL_MS = 48 * 60 * 60 * 1000;
  const MAX_PLAYERS = 8;
  function mandatoryDiscardId(hand){
    if(!Array.isArray(hand)||hand.length!==2)return null;
    return hand.some(c=>String(c?.id)==='72') &&
      hand.some(c=>['5','6'].includes(String(c?.id||'')[0]))?'72':null;
  }
  function canPlayCard(hand,index){
    if(!Array.isArray(hand)||!Number.isInteger(index)||index<0||index>=hand.length)return false;
    const forced=mandatoryDiscardId(hand);
    return !forced||String(hand[index]?.id)===forced;
  }
  function canStartWithPlayers(players) {
    const participants = Object.values(players || {});
    return participants.length >= 2 && participants.length <= MAX_PLAYERS &&
      participants.every(player => player && player.conectado === true);
  }
  // Salas antiguas sin duración explícita mantienen sus 2 minutos.
  function turnDurationMs(value) { return Number(value) === 60000 ? 60000 : 120000; }
  const REMATCH_MS = 10 * 60 * 1000;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const allCardIds = Object.freeze(['01','02','11','12','13','14','15','16','17','18','21','22','23','31','32','33','41','42','43','51','52','61','62','71','72','81','91']);
  const twoPlayerExcluded = Object.freeze(['01','02','12','13','18','22','33','42','61','71','91']);
  const excludes = new Set(twoPlayerExcluded);
  function integerBelow(limit) {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 0x100000000) throw new RangeError('Rango de aleatoriedad no válido');
    const cryptoAPI = root.crypto;
    if (!cryptoAPI || typeof cryptoAPI.getRandomValues !== 'function') throw new Error('NEXUS necesita un contexto seguro (HTTPS) para el reparto aleatorio.');
    const modulus = 0x100000000;
    const threshold = Math.floor(modulus / limit) * limit;
    const buf = new Uint32Array(1);
    let num;
    do { cryptoAPI.getRandomValues(buf); num = buf[0]; } while (num >= threshold);
    return num % limit;
  }
  function shuffle(input) {
    const copy = Array.from(input);
    for (let i = copy.length - 1; i > 0; i--) {
      const j = integerBelow(i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }
  function code() { return Array.from({length:6}, () => alphabet[integerBelow(alphabet.length)]).join(''); }
  function cardsForPlayers(count) { return count === 2 ? allCardIds.filter(id => !excludes.has(id)) : [...allCardIds]; }
  function expired(created, now = Date.now()) { return Number(created) > 0 && now >= Number(created) + ROOM_TTL_MS; }
  function rematchDeadline(data) {
    if (!data || data.juego?.estado !== 'finalizada') return null;
    const completed = Number(data.juego.finalizadaEn || 0);
    if (!completed) return null;
    const firstRequest = Number(data.primeraSolicitudRevanchaEn || 0);
    const deadline = (firstRequest >= completed ? firstRequest : completed) + REMATCH_MS;
    const created = Number(data.creadaEn || 0);
    return created ? Math.min(deadline, created + ROOM_TTL_MS) : deadline;
  }
  function shouldDelete(data, now = Date.now()) {
    if (!data) return false;
    return expired(data.creadaEn, now) || (rematchDeadline(data) !== null && now >= rematchDeadline(data));
  }
  function rematchOpen(data, now=Date.now()) {
    const deadline = rematchDeadline(data);
    return deadline !== null && !expired(data.creadaEn,now) && now < deadline;
  }
  // Robar al comienzo de cada turno, dentro de la misma transacción de Firebase.
  // El indicador cartaRobada hace que cada ronda/turno reciba una sola carta,
  // incluso si dos clientes reintentan la misma actualización simultáneamente.
  function beginTurn(game) {
    if (!game || game.estado !== 'jugando' || !game.turnoUid ||
        game.cartaRobada || game.cartaJugada) return false;
    const hand = game.manos?.[game.turnoUid], deck = game.mazo;
    if (!Array.isArray(hand) || hand.length !== 1 ||
        !Array.isArray(deck) || deck.length === 0) return false;
    hand.push(deck.pop());
    game.cartaRobada = true;
    return true;
  }
  const PUBLIC_MODES=Object.freeze(['rapida','duelo']);
  const QUICK_COUNTDOWN_MS=60000;
  const PUBLIC_WAIT_LIMIT_MS=15*60*1000;
  const PUBLIC_DISCONNECT_GRACE_MS=20000;
  function publicLobbyStale(room,now=Date.now()){
    return !!room&&PUBLIC_MODES.includes(room.tipoSala)&&room.estado==='esperando'&&
      Number(room.creadaEn)>0&&now-Number(room.creadaEn)>=PUBLIC_WAIT_LIMIT_MS;
  }
  const PUBLIC_BUCKET_MS=5*60*1000;
  const PUBLIC_LOOKBACK_BUCKETS=3;
  const PUBLIC_LANES=8;
  // Los jugadores calculan los mismos códigos públicos sin un índice global.
  function publicRoomCode(mode,time,lane=0){
    if(!PUBLIC_MODES.includes(mode)||!Number.isFinite(Number(time))||
       !Number.isInteger(lane)||lane<0||lane>=PUBLIC_LANES)
      throw new Error('Parámetros de emparejamiento no válidos');
    const bucket=Math.floor(Number(time)/PUBLIC_BUCKET_MS);
    const seed=`NEXUS-QUEUE-v2:${mode}:${bucket}:${lane}`;
    let h=2166136261;
    for(let i=0;i<seed.length;i++){
      h^=seed.charCodeAt(i);
      h=Math.imul(h,16777619)>>>0;
    }
    let code='';
    for(let i=0;i<6;i++){
      h=(h+0x9e3779b9)>>>0;
      h=Math.imul(h^(h>>>16),0x85ebca6b)>>>0;
      h=Math.imul(h^(h>>>13),0xc2b2ae35)>>>0;
      h=(h^(h>>>16))>>>0;
      code+=alphabet[h%alphabet.length];
    }
    return code;
  }
  function publicRoomCandidates(mode,now=Date.now()){
    if(!PUBLIC_MODES.includes(mode))throw new Error('Modo de partida no válido');
    const bucket=Math.floor(Number(now)/PUBLIC_BUCKET_MS);
    const codes=[];
    for(let offset=PUBLIC_LOOKBACK_BUCKETS;offset>=0;offset--){
      for(let lane=0;lane<PUBLIC_LANES;lane++)
        codes.push(publicRoomCode(mode,(bucket-offset)*PUBLIC_BUCKET_MS,lane));
    }
    return [...new Set(codes)];
  }
  function publicMatchDeadline(room) {
    if(room?.tipoSala!=='rapida')return null;
    const fixed=Number(room.inicioRapidaEn||0);
    if(fixed>0)return fixed+QUICK_COUNTDOWN_MS;
    // Compatibilidad con salas anteriores a v1.21.
    const online=Object.values(room.jugadores||{})
      .filter(p=>p?.conectado===true && Number(p.unidoEn)>0)
      .sort((a,b)=>Number(a.unidoEn)-Number(b.unidoEn));
    return online.length>=2?Number(online[1].unidoEn)+QUICK_COUNTDOWN_MS:null;
  }
  function publicShouldStart(room,now=Date.now()){
    if(!room||room.estado!=='esperando'||!PUBLIC_MODES.includes(room.tipoSala)||
      !canStartWithPlayers(room.jugadores)||publicLobbyStale(room,now))return false;
    if(room.tipoSala==='rapida'&&['1.21','1.22'].includes(room.versionCreacion)&&
       !(Number(room.inicioRapidaEn)>0))return false;
    if(room.tipoSala==='duelo')return Object.keys(room.jugadores||{}).length===2;
    const deadline=publicMatchDeadline(room);
    return deadline!==null&&now>=deadline;
  }
  function publicCanJoin(room,mode,now=Date.now()) {
    if(!PUBLIC_MODES.includes(mode)||!room||room.tipoSala!==mode||
       room.estado!=='esperando'||expired(room.creadaEn,now)||
       !Number(room.creadaEn)||Number(room.creadaEn)>now+15000||
       now-Number(room.creadaEn)>PUBLIC_WAIT_LIMIT_MS)return false;
    const players=Object.values(room.jugadores||{});
    const cap=mode==='duelo'?2:MAX_PLAYERS;
    if(players.length>=cap||room.maxJugadores!==cap||
       !room.jugadores?.[room.creadorUid]?.conectado)return false;
    const deadline=publicMatchDeadline(room);
    return deadline===null||now<deadline;
  }
  // Selección determinista de ganadores: se conserva la regla original de
  // comparación, desempate por bonificación y victoria forzada.
  function roundWinners(players, hands={}, bonusFinalUid=null, forcedWinnerUid=null){
    const living=players.filter(p=>Array.isArray(hands?.[p.uid])&&hands[p.uid].length>0);
    let high=-1,winners=[];
    living.forEach(p=>{
      const card=hands[p.uid][0];
      const value=Number(card?.value??0)+(bonusFinalUid===p.uid?1:0);
      if(value>high){high=value;winners=[p];}
      else if(value===high)winners.push(p);
    });
    const forced=players.find(p=>p.uid===forcedWinnerUid);
    if(forced)winners=[forced];
    return {winners,high,livingCount:living.length};
  }
  function safeName(input) {
    const name = String(input || '').trim().replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g,'');
    if (!name || name.length > 20 || /[<>]/.test(name)) throw new Error('El nombre debe tener entre 1 y 20 caracteres y no incluir < ni >.');
    return name;
  }
  // Clave estable de reserva de nombre (NFKC, sin diferencias de mayúsculas,
  // espacios repetidos ni acentos de composición). La clave no contiene
  // caracteres prohibidos por Realtime Database.
  function nameKey(value) {
    const normalized=safeName(value).normalize('NFKC').toLocaleLowerCase('es').replace(/\s+/g,' ');
    return Array.from(new TextEncoder().encode(normalized),byte=>byte.toString(16).padStart(2,'0')).join('');
  }
  root.NexusCore = Object.freeze({beginTurn,MAX_PLAYERS,mandatoryDiscardId,canPlayCard,PUBLIC_MODES,PUBLIC_WAIT_LIMIT_MS,PUBLIC_DISCONNECT_GRACE_MS,publicLobbyStale,QUICK_COUNTDOWN_MS,PUBLIC_LANES,PUBLIC_BUCKET_MS,publicRoomCode,publicRoomCandidates,publicMatchDeadline,publicShouldStart,publicCanJoin,canStartWithPlayers,turnDurationMs,nameKey,ROOM_TTL_MS,REMATCH_MS,allCardIds,twoPlayerExcluded,integerBelow,shuffle,code,cardsForPlayers,expired,rematchDeadline,shouldDelete,rematchOpen,safeName,roundWinners});
})(typeof window !== 'undefined' ? window : globalThis);
