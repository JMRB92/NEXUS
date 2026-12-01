/* NEXUS — interfaz del modo autoritativo.
 * Solo se carga con NEXUS_AUTHORITY_ENDPOINT configurado.
 * En caso de error nunca vuelve al motor Firebase que almacena manos visibles.
 */
import {NexusAuthorityClient} from './authority/client.mjs';
import {CARD_IDS,cardPresentation} from './authority/catalog.mjs';
const $=id=>document.getElementById(id);
const show=(id)=>{
  document.querySelectorAll('section.screen').forEach(el=>el.classList.toggle('hidden',el.id!==id));
};
const node=(tag,text,className)=>{
  const el=document.createElement(tag);
  if(text!==undefined&&text!==null)el.textContent=String(text);
  if(className)el.className=className;
  return el;
};
const clock=ms=>{
  const seconds=Math.max(0,Math.ceil(ms/1000));
  return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
};
const localSet=(key,value)=>{try{localStorage.setItem(key,value)}catch{}};
const localGet=key=>{try{return localStorage.getItem(key)}catch{return null}};
let client=null,auth=null,uid='',currentCode='',view=null,matchMode='',matchEpoch=0;
let working=false,polling=false,pendingReentry=false,previousHandKey='',reactionKey='',lastFinalKey='',lastPeekKey='';
let toastTimer=null,choiceCancel=null,initializationComplete=false;
function message(text,error=false){
  const host=$('mensaje-global');if(!host)return;
  host.textContent=String(text||'');
  host.classList.toggle('error',!!error);
  if(toastTimer)clearTimeout(toastTimer);
  if(text)toastTimer=setTimeout(()=>{if(host.textContent===text)host.textContent=''},7000);
}
function report(error,context='No se pudo completar la acción'){
  console.error('NEXUS autoridad',context,error);
  message(context+'. '+String(error?.message||'Comprueba la conexión e inténtalo otra vez.'),true);
}
function enable(id,enabled){if($(id))$(id).disabled=!enabled}
function isPublic(mode){return mode==='duelo'||mode==='rapida'}
async function user(){
  const signed=auth.currentUser||(await auth.signInAnonymously()).user;
  uid=signed.uid;
  return signed;
}
async function withBusy(fn){
  if(working)return;
  working=true;
  try{await fn()}catch(error){report(error)}finally{working=false}
}
function selectScreen(name){show('pantalla-'+name)}
function saveName(name){localSet('nexus.authority.name',name)}
function nameFrom(id){
  const value=String($(id)?.value||'').trim();
  if(!value||value.length>20||/[<>]/.test(value))throw new Error('Escribe un nombre de entre 1 y 20 caracteres.');
  saveName(value);return value;
}
function currentInviteLink(){
  if(!currentCode)throw new Error('No hay ninguna sala abierta');
  const url=new URL(window.location.pathname,window.location.origin);
  url.searchParams.set('sala',currentCode);
  return url.href;
}
async function invite(){
  try{
    const url=currentInviteLink();
    try{await navigator.clipboard.writeText(url);message('Enlace copiado. Los invitados solo escribirán su nombre.')}
    catch{window.prompt('Copia este enlace para invitar jugadores:',url)}
  }catch(error){report(error,'No se pudo preparar la invitación')}
}
function beginRoom(next,code){
  if(choiceCancel)choiceCancel();
  currentCode=code||next.code;
  view=next;
  pendingReentry=false;previousHandKey='';reactionKey='';lastFinalKey='';lastPeekKey='';
  localSet('nexus.authority.code',currentCode);
  render();
}
async function createRoom(){
  await withBusy(async()=>{
    await user();
    const name=nameFrom('nombre-creador');
    const points=Number($('puntos-objetivo').value);
    const option=$('temporizador-activo').value;
    if(!Number.isInteger(points)||points<1||points>20)throw new Error('Elige entre 1 y 20 puntos');
    const turnMs=option==='no'?0:Number(option)*1000;
    for(let i=0;i<10;i++){
      const code=window.NexusCore.code();
      try{
        beginRoom(await client.create(code,'privada',name,{targetPoints:points,turnMs}),code);
        message('Sala creada. Invita a los demás jugadores.');return;
      }catch(error){if(error.status!==409)throw error}
    }
    throw new Error('No se pudo obtener un código libre');
  });
}
async function joinRoom(code=null){
  await withBusy(async()=>{
    await user();
    const chosen=String(code||$('codigo-partida').value||'').trim().toUpperCase();
    const name=nameFrom('nombre-jugador');
    try{beginRoom(await client.join(chosen,name),chosen)}
    catch(error){
      if(error.status!==409)throw error;
      const pending=await client.requestReentry(chosen,name);
      if(pending.status!=='pending')throw new Error('No se pudo solicitar la reincorporación');
      currentCode=chosen;pendingReentry=true;view=null;
      localSet('nexus.authority.code',chosen);
      selectScreen('unirse');
      message('Solicitud enviada. El anfitrión debe aceptar el reingreso.');
    }
  });
}
async function beginMatch(mode){
  await withBusy(async()=>{
    await user();
    const name=nameFrom('nombre-emparejamiento');
    const epoch=++matchEpoch;
    enable('btn-buscar-emparejamiento',false);
    try{
      const Core=window.NexusCore;
      const candidates=Core.publicRoomCandidates(mode,Date.now());
      const createCandidates=Array.from({length:Core.PUBLIC_LANES},(_,i)=>
        Core.publicRoomCode(mode,Date.now(),i));
      const next=await client.findPublic(mode,name,candidates,createCandidates,{
        shouldContinue:()=>epoch===matchEpoch&&matchMode===mode,
        onStatus:status=>{if($('estado-emparejamiento'))$('estado-emparejamiento').textContent=status}
      });
      if(next&&epoch===matchEpoch&&matchMode===mode)beginRoom(next,next.code);
    }finally{enable('btn-buscar-emparejamiento',true)}
  });
}
async function send(action,...args){
  if(!currentCode)return;
  const code=currentCode;
  await withBusy(async()=>{
    const result=await client[action](code,...args);
    if(code!==currentCode)return;
    if(result?.players)beginRoom(result,code);
    else await refresh();
  });
}
async function leave(){
  ++matchEpoch;
  if(choiceCancel)choiceCancel();
  if(currentCode&&!pendingReentry)await client.leave(currentCode).catch(error=>console.warn('Salida remota pendiente',error));
  currentCode='';view=null;pendingReentry=false;reactionKey='';previousHandKey='';lastPeekKey='';
  $('modal-mirada-privada')?.classList.add('hidden');
  localSet('nexus.authority.code','');
  $('modal-carta')?.classList.add('hidden');
  $('pantalla-final')?.classList.add('hidden');
  selectScreen('inicio');
}
async function refresh(){
  if(!currentCode||polling)return;
  polling=true;
  const code=currentCode;
  try{
    if(pendingReentry){
      const answer=await client.reentryStatus(code);
      if(code!==currentCode)return;
      if(answer.status==='accepted'){
        pendingReentry=false;
        const next=await client.state(code);
        if(code===currentCode)beginRoom(next,code);
        message('El anfitrión ha aceptado tu reingreso.');
      }else if(answer.status==='rejected'||answer.status==='expired'){
        currentCode='';pendingReentry=false;localSet('nexus.authority.code','');
        message('El reingreso no ha sido aceptado.',true);selectScreen('inicio');
      }
    }else{
      const next=await client.state(code);
      if(code!==currentCode)return;
      if(next.status==='closed'){
        currentCode='';view=null;localSet('nexus.authority.code','');
        selectScreen('inicio');message('La sala ha terminado. Puedes crear otra partida.');return;
      }
      view=next;render();
    }
    $('estado-conexion').textContent='Conectado';
  }catch(error){
    if(code!==currentCode)return;
    $('estado-conexion').textContent='Sin conexión';
    if(error.status===403||error.status===404||error.status===410){
      currentCode='';view=null;pendingReentry=false;
      localSet('nexus.authority.code','');
      selectScreen('inicio');report(error,'Ya no puedes acceder a esta sala');
    }else console.warn('Reconexión segura pendiente',error);
  }finally{polling=false}
}
async function heartbeat(){
  if(!currentCode||pendingReentry||!view)return;
  try{await client.heartbeat(currentCode)}catch(error){console.warn('Presencia no actualizada',error)}
}
function players(){
  return (view?.game?.players||view?.players||[]);
}
function renderLobby(){
  const host=view.hostUid===uid,p=players(),publicMode=isPublic(view.mode);
  $('pantalla-lobby').classList.toggle('is-public',publicMode);
  $('codigo-sala').textContent=currentCode;
  $('estado-lobby').textContent=p.length+' jugadores · máximo '+view.maxPlayers;
  const publicType=$('tipo-sala-publica');
  publicType.classList.toggle('hidden',!publicMode);
  if(publicMode)publicType.textContent=view.mode==='duelo'?'⚔ Duelo aleatorio · 2 jugadores':'⚡ Partida rápida · hasta 8 jugadores';
  const list=$('lista-jugadores');list.replaceChildren();
  p.forEach(player=>{
    const item=node('li',player.name+(player.connected?'':' · desconectado'));
    if(player.uid===view.hostUid)item.appendChild(node('span','ANFITRIÓN','creador'));
    if(!player.connected)item.classList.add('player-offline');
    list.appendChild(item);
  });
  const start=$('btn-iniciar-partida');
  start.classList.toggle('hidden',publicMode);
  start.disabled=!host||p.length<2||p.some(x=>!x.connected);
  start.textContent=host?'Iniciar partida':'Esperando al anfitrión';
  const status=$('estado-partida');
  if(view.mode==='rapida'){
    status.textContent=view.startAt
      ?'La partida empieza en '+clock(view.startAt+60000-Date.now())+' · '+p.length+' jugadores.'
      :'Esperando un segundo jugador para iniciar la cuenta atrás de un minuto.';
  }else if(view.mode==='duelo')status.textContent='Buscando rival para comenzar automáticamente…';
  else status.textContent=p.length<2?'Comparte la invitación. Se necesitan al menos dos jugadores.':
    (host?'Cuando estéis todos, pulsa Iniciar partida.':'Esperando al anfitrión.');
  selectScreen('lobby');
}
function cardButton(id,click){
  const card=cardPresentation(id),button=node('button',null,'playing-card');
  button.type='button';button.title=card.name;
  const img=node('img');img.className='card-image';img.src=card.image;
  img.loading='lazy';img.alt=card.name;
  img.onerror=()=>{img.remove();button.append(node('strong',String(card.value)),node('span',card.name))};
  button.appendChild(img);button.addEventListener('click',click);
  return button;
}
function showCard(id,playAction=null){
  const card=cardPresentation(id),modal=$('modal-carta'),content=$('contenido-modal-carta');
  if(choiceCancel)choiceCancel();
  content.replaceChildren();
  const img=node('img');img.className='modal-card-image';img.src=card.image;img.alt=card.name;
  img.onerror=()=>{img.remove();content.prepend(node('strong',card.name))};
  content.append(img,node('h3',card.name),node('p','Valor: '+card.value),node('p',card.effect));
  if(playAction){
    const button=node('button','Jugar esta carta','primary full');
    button.type='button';button.disabled=!!playAction.disabled;
    button.addEventListener('click',()=>playAction.run());
    content.appendChild(button);
    if(playAction.disabled)content.appendChild(node('p','Debes descartar Elowen (7).','help'));
  }
  modal.classList.remove('hidden');
}
function choose(title,options){
  return new Promise(resolve=>{
    const modal=$('modal-carta'),content=$('contenido-modal-carta');
    content.replaceChildren();
    content.appendChild(node('h3',title));
    const select=node('select');select.className='choice-select';
    const empty=node('option','Selecciona una opción');empty.value='';select.appendChild(empty);
    options.forEach(item=>{const el=node('option',item.label);el.value=String(item.value);select.appendChild(el)});
    const confirm=node('button','Confirmar','primary'),cancel=node('button','Cancelar','secondary');
    confirm.disabled=true;select.addEventListener('change',()=>{confirm.disabled=!select.value});
    const finish=value=>{
      if(!choiceCancel)return;
      choiceCancel=null;modal.classList.add('hidden');resolve(value);
    };
    confirm.addEventListener('click',()=>finish(select.value||null));
    cancel.addEventListener('click',()=>finish(null));
    choiceCancel=()=>finish(null);
    const buttons=node('div',null,'button-row');buttons.append(confirm,cancel);
    content.append(select,buttons);modal.classList.remove('hidden');
    select.focus({preventScroll:true});
  });
}
async function playCard(id){
  if(!view||view.status!=='playing'||view.paused||view.game.turnUid!==uid)return;
  const code=currentCode,gameVersion=view.game.version;
  const g=view.game,hand=g.hand||[];
  if(!hand.includes(id))return;
  if(hand.includes('72')&&hand.some(x=>x[0]==='5'||x[0]==='6')&&id!=='72'){
    message('Debes descartar Elowen (7).',true);return;
  }
  if(id==='72'&&!hand.some(x=>x[0]==='5'||x[0]==='6')){
    if(!window.confirm('¿Quieres descartar Elowen voluntariamente?'))return;
  }
  const value=Number(id[0]),command={};
  const candidates=g.players.filter(p=>p.uid!==uid&&p.cardsCount>0&&!p.protected);
  const targetOptions=(id==='01'?g.players.filter(p=>p.uid!==uid&&p.cardsCount>0):candidates)
    .map(p=>({value:p.uid,label:p.name}));
  const needsTarget=id==='01'||(value===1&&id!=='18')||(value===2)||(value===3)||
    value===5||id==='61'||id==='71'||id==='91';
  if(id==='33'){
    const rule=await choose('Zevran: ¿qué carta se elimina?',[
      {value:'higher',label:'La carta de mayor valor'},
      {value:'lower',label:'La carta de menor valor'}
    ]);
    if(!rule)return;command.rule=rule;
  }
  if(needsTarget&&targetOptions.length){
    const target=targetOptions.length===1?targetOptions[0].value:
      await choose('Elige un objetivo para '+cardPresentation(id).name,targetOptions);
    if(!target)return;
    command.targetUid=target;
    if(id==='22'){
      const second=targetOptions.filter(x=>x.value!==target);
      if(second.length){
        const picked=second.length===1?second[0].value:await choose('Orien: segundo objetivo',second);
        if(picked)command.secondTargetUid=picked;
        // Orien permite ver hasta dos: cancelar aquí conserva la primera mirada.
      }
    }
    if(value===1&&id!=='18'){
      const guesses=[0,2,3,4,5,6,7,8,9].filter(n=>id!=='13'||n!==8);
      const picked=await choose('Adivina el valor de la carta del rival',
        guesses.map(n=>({value:String(n),label:String(n)})));
      if(picked===null)return;
      command.guess=Number(picked);
    }
  }
  $('modal-carta').classList.add('hidden');
  if(currentCode!==code||!view||view.status!=='playing'||
     view.game?.version!==gameVersion||view.game?.turnUid!==uid)return;
  await send('play',gameVersion,id,command);
}
function renderHand(g){
  const hand=g.hand||[],forced=hand.includes('72')&&hand.some(id=>id[0]==='5'||id[0]==='6');
  const nowKey=JSON.stringify([hand,g.version,uid]);
  const active=view.status==='playing'&&!view.paused&&g.turnUid===uid&&!g.pending;
  $('panel-mi-mano').classList.toggle('is-my-turn',active);
  $('indicador-turno').textContent=active?'¡TU TURNO!':'Esperando turno';
  $('estado-barra').textContent=active?'¡Te toca jugar!':view.paused?'Partida pausada':'Esperando turno';
  $('detalle-barra').textContent=forced?'Debes descartar Elowen (7).':
    active?'Selecciona una carta; la otra se conservará.':'La siguiente carta se roba automáticamente.';
  if(nowKey===previousHandKey)return;
  previousHandKey=nowKey;
  const root=$('mi-mano');root.replaceChildren();
  hand.forEach(id=>{
    const disabled=!active||(forced&&id!=='72');
    const b=cardButton(id,()=>showCard(id,active?{
      disabled,run:()=>playCard(id)
    }:null));
    if(disabled)b.classList.add('card-muted');
    root.appendChild(b);
  });
}
function renderTimer(){
  if(!view?.game)return;
  const el=$('temporizador-turno'),g=view.game;
  el.classList.toggle('hidden',!view.turnMs||view.status!=='playing');
  if(view.turnMs&&view.status==='playing'){
    const due=g.pending?.expiresAt||(g.turnStartedAt+view.turnMs);
    el.textContent=view.paused?'Tiempo detenido':'Tiempo restante: '+clock(due-Date.now());
  }
}
function renderReentry(){
  const button=$('btn-reingreso'),host=view.hostUid===uid;
  button.disabled=!host;button.textContent=view.reentryOpen?'Reingresos abiertos':'Reingresos cerrados';
  button.classList.toggle('open',view.reentryOpen);
  const box=$('panel-solicitudes-reingreso');
  box.replaceChildren();
  const requests=host?(view.reentryRequests||[]):[];
  box.classList.toggle('hidden',requests.length===0);
  if(!requests.length)return;
  box.appendChild(node('h3','Solicitudes de reingreso'));
  requests.forEach(req=>{
    const row=node('div',null,'button-row'),label=node('p',req.name);
    const approve=node('button','Aceptar','primary'),deny=node('button','Rechazar','secondary');
    approve.addEventListener('click',()=>send('resolveReentry',req.uid,true));
    deny.addEventListener('click',()=>send('resolveReentry',req.uid,false));
    row.append(label,approve,deny);box.appendChild(row);
  });
}
function renderReaction(g){
  const box=$('panel-reaccion-zevran'),pending=g.pending;
  if(!pending){
    box.classList.add('hidden');reactionKey='';box.replaceChildren();return;
  }
  box.classList.remove('hidden');
  const key=pending.attackerUid+':'+pending.defenderUid+':'+pending.expiresAt+':'+uid;
  if(key!==reactionKey){
    reactionKey=key;box.replaceChildren();
    box.appendChild(node('p',pending.defenderUid===uid
      ?'Zevran: elige un nuevo objetivo para redirigir el ataque.'
      :'Esperando que el defensor resuelva la reacción de Zevran.'));
    const counter=node('p','Tiempo: '+clock(pending.expiresAt-Date.now()));counter.dataset.reactionClock='1';box.append(counter);
    if(pending.defenderUid===uid){
      const button=node('button','Elegir nuevo objetivo','primary');
      button.addEventListener('click',async()=>{
        const code=currentCode,version=g.version;
        const options=g.players.filter(p=>p.uid!==pending.attackerUid&&
          p.uid!==pending.defenderUid&&p.cardsCount>0&&!p.protected)
          .map(p=>({value:p.uid,label:p.name}));
        const chosen=options.length===1?options[0].value:await choose('Zevran: redirige el ataque',options);
        if(chosen&&code===currentCode&&view?.game?.version===version&&
           view.game?.pending?.defenderUid===uid)
          await send('redirect',version,chosen);
      });
      box.appendChild(button);
    }
  }
  const counter=box.querySelector('[data-reaction-clock]');
  if(counter)counter.textContent='Tiempo para responder: '+clock(pending.expiresAt-Date.now());
}
function renderPrivatePeeks(g){
  const reveals=Array.isArray(g.privatePeeks)?g.privatePeeks:[];
  if(!reveals.length)return;
  const key=JSON.stringify([currentCode,view.number,g.round,reveals]);
  if(key===lastPeekKey)return;
  lastPeekKey=key;
  let modal=$('modal-mirada-privada');
  if(!modal){
    modal=node('div',null,'private-peek-overlay');
    modal.id='modal-mirada-privada';
    modal.setAttribute('role','dialog');
    modal.setAttribute('aria-modal','true');
    modal.setAttribute('aria-label','Consulta privada de cartas');
    document.body.appendChild(modal);
  }
  modal.replaceChildren();modal.classList.remove('hidden');
  const panel=node('div',null,'private-peek-panel');
  const title=node('h2','Consulta privada');
  const note=node('p','Solo tú puedes ver las cartas que has consultado.');
  const close=node('button','Cerrar','secondary');
  close.type='button';
  close.addEventListener('click',()=>modal.classList.add('hidden'));
  panel.append(title,note);
  for(const entry of reveals){
    const player=g.players.find(p=>p.uid===entry.targetUid);
    if(!CARD_IDS.includes(entry.cardId))continue;
    const card=cardPresentation(entry.cardId);
    const line=node('div',null,'private-peek-cards');
    const label=node('p',(player?.name||'Jugador')+': '+card.name);
    const img=node('img');img.src=card.image;img.alt=card.name;img.loading='lazy';
    img.onerror=()=>{img.remove();line.append(node('p',card.effect))};
    line.append(label,img);panel.appendChild(line);
  }
  panel.appendChild(close);modal.appendChild(panel);
  close.focus({preventScroll:true});
}
function renderHistory(g){
  const played=$('cartas-jugadas');played.replaceChildren();
  (g.playedCards||[]).slice(-10).reverse().forEach(entry=>{
    const p=g.players.find(x=>x.uid===entry.uid);
    played.appendChild(node('p',(p?.name||'Jugador')+' jugó '+cardPresentation(entry.cardId).name));
  });
  const log=$('historial-partida');log.replaceChildren();
  (g.recentEvents||[]).slice(-8).reverse().forEach(entry=>log.appendChild(node('li',entry.text)));
  const all=$('historial-completo');all.replaceChildren();
  (g.history||g.recentEvents||[]).slice().reverse().forEach(entry=>all.appendChild(node('li',entry.text)));
}
function renderRoundCounter(g){
  const root=$('contador-cartas-ronda');root.replaceChildren();
  const full=(window.NexusCore?.cardsForPlayers(g.players.length))||CARD_IDS;
  const counts={},used={};
  full.forEach(id=>{const n=id[0];counts[n]=(counts[n]||0)+1});
  (g.playedCards||[]).forEach(item=>{const n=item.cardId[0];used[n]=(used[n]||0)+1});
  Object.entries(counts).forEach(([n,total])=>{
    const el=node('div',null,'round-counter-item');
    el.append(node('strong',n),node('span',(used[n]||0)+'/'+total));
    root.appendChild(el);
  });
}
function renderGame(){
  const g=view.game;
  selectScreen('juego');
  $('numero-ronda').textContent=String(g.round);
  $('cartas-restantes').textContent=String(g.deckCount);
  $('objetivo-puntos').textContent=String(g.targetPoints);
  const people=$('zona-jugadores');people.replaceChildren();
  g.players.forEach(p=>{
    const card=node('div',null,'player-card');
    const heading=node('strong',p.name+(p.uid===uid?' (Tú)':''));
    if(p.protected)card.classList.add('protected');
    if(!p.cardsCount)card.classList.add('eliminated');
    if(!p.connected)card.classList.add('player-offline');
    card.append(heading,node('p',p.score+' puntos · '+p.cardsCount+' carta(s)'));
    people.appendChild(card);
  });
  renderHand(g);renderHistory(g);renderRoundCounter(g);renderReaction(g);renderTimer();
  renderPrivatePeeks(g);
  renderReentry();
  const host=view.hostUid===uid;
  const pause=$('btn-pausar');
  pause.classList.toggle('hidden',!host||view.mode!=='privada');
  pause.textContent=view.paused?'Reanudar partida':'Pausar partida';
  const lastResult=$('pantalla-final');lastResult.classList.add('hidden');
}
function renderFinal(){
  selectScreen('juego');
  const key=JSON.stringify([view.number,view.rematch,view.game.players.map(p=>p.score),uid]);
  if(key===lastFinalKey)return;
  lastFinalKey=key;const g=view.game,modal=$('pantalla-final');
  const ranked=[...g.players].sort((a,b)=>b.score-a.score);
  const winner=ranked[0];
  $('texto-ganador').textContent='Ganador: '+(winner?.name||'Jugador');
  const ranking=$('ranking-final');ranking.replaceChildren();
  ranked.forEach((p,i)=>ranking.appendChild(node('li',(i+1)+'. '+p.name+' — '+p.score+' puntos')));
  localSet('nexus.authority.ultimoResultado',JSON.stringify({number:view.number,ranking:ranked,code:currentCode}));
  $('btn-ultimo-resultado')?.classList.remove('hidden');
  const actions=$('acciones-finales');actions.replaceChildren();
  const countdown=view.rematch?.deadline?view.rematch.deadline-Date.now():0;
  actions.appendChild(node('p',
    view.rematch?'Revancha: '+view.rematch.count+' solicitudes · '+clock(countdown):
      'Puedes solicitar una revancha durante el plazo permitido.'));
  if(!view.rematch?.requested){
    const request=node('button','Volver a jugar','primary full');
    request.addEventListener('click',()=>send('requestRematch'));
    actions.appendChild(request);
  }else if(view.hostUid===uid&&view.rematch?.count>=2){
    const start=node('button','Iniciar revancha con los que han aceptado','primary full');
    start.addEventListener('click',()=>send('startRematch'));
    actions.appendChild(start);
  }
  const exit=node('button','Salir','secondary full');
  exit.addEventListener('click',leave);actions.appendChild(exit);
  modal.classList.remove('hidden');
}
function render(){
  if(!view)return;
  if(view.status==='waiting')renderLobby();
  else if(view.status==='playing')renderGame();
  else if(view.status==='finished')renderFinal();
  else if(view.status==='closed')leave();
}
function catalog(){
  const root=$('catalogo-cartas');if(root.childElementCount)return;
  CARD_IDS.forEach(id=>{
    const card=cardPresentation(id),button=node('button',null,'catalog-card');
    button.type='button';
    const img=node('img');img.src=card.image;img.loading='lazy';img.alt=card.name;
    img.onerror=()=>{img.remove();button.appendChild(node('span',card.name))};
    button.appendChild(img);
    button.addEventListener('click',()=>{$('modal-reglas').classList.add('hidden');showCard(id)});
    root.appendChild(button);
  });
}
function bind(id,action){if($(id))$(id).addEventListener('click',action)}
function restoreName(){
  const saved=localGet('nexus.authority.name')||'';
  for(const id of ['nombre-creador','nombre-jugador','nombre-emparejamiento'])
    if($(id))$(id).value=saved;
}
function wire(){
  bind('btn-crear-partida',()=>selectScreen('crear'));
  bind('btn-unirse-partida',()=>selectScreen('unirse'));
  bind('btn-volver-inicio-crear',()=>selectScreen('inicio'));
  bind('btn-volver-inicio-unirse',()=>selectScreen('inicio'));
  bind('btn-volver-emparejamiento',()=>{++matchEpoch;matchMode='';selectScreen('inicio')});
  bind('btn-generar-partida',createRoom);
  bind('btn-unirse',()=>joinRoom());
  bind('btn-iniciar-partida',()=>send('start'));
  bind('btn-invitar-jugadores',invite);
  bind('btn-partida-rapida',()=>openMatch('rapida'));
  bind('btn-duelo-aleatorio',()=>openMatch('duelo'));
  bind('btn-buscar-emparejamiento',()=>beginMatch(matchMode));
  bind('btn-salir-sala',leave);bind('btn-salir-juego',leave);
  bind('btn-historial',()=>$('modal-historial').classList.remove('hidden'));
  bind('cerrar-modal-historial',()=>$('modal-historial').classList.add('hidden'));
  bind('btn-ver-cartas',()=>{catalog();$('modal-reglas').classList.remove('hidden')});
  bind('btn-reglas',()=>{catalog();$('modal-reglas').classList.remove('hidden')});
  bind('cerrar-reglas',()=>$('modal-reglas').classList.add('hidden'));
  bind('btn-como-jugar',()=>$('modal-como-jugar').classList.remove('hidden'));
  bind('cerrar-como-jugar',()=>$('modal-como-jugar').classList.add('hidden'));
  bind('cerrar-modal-carta',()=>{
    if(choiceCancel)choiceCancel();
    $('modal-carta').classList.add('hidden');
  });
  bind('btn-reingreso',()=>{if(view&&view.hostUid===uid)send('setReentryOpen',!view.reentryOpen)});
  bind('btn-pausar',()=>{if(view&&view.hostUid===uid)send('pause',!view.paused)});
  bind('btn-animaciones-juego',()=>{
    const root=document.documentElement;
    root.dataset.motion=root.dataset.motion==='reduce'?'normal':'reduce';
    $('btn-animaciones-juego').textContent=root.dataset.motion==='reduce'?'Animaciones desactivadas':'Animaciones activadas';
  });
  bind('btn-ultimo-resultado',()=>{
    try{
      const saved=JSON.parse(localGet('nexus.authority.ultimoResultado')||'null');
      if(!saved)return;
      const ranking=$('ranking-final');ranking.replaceChildren();
      saved.ranking.forEach((p,i)=>ranking.appendChild(node('li',(i+1)+'. '+p.name+' — '+p.score+' puntos')));
      $('texto-ganador').textContent='Última partida · '+saved.code;
      const actions=$('acciones-finales');actions.replaceChildren();
      const close=node('button','Cerrar','secondary full');
      close.addEventListener('click',()=>$('pantalla-final').classList.add('hidden'));
      actions.appendChild(close);$('pantalla-final').classList.remove('hidden');
    }catch(error){report(error)}
  });
}
function openMatch(mode){
  matchMode=mode;
  $('titulo-emparejamiento').textContent=mode==='duelo'?'Duelo aleatorio':'Partida rápida';
  $('explicacion-emparejamiento').textContent=mode==='duelo'?
    'Encuentra un rival y comienza automáticamente un duelo 1 contra 1.':
    'De 2 a 8 participantes. La partida empieza un minuto después de entrar el segundo.';
  $('estado-emparejamiento').textContent='';
  selectScreen('emparejamiento');$('nombre-emparejamiento').focus({preventScroll:true});
}
export async function bootAuthorityUI(){
  if(initializationComplete)return;
  initializationComplete=true;
  const endpoint=window.NEXUS_AUTHORITY_ENDPOINT;
  if(!endpoint)throw new Error('El modo seguro no dispone de servidor configurado');
  // En modo seguro no se ejecuta la inicialización de app.js heredado.
  // Solo inicializar Firebase Auth; no abrir RTDB ni leer manos compartidas.
  if(!window.firebase.apps.length)
    window.firebase.initializeApp(window.FIREBASE_CONFIG);
  auth=window.firebase.auth();
  client=new NexusAuthorityClient({
    endpoint,getIdToken:async()=> (await user()).getIdToken()
  });
  wire();restoreName();
  $('estado-conexion').textContent='Conectando a partida segura…';
  await user();
  $('estado-conexion').textContent='Servidor seguro configurado';
  const invited=new URLSearchParams(location.search).get('sala');
  if(invited&&/^[A-HJ-NP-Z2-9]{6}$/.test(invited)){
    $('codigo-partida').value=invited;
    $('aviso-invitacion').classList.remove('hidden');
    selectScreen('unirse');
  }else{
    const last=localGet('nexus.authority.code');
    if(last&&/^[A-HJ-NP-Z2-9]{6}$/.test(last)){
      currentCode=last;
      try{view=await client.state(last);render()}
      catch(error){currentCode='';view=null;localSet('nexus.authority.code','')}
    }
  }
  if(localGet('nexus.authority.ultimoResultado'))$('btn-ultimo-resultado')?.classList.remove('hidden');
  setInterval(()=>{refresh().catch(error=>console.warn('Actualización segura pendiente',error))},2500);
  setInterval(()=>{heartbeat().catch(error=>console.warn('Presencia segura pendiente',error))},12000);
  setInterval(()=>{
    if(view?.status==='playing'){renderTimer();if(view.game.pending)renderReaction(view.game)}
    else if(view?.status==='waiting'&&isPublic(view.mode))renderLobby();
  },1000);
}
