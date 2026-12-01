/* NEXUS: motor autoritativo puro, sin DOM ni Firebase. NO está conectado al cliente.
   Nunca enviar el estado completo a un navegador: utilizar projectForPlayer(). */
export const CARD_IDS=Object.freeze(['01','02','11','12','13','14','15','16','17','18','21','22','23','31','32','33','41','42','43','51','52','61','62','71','72','81','91']);
const EXCLUDED_DUEL=new Set(['01','02','12','13','18','22','33','42','61','71','91']);
const MAX_PLAYERS=8;
const assert=(condition,message)=>{if(!condition)throw new Error(message)};
const value=id=>Number(String(id)[0]);
function secureIndex(limit){
  assert(Number.isInteger(limit)&&limit>0,'Rango aleatorio no válido');
  const buf=new Uint32Array(1),n=0x100000000,threshold=Math.floor(n/limit)*limit;
  assert(globalThis.crypto?.getRandomValues,'Se requiere WebCrypto para barajar');
  do{globalThis.crypto.getRandomValues(buf)}while(buf[0]>=threshold);
  return buf[0]%limit;
}
export function shuffle(source,random=secureIndex){
  const cards=[...source];
  for(let i=cards.length-1;i>0;i--){
    const j=random(i+1);assert(Number.isInteger(j)&&j>=0&&j<=i,'Aleatoriedad inválida');
    [cards[i],cards[j]]=[cards[j],cards[i]];
  }
  return cards;
}
export function deckForPlayers(count){
  assert(Number.isInteger(count)&&count>=2&&count<=MAX_PLAYERS,'Jugadores fuera de rango');
  return count===2?CARD_IDS.filter(id=>!EXCLUDED_DUEL.has(id)):[...CARD_IDS];
}
const activePlayers=s=>s.players.filter(p=>(s.game.hands[p.uid]||[]).length>0);
function addEvent(s,text,cardId=null,actorUid=null){
  s.game.history.push({text,cardId,actorUid});
  if(s.game.history.length>250)s.game.history.shift();
}
const pick=s=>s.players.map(p=>p.uid);
function draw(s,uid){
  const card=s.game.deck.pop();
  assert(card,'No quedan cartas para robar');
  s.game.hands[uid].push(card);
}
function setTurn(s,uid,now){
  const g=s.game;
  g.turnUid=uid;g.drawn=false;g.played=false;
  delete g.protected[uid];
  g.turnStartedAt=now;
  draw(s,uid);g.drawn=true;
}
function startRound(s,random,now){
  const cards=shuffle(deckForPlayers(s.players.length),random);
  const g=s.game;
  g.deck=cards;g.burned=cards.pop();g.hands={};g.playedCards=[];g.history=Array.isArray(g.history)?g.history:[];
  g.protected={};g.finalBonusUid=null;g.bets={};g.forcedWinnerUid=null;
  g.pending=null;g.privatePeeks={};
  s.players.forEach(p=>{g.hands[p.uid]=[cards.pop()]});
  setTurn(s,s.players[random(s.players.length)].uid,now);
}
export function createMatch(players,options={},random=secureIndex,now=Date.now()){
  assert(Array.isArray(players)&&players.length>=2&&players.length<=MAX_PLAYERS,'Se requieren 2–8 jugadores');
  assert(new Set(players.map(p=>p.uid)).size===players.length,'UID de participante repetido');
  players.forEach(p=>{
    assert(typeof p.uid==='string'&&p.uid.length>0,'UID inválido');
    assert(typeof p.name==='string'&&p.name.trim().length>0&&p.name.length<=20,'Nombre inválido');
  });
  const target=Number(options.targetPoints??5),turnMs=Number(options.turnMs??60000);
  assert(Number.isInteger(target)&&target>=1&&target<=20,'Objetivo de puntos inválido');
  assert(turnMs===60000||turnMs===120000||turnMs===0,'Duración de turno no válida');
  const s={
    status:'playing',version:0,targetPoints:target,turnMs,
    players:players.map(p=>({uid:p.uid,name:p.name,connected:p.connected!==false,score:0})),
    game:{round:1,deck:[],burned:null,hands:{},playedCards:[],history:[],
      protected:{},bets:{},privatePeeks:{},finalBonusUid:null,forcedWinnerUid:null,
      turnUid:null,drawn:false,played:false,pending:null,paused:false,turnStartedAt:now}
  };
  startRound(s,random,now);return s;
}
export function projectForPlayer(state,uid){
  assert(state&&state.players?.some(p=>p.uid===uid),'Participante no autorizado');
  const g=state.game;
  return {
    status:state.status,version:state.version,targetPoints:state.targetPoints,turnMs:state.turnMs,
    round:g.round,turnUid:g.turnUid,turnStartedAt:g.turnStartedAt,
    deckCount:g.deck.length,pending:g.pending?{
      defenderUid:g.pending.defenderUid,attackerUid:g.pending.attackerUid,
      expiresAt:g.pending.expiresAt
    }:null,
    players:state.players.map(p=>({
      uid:p.uid,name:p.name,connected:p.connected,score:p.score,
      cardsCount:(g.hands[p.uid]||[]).length,
      protected:!!g.protected[p.uid]
    })),
    playedCards:g.playedCards.map(p=>({uid:p.uid,cardId:p.cardId})),
    recentEvents:g.history.slice(-10),history:g.history.slice(-250),
    hand:[...(g.hands[uid]||[])],
    privatePeeks:(g.privatePeeks[uid]||[]).map(p=>({...p}))
  };
}
function eligible(s,uid,allowProtected=false,exclude=[]){
  return activePlayers(s).map(p=>p.uid)
    .filter(id=>id!==uid&&!exclude.includes(id)&&(allowProtected||!s.game.protected[id]));
}
function targetFor(s,uid,requested,allowProtected=false,exclude=[]){
  const possibilities=eligible(s,uid,allowProtected,exclude);
  if(!possibilities.length)return null;
  assert(possibilities.includes(requested),'Objetivo inválido o protegido');
  return requested;
}
function discarded(s,uid,cardId){
  s.game.playedCards.push({uid,cardId});
}
function eliminate(s,uid){
  const g=s.game;
  const held=g.hands[uid]?.[0];
  if(!held)return false;
  if((held==='02'||held==='18')&&g.deck.length){
    discarded(s,uid,held);g.hands[uid]=[g.deck.pop()];
    addEvent(s,'Un jugador se salvó descartando su defensa.',held,uid);
    return false;
  }
  discarded(s,uid,held);g.hands[uid]=[];return true;
}
function compare(s,actor,target,rule){
  const g=s.game,a=g.hands[actor]?.[0],b=g.hands[target]?.[0];
  if(!a||!b)return;
  if(value(a)===value(b)){addEvent(s,'Comparación empatada.');return}
  const loser=rule==='higher'
    ?(value(a)>value(b)?actor:target)
    :(value(a)<value(b)?actor:target);
  eliminate(s,loser);
  addEvent(s,'Se resolvió la comparación de cartas.',null,actor);
}
function winners(s){
  const g=s.game,living=activePlayers(s);
  if(g.forcedWinnerUid)return s.players.filter(p=>p.uid===g.forcedWinnerUid);
  let high=-1,all=[];
  for(const p of living){
    const cards=g.hands[p.uid];
    const score=value(cards[0])+(g.finalBonusUid===p.uid?1:0);
    if(score>high){high=score;all=[p]}
    else if(score===high)all.push(p);
  }
  return all;
}
function finishRoundIfNeeded(s,random,now){
  const g=s.game,living=activePlayers(s);
  if(living.length>1&&g.deck.length>0&&!g.forcedWinnerUid)return false;
  const result=winners(s);
  // Solo al cerrar la ronda se hace pública la carta quemada.
  // Nunca se incluye en la proyección mientras el mazo siga en juego.
  addEvent(s,'Carta quemada revelada al terminar la ronda: '+String(g.burned),g.burned);
  if(result.length===1){
    const winner=result[0];
    winner.score++;
    for(const [target,bonus] of Object.entries(g.bets))
      if(target===winner.uid&&bonus!==winner.uid){
        const person=s.players.find(p=>p.uid===bonus);
        if(person)person.score++;
      }
    addEvent(s,winner.name+' gana la ronda.');
    let objective=s.targetPoints;
    const atObjective=()=>s.players.filter(p=>p.score>=objective);
    while(atObjective().length>1&&objective<1000)objective++;
    s.targetPoints=objective;
    const winningPlayers=atObjective();
    if(winningPlayers.length===1){
      s.status='finished';g.turnUid=null;addEvent(s,winningPlayers[0].name+' gana la partida.');return true;
    }
  }else addEvent(s,'La ronda termina sin ganador.');
  g.round++;startRound(s,random,now);return true;
}
function nextTurn(s,actor,random,now){
  if(finishRoundIfNeeded(s,random,now))return;
  const order=pick(s),index=order.indexOf(actor);
  assert(index>=0,'Jugador no inscrito');
  const next=Array.from({length:order.length},(_,n)=>order[(index+n+1)%order.length])
    .find(uid=>s.game.hands[uid]?.length>0);
  assert(next,'No queda un siguiente jugador');
  setTurn(s,next,now);
}
export function applyGameAction(state,actorUid,command,random=secureIndex,now=Date.now()){
  assert(state?.status==='playing'&&state.game,'Partida no disponible');
  assert(state.players.some(p=>p.uid===actorUid),'No perteneces a la sala');
  assert(command&&typeof command==='object'&&!Array.isArray(command),'Acción inválida');
  const allowed=['type','expectedVersion','cardId','targetUid','secondTargetUid','guess','rule'];
  assert(Object.keys(command).every(key=>allowed.includes(key)),'Acción contiene campos prohibidos');
  assert(command.expectedVersion===state.version,'La acción está desactualizada');
  const s=structuredClone(state),g=s.game;
  if(command.type==='redirect'){
    assert(!g.paused,'La partida está pausada');
    assert(g.pending?.expiresAt>now,'La respuesta de Zevran ha caducado');
    assert(g.pending?.defenderUid===actorUid,'Solo el defensor responde a Zevran');
    const chosen=targetFor(s,g.pending.attackerUid,command.targetUid,false,[g.pending.defenderUid]);
    assert(chosen!==null,'No hay objetivo alternativo');
    compare(s,g.pending.attackerUid,chosen,g.pending.rule);
    g.pending=null;
    nextTurn(s,g.turnUid,random,now);s.version++;return s;
  }
  assert(command.type==='play','Solo se aceptan jugadas o respuestas especiales');
  assert(!g.pending,'Hay una reacción de Zevran pendiente');
  assert(!g.paused,'La partida está pausada');
  assert(g.turnUid===actorUid&&g.drawn&&!g.played,'No es tu turno o la carta ya está jugada');
  if(s.turnMs>0)assert(now-g.turnStartedAt<=s.turnMs,'El tiempo del turno ha terminado');
  const hand=g.hands[actorUid];
  assert(hand.length===2,'El jugador debe tener dos cartas');
  const id=String(command.cardId);
  assert(CARD_IDS.includes(id)&&hand.includes(id),'Carta ajena o inexistente');
  if(hand.includes('72')&&hand.some(c=>value(c)===5||value(c)===6))
    assert(id==='72','Debes descartar obligatoriamente Elowen');
  hand.splice(hand.indexOf(id),1);discarded(s,actorUid,id);
  const remaining=hand[0],v=value(id);
  g.played=true;
  const target=() => targetFor(s,actorUid,command.targetUid,false);
  if(id==='01'){
    const selected=targetFor(s,actorUid,command.targetUid,true);
    if(selected)g.bets[selected]=actorUid;
  }else if(id==='18'){
    addEvent(s,'Kaelen se ha descartado sin usar ninguna habilidad activa.',id,actorUid);
  }else if(v===1){
    const selected=target();
    if(selected){
      const guess=Number(command.guess);
      assert(Number.isInteger(guess)&&guess>=0&&guess<=9&&guess!==1&&
        !(id==='13'&&guess===8),'Valor adivinado no permitido');
      if(value(g.hands[selected][0])===guess)eliminate(s,selected);
    }
    if(id==='12'){
      for(const player of s.players){
        const held=g.hands[player.uid]?.[0];
        if(held==='01'){
          discarded(s,player.uid,held);
          g.hands[player.uid]=g.deck.length?[g.deck.pop()]:[];
        }
      }
    }
  }else if(v===2){
    const first=target();
    if(first){
      const ids=[first];
      if(id==='22'){
        const possible=eligible(s,actorUid,false,ids);
        if(possible.length&&command.secondTargetUid!==undefined){
          assert(possible.includes(command.secondTargetUid),'Segundo objetivo inválido de Orien');
          ids.push(command.secondTargetUid);
        }
      }
      g.privatePeeks[actorUid]=ids.map(id=>({
        targetUid:id,cardId:g.hands[id][0],observedVersion:s.version+1
      }));
    }
  }else if(v===3||id==='71'){
    const selected=target(),rule=id==='71'?'higher':(id==='33'?command.rule:'lower');
    assert(rule==='higher'||rule==='lower','Regla de comparación inválida');
    if(selected){
      const defenderCard=g.hands[selected]?.[0];
      if(defenderCard==='33'&&eligible(s,actorUid,false,[selected]).length>0){
        g.pending={attackerUid:actorUid,defenderUid:selected,rule,expiresAt:now+90000};
        addEvent(s,'Zevran puede redirigir una comparación.',id,actorUid);
      }else compare(s,actorUid,selected,rule);
    }
  }else if(v===4){
    g.protected[actorUid]=true;
    if(id==='42')g.finalBonusUid=actorUid;
  }else if(v===5){
    const selected=target();
    if(selected){
      const held=g.hands[selected]?.[0];
      if(value(held)===5)g.forcedWinnerUid=actorUid;
      else if(held){
        discarded(s,selected,held);
        g.hands[selected]=held==='81'?[]:(g.deck.length?[g.deck.pop()]:[]);
      }
    }
  }else if(id==='61'){
    const selected=target();
    if(selected){
      const hold=g.hands[selected]?.[0];
      if(hold){g.hands[selected]=[g.hands[actorUid][0]];g.hands[actorUid]=[hold]}
    }
  }else if(id==='62'){
    const alive=activePlayers(s);
    const pool=shuffle(alive.map(p=>g.hands[p.uid][0]),random);
    alive.forEach((p,i)=>{g.hands[p.uid]=[pool[i]]});
    g.privatePeeks={};
  }else if(id==='72'){
    // Elegir esta carta es suficiente; si acompaña a un 5/6, era obligatoria.
  }else if(id==='81'){
    g.hands[actorUid]=[];
  }else if(id==='91'){
    const selected=target();
    if(selected){
      const held=g.hands[selected]?.[0];
      if(held==='62')g.hands[actorUid]=[];
      else if(held==='81'){}
      else eliminate(s,selected);
    }
  }
  addEvent(s,'Carta jugada ('+id+').',id,actorUid);
  if(!g.pending)nextTurn(s,actorUid,random,now);
  s.version++;
  return s;
}
export function applyTimeout(state,random=secureIndex,now=Date.now()){
  assert(state?.status==='playing','Partida no disponible');
  const s=structuredClone(state),g=s.game;
  if(g.pending){
    assert(now>=g.pending.expiresAt,'La reacción todavía dispone de tiempo');
    const options=eligible(s,g.pending.attackerUid,false,[g.pending.defenderUid]);
    if(options.length)compare(s,g.pending.attackerUid,options[0],g.pending.rule);
    g.pending=null;
    nextTurn(s,g.turnUid,random,now);
  }else{
    assert(s.turnMs>0&&now>=g.turnStartedAt+s.turnMs,'El turno no ha terminado');
    const expired=g.turnUid;
    g.hands[expired]=[];
    addEvent(s,'Turno agotado; jugador eliminado de la ronda.',null,expired);
    nextTurn(s,expired,random,now);
  }
  s.version++;
  return s;
}

/* En partidas privadas sin cronómetro, una ausencia prolongada del jugador activo
 * no puede bloquear la sala indefinidamente. El servidor comprueba la presencia.
 * Esta operación nunca está expuesta como comando público de un navegador. */
export function applyAbandonedTurn(state,uid,random=secureIndex,now=Date.now()){
  assert(state?.status==='playing'&&state.game?.turnUid===uid,'No hay un turno abandonado');
  assert(!state.game.pending,'Debe resolverse antes la reacción de Zevran');
  assert(state.turnMs===0,'Solo se omiten turnos sin temporizador');
  assert(state.players.some(p=>p.uid===uid&&!p.connected),'El jugador sigue conectado');
  const next=structuredClone(state);
  next.game.hands[uid]=[];
  addEvent(next,'El jugador desconectado pierde su turno y queda eliminado de esta ronda.',null,uid);
  nextTurn(next,uid,random,now);
  next.version++;
  return next;
}
