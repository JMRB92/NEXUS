import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
const source=readFileSync('nexus-core.js','utf8');
const sandbox={window:{crypto:webcrypto},TextEncoder,crypto:webcrypto};
vm.runInNewContext(source,sandbox);
const Core=sandbox.window.NexusCore;
const make=(cards=['A','B'])=>({estado:'jugando',turnoUid:'u1',
 cartaRobada:false,cartaJugada:false,manos:{u1:['HELD'],u2:['OTHER']},mazo:[...cards]});
test('primer turno recibe una segunda carta automáticamente y solo una vez',()=>{
 const g=make();
 assert.equal(Core.beginTurn(g),true);
 assert.equal(g.manos.u1.length,2);
 assert.equal(g.manos.u1[1],'B');
 assert.equal(g.mazo.length,1);
 assert.equal(g.cartaRobada,true);
 assert.equal(Core.beginTurn(g),false);
 assert.equal(g.mazo.length,1);
});
test('turno siguiente roba una carta sin alterar al anterior',()=>{
 const g=make(['A','B','C']);
 assert.equal(Core.beginTurn(g),true);
 g.manos.u1=['HELD'];g.turnoUid='u2';g.cartaRobada=false;g.cartaJugada=false;
 assert.equal(Core.beginTurn(g),true);
 assert.equal(g.manos.u1.length,1);
 assert.equal(g.manos.u2.length,2);
 assert.equal(g.mazo.length,1);
});
test('no roba si la partida terminó, ya se jugó, la mano es inválida o no hay mazo',()=>{
 const ended=make();ended.estado='finalizada';assert.equal(Core.beginTurn(ended),false);
 const used=make();used.cartaJugada=true;assert.equal(Core.beginTurn(used),false);
 const bad=make();bad.manos.u1=[];assert.equal(Core.beginTurn(bad),false);
 const empty=make([]);assert.equal(Core.beginTurn(empty),false);
 assert.equal(empty.cartaRobada,false);
});
test('última carta disponible se roba una sola vez',()=>{
 const g=make(['FINAL']);
 assert.equal(Core.beginTurn(g),true);
 assert.equal(g.mazo.length,0);
 assert.equal(Core.beginTurn(g),false);
 assert.equal(g.manos.u1[1],'FINAL');
});
test('interfaz: sin botones manuales y con aviso integrado y color propio',()=>{
 const html=readFileSync('index.html','utf8');
 const app=readFileSync('app.js','utf8');
 const css=readFileSync('styles.css','utf8');
 assert.equal(/id=["']btn-(?:robar|pasar)["']/.test(html),false);
 assert.equal(/id=["']barra-acciones["']/.test(html),false);
 assert.ok(html.includes('id="panel-mi-mano"'));
 assert.ok(html.includes('id="panel-reaccion-zevran"'));
 assert.ok(html.includes('id="estado-barra"'));
 assert.ok(app.includes('Core.beginTurn(g)'));
 assert.ok((app.match(/Core\.beginTurn\(game\)/g)||[]).length>=2);
 assert.ok(css.includes('hand-panel.is-my-turn'));
 assert.ok(css.includes('nexus-your-turn'));
 assert.ok(app.includes('recoverCompletedTurn'));
});

test('sala sin aforo elegido: iniciar con 2 conectados y permitir hasta 8',()=>{
  const roster=count=>Object.fromEntries(Array.from({length:count},(_,i)=>['u'+i,{conectado:true}]));
  assert.equal(Core.MAX_PLAYERS,8);
  assert.equal(Core.canStartWithPlayers(roster(1)),false);
  assert.equal(Core.canStartWithPlayers(roster(2)),true);
  assert.equal(Core.canStartWithPlayers(roster(4)),true);
  assert.equal(Core.canStartWithPlayers(roster(8)),true);
  assert.equal(Core.canStartWithPlayers(roster(9)),false);
  const offline=roster(3);offline.u1.conectado=false;
  assert.equal(Core.canStartWithPlayers(offline),false);
});
test('mazo especial de dos, mazo completo desde tres jugadores',()=>{
  assert.equal(Core.cardsForPlayers(2).length,16);
  assert.equal(Core.cardsForPlayers(3).length,27);
  assert.equal(Core.cardsForPlayers(8).length,27);
});
test('temporizadores de 1 y 2 minutos y compatibilidad antigua',()=>{
  assert.equal(Core.turnDurationMs(60000),60000);
  assert.equal(Core.turnDurationMs(120000),120000);
  assert.equal(Core.turnDurationMs(undefined),120000);
  assert.equal(Core.turnDurationMs(45000),120000);
  const app=readFileSync('app.js','utf8');
  const html=readFileSync('index.html','utf8');
  assert.equal(html.includes('id="numero-jugadores"'),false);
  assert.ok(html.includes('value="60"')&&html.includes('value="120"'));
  assert.ok(app.includes("maxJugadores:publicMode==='duelo'?2:Core.MAX_PLAYERS"));
  assert.ok(app.includes('Core.canStartWithPlayers(data.jugadores)'));
  assert.ok(app.includes('Core.turnDurationMs(g.duracionTurnoMs)'));
  assert.equal(app.includes('g.tiempoRestanteMs=120000'),false);
});

test('inicio sin botón de efectos y sala con un único botón Invitar jugadores',()=>{
  const html=readFileSync('index.html','utf8');
  const app=readFileSync('app.js','utf8');
  const css=readFileSync('styles.css','utf8');
  assert.equal(html.includes('id="btn-animaciones-inicio"'),false);
  assert.ok(html.includes('id="btn-animaciones-juego"'));
  assert.ok(html.includes('id="btn-invitar-jugadores"'));
  assert.ok(!html.includes('id="btn-copiar-codigo"'));
  assert.ok(!html.includes('id="btn-copiar-enlace"'));
  assert.ok(html.includes('id="aviso-invitacion"'));
  assert.ok(app.includes("url.searchParams.set('sala',code)"));
  assert.ok(app.includes("navigator.clipboard.writeText(url)"));
  assert.ok(app.includes("addEventListener('click',invitePlayers)"));
  assert.ok(css.includes('#btn-invitar-jugadores.invite-button'));
});

test('emparejamiento público: solo salas abiertas con plazas y anfitrión conectado',()=>{
  const roster=(num,connected=true)=>Object.fromEntries(
    Array.from({length:num},(_,i)=>['u'+i,{nombre:'Jugador '+i,uid:'u'+i,conectado:connected,unidoEn:1000+i*1000}]));
  const now=100000;
  const room=(mode,num)=>({tipoSala:mode,estado:'esperando',
    creadaEn:50000,creadorUid:'u0',maxJugadores:mode==='duelo'?2:8,
    jugadores:roster(num)});
  assert.equal(Core.publicCanJoin(room('rapida',1),'rapida',now),true);
  assert.equal(Core.publicCanJoin(room('rapida',7),'rapida',now),false); // espera de 60 s agotada
  assert.equal(Core.publicCanJoin(room('duelo',1),'duelo',now),true);
  assert.equal(Core.publicCanJoin(room('duelo',2),'duelo',now),false);
  assert.equal(Core.publicCanJoin(room('rapida',1),'duelo',now),false);
  const closed=room('rapida',1);closed.estado='jugando';
  assert.equal(Core.publicCanJoin(closed,'rapida',now),false);
  const offline=room('rapida',1);offline.jugadores.u0.conectado=false;
  assert.equal(Core.publicCanJoin(offline,'rapida',now),false);
});
test('cuenta atrás rápida de 60 segundos desde el segundo participante conectado',()=>{
 const room={tipoSala:'rapida',jugadores:{
  host:{conectado:true,unidoEn:100000},
  rival:{conectado:true,unidoEn:104000}}};
 assert.equal(Core.publicMatchDeadline(room),164000);
 room.jugadores.third={conectado:true,unidoEn:110000};
 assert.equal(Core.publicMatchDeadline(room),164000);
 room.jugadores.rival.conectado=false;
 assert.equal(Core.publicMatchDeadline(room),170000);
 room.jugadores.third.conectado=false;
 assert.equal(Core.publicMatchDeadline(room),null);
 assert.equal(Core.publicMatchDeadline({tipoSala:'duelo',jugadores:room.jugadores}),null);
});
test('la interfaz pública mantiene las salas privadas y el índice no expone las manos',()=>{
 const html=readFileSync('index.html','utf8');
 const app=readFileSync('app.js','utf8');
 const rules=JSON.parse(readFileSync('firebase-rules.json','utf8')).rules;
 assert.ok(html.includes('id="btn-partida-rapida"'));
 assert.ok(html.includes('id="btn-duelo-aleatorio"'));
 assert.ok(html.includes('id="pantalla-emparejamiento"'));
 assert.ok(html.includes('id="btn-crear-partida"'));
 assert.ok(html.includes('id="btn-unirse-partida"'));
 assert.equal(app.includes('emparejamientos/'),false);
 assert.ok(app.includes('Core.publicMatchDeadline'));
 assert.ok(app.includes('Core.publicCanJoin'));
 assert.equal(Object.hasOwn(rules,'emparejamientos'),false);
 assert.ok(app.includes('Core.publicRoomCandidates'));
 assert.ok(app.includes('Core.publicRoomCode'));
 assert.ok(app.includes('options.candidateCode'));
 assert.ok(app.includes('Core.publicShouldStart(data,serverNow())'));
});

test('inicio público automático solo cuando toca: duelo inmediato y rápida después de 60 s',()=>{
  const roster={
    a:{conectado:true,unidoEn:100000},
    b:{conectado:true,unidoEn:110000}
  };
  const room={estado:'esperando',tipoSala:'rapida',jugadores:roster};
  assert.equal(Core.publicShouldStart(room,110000),false);
  assert.equal(Core.publicShouldStart(room,169999),false);
  assert.equal(Core.publicShouldStart(room,170000),true);
  room.tipoSala='duelo';
  assert.equal(Core.publicShouldStart(room,110000),true);
  room.jugadores.b.conectado=false;
  assert.equal(Core.publicShouldStart(room,170000),false);
  room.jugadores.b.conectado=true;
  room.estado='jugando';
  assert.equal(Core.publicShouldStart(room,180000),false);
});

test('códigos públicos deterministas, separados por modo y con formato válido',()=>{
 const now=Date.now(),a=Core.publicRoomCandidates('rapida',now),b=Core.publicRoomCandidates('duelo',now);
 assert.equal(a.length,Core.PUBLIC_LANES*4);
 assert.equal(b.length,Core.PUBLIC_LANES*4);
 assert.equal(new Set([...a,...b]).size,a.length+b.length);
 assert.ok(a.every(code=>/^[A-HJ-NP-Z2-9]{6}$/.test(code)));
 assert.ok(b.every(code=>/^[A-HJ-NP-Z2-9]{6}$/.test(code)));
 assert.ok(a.includes(Core.publicRoomCode('rapida',now,0)));
 assert.ok(!b.includes(Core.publicRoomCode('rapida',now,0)));
 const minute=now+1000;
 if(Math.floor(now/Core.PUBLIC_BUCKET_MS)===Math.floor(minute/Core.PUBLIC_BUCKET_MS))
   assert.equal(Core.publicRoomCode('duelo',now,3),Core.publicRoomCode('duelo',minute,3));
});
test('búsqueda sin permisos adicionales y sin mensajes técnicos en la interfaz',()=>{
 const app=readFileSync('app.js','utf8');
 const html=readFileSync('index.html','utf8');
 assert.equal(app.includes('emparejamientos/'),false);
 assert.equal(app.includes('El índice de partidas públicas'),false);
 assert.equal(app.includes('Publica el apartado'),false);
 assert.ok(app.includes('No hemos podido conectar con otros jugadores.'));
 assert.ok(html.includes('NEXUS · v1.21'));
});

test('Elowen debe descartarse obligatoriamente cuando hay 5 o 6',()=>{
 const cards=(...ids)=>ids.map(id=>({id,value:Number(id[0])}));
 for(const other of ['51','52','61','62']){
   const hand=cards('72',other);
   assert.equal(Core.mandatoryDiscardId(hand),'72');
   assert.equal(Core.canPlayCard(hand,0),true);
   assert.equal(Core.canPlayCard(hand,1),false);
 }
 assert.equal(Core.mandatoryDiscardId(cards('72','14')),null);
 assert.equal(Core.canPlayCard(cards('72','14'),1),true);
 assert.equal(Core.canPlayCard(cards('72'),5),false);
 const app=readFileSync('app.js','utf8');
 assert.ok(app.includes('if(!Core.canPlayCard(hand,index))'));
});
test('la hora de inicio rápido es fija incluso tras desconexiones',()=>{
 const room={tipoSala:'rapida',versionCreacion:'1.21',estado:'esperando',
   creadaEn:50000,inicioRapidaEn:100000,
   jugadores:{a:{conectado:true,unidoEn:90000},b:{conectado:true,unidoEn:95000}}};
 assert.equal(Core.publicMatchDeadline(room),160000);
 assert.equal(Core.publicShouldStart(room,159999),false);
 assert.equal(Core.publicShouldStart(room,160000),true);
 room.jugadores.b.conectado=false;
 assert.equal(Core.publicMatchDeadline(room),160000);
 assert.equal(Core.publicShouldStart(room,160000),false);
 room.jugadores.b.conectado=true;
 delete room.inicioRapidaEn;
 assert.equal(Core.publicShouldStart(room,160000),false);
});
test('búsqueda pública caduca y se da margen a desconexiones',()=>{
 const now=1000000,room={tipoSala:'rapida',estado:'esperando',creadaEn:now-10000};
 assert.equal(Core.publicLobbyStale(room,now),false);
 room.creadaEn=now-Core.PUBLIC_WAIT_LIMIT_MS;
 assert.equal(Core.publicLobbyStale(room,now),true);
 room.estado='jugando';
 assert.equal(Core.publicLobbyStale(room,now),false);
 assert.equal(Core.PUBLIC_DISCONNECT_GRACE_MS,20000);
 const app=readFileSync('app.js','utf8');
 assert.ok(app.includes('removeDisconnectedPublicPlayers'));
 assert.ok(app.includes('ensureQuickCountdown'));
 assert.ok(app.includes('closeExpiredPublicLobby'));
 assert.ok(app.includes("const timerOption=publicMode?'60'"));
});

test('reparto sin duplicados de cartas para 2–8 jugadores en 400 partidas',()=>{
 for(let players=2;players<=8;players++){
   const official=Core.cardsForPlayers(players);
   assert.equal(new Set(official).size,official.length);
   for(let iteration=0;iteration<50;iteration++){
     const deck=Core.shuffle(official);
     assert.equal(deck.length,players===2?16:27);
     assert.equal(new Set(deck).size,deck.length);
     const burned=deck.pop(),hands={},uids=[];
     for(let i=0;i<players;i++){
       const uid='u'+i;uids.push(uid);hands[uid]=[{id:deck.pop()}];
     }
     const g={estado:'jugando',turnoUid:uids[0],cartaRobada:false,cartaJugada:false,mazo:deck,manos:hands};
     assert.equal(Core.beginTurn(g),true);
     assert.equal(Core.beginTurn(g),false);
     assert.equal(g.manos[uids[0]].length,2);
     const cards=[burned,...deck,...Object.values(hands).flat()].map(x=>x?.id||x);
     assert.equal(new Set(cards).size,official.length);
   }
 }
});
test('desempates y bonificación final con ganador forzoso',()=>{
 const players=[{uid:'a'},{uid:'b'},{uid:'c'}];
 const hands={a:[{value:4,id:'42'}],b:[{value:5,id:'51'}],c:[]};
 const standard=Core.roundWinners(players,hands);
 assert.deepEqual(Array.from(standard.winners,x=>x.uid),['b']);
 const tie=Core.roundWinners(players,hands,'a');
 assert.deepEqual(Array.from(tie.winners,x=>x.uid),['a','b']);
 const forced=Core.roundWinners(players,hands,'a','b');
 assert.deepEqual(Array.from(forced.winners,x=>x.uid),['b']);
});
test('normalización de nombres y límite de caracteres',()=>{
 assert.equal(Core.nameKey('  ÁLEX  '),Core.nameKey('A\u0301lex'));
 assert.throws(()=>Core.safeName('<script>'));
 assert.throws(()=>Core.safeName(''));
 assert.equal(Core.safeName('Jugador 2'),'Jugador 2');
});

test('modo seguro: se activa con endpoint y jamás vuelve al motor legado',()=>{
  const html=readFileSync('index.html','utf8');
  const app=readFileSync('app.js','utf8');
  const bridge=readFileSync('authority-ui.mjs','utf8');
  const client=readFileSync('authority/client.mjs','utf8');
  assert.ok(html.includes('authority-config.js?v=122'));
  assert.ok(app.includes("import('./authority-ui.mjs')"));
  assert.ok(app.includes('window.NEXUS_AUTHORITY_ENDPOINT.trim()'));
  assert.ok(app.includes("return;\n  }\n  const $ = id"));
  assert.ok(bridge.includes('NexusAuthorityClient'));
  assert.ok(bridge.includes("setInterval(()=>{refresh()"));
  assert.ok(client.includes("authorization")||client.includes('Authorization'));
  assert.equal(bridge.includes("firebase.database().ref('salas"),false);
  assert.equal(bridge.includes('window.FIREBASE_CONFIG.databaseURL'),false);
});
