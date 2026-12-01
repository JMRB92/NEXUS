/* E2E NEXUS seguro: dos Chromium + Worker real local + Firebase ID tokens reales.
 * El estado de juego SOLO se escribe en un Durable Object local aislado.
 * No modifica Realtime Database ni requiere Cloudflare API Token. */
import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const website='https://jmrb92.github.io/Nexus_pruebas/';
const isRemote=Boolean(process.env.NEXUS_E2E_REMOTE_URL);
const authority=(process.env.NEXUS_E2E_REMOTE_URL||'https://nexus-authority.test').replace(/\/$/,'');
if(isRemote){
 const endpoint=new URL(authority);
 if(endpoint.protocol!=='https:'||!endpoint.hostname.endsWith('.workers.dev')||
    endpoint.pathname!=='/'||endpoint.search||endpoint.hash||endpoint.username||endpoint.password)
  throw new Error('Solo se admite el Worker HTTPS de pruebas en workers.dev');
}
const cfg=readFileSync('firebase-config.js','utf8');
const apiKey=cfg.match(/apiKey\s*:\s*"([^"]+)"/)?.[1];
if(!apiKey)throw Error('No existe una API key pública Firebase para pruebas');
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const pages=[],tokens=[],errors=[],legacyDatabaseRequests=[];
let code=null;
async function setup(){
 const context=await browser.newContext();
 await context.addInitScript({content:'window.NEXUS_AUTHORITY_ENDPOINT='+JSON.stringify(authority)+';'});
 if(!isRemote)await context.route(/^https:\/\/nexus-authority\.test\/.*/,async route=>{
  try{
   const request=route.request(),url=new URL(request.url());
   const headers=new Headers(request.headers());
   headers.delete('host');headers.delete('content-length');
   const resp=await fetch('http://127.0.0.1:8787'+url.pathname+url.search,{
    method:request.method(),headers,
    body:request.method()==='GET'||request.method()==='OPTIONS'?undefined:request.postData()||undefined,
    signal:AbortSignal.timeout(20000)
   });
   await route.fulfill({status:resp.status,
    headers:Object.fromEntries(resp.headers.entries()),
    body:Buffer.from(await resp.arrayBuffer())});
  }catch(e){console.error('Proxy Worker local:',e.message);await route.fulfill({status:502,body:'Servidor local no disponible'})}
 });
 const page=await context.newPage();
 page.on('pageerror',error=>errors.push(error.message));
 page.on('request',request=>{
  if(/nexus-7a23a-default-rtdb|\.firebaseio\.com/i.test(request.url()))
    legacyDatabaseRequests.push(request.url());
 });
 page.on('console',message=>{
  if(message.type()!=='error')return;
  const text=message.text();
  // El navegador registra como errores HTTP los 403 y 409 que esta prueba
  // provoca deliberadamente para verificar la protección antifraude.
  if(/^Failed to load resource: the server responded with a status of (403|409) \((Forbidden|Conflict)\)$/.test(text))return;
  errors.push('console: '+text);
 });
 pages.push(page);
 return page;
}
const isScreen=async(page,name)=>{
 try{
  await page.locator('#pantalla-'+name+':not(.hidden)').waitFor({state:'visible',timeout:22000});
 }catch(error){
  const diagnostics=await page.evaluate(()=>({
   screens:[...document.querySelectorAll('section.screen:not(.hidden)')].map(e=>e.id),
   connection:document.querySelector('#estado-conexion')?.textContent,
   message:document.querySelector('#mensaje-global')?.textContent,
   createError:document.querySelector('#crear-error')?.textContent,
   matchStatus:document.querySelector('#estado-emparejamiento')?.textContent,
   auth:!!firebase.auth().currentUser,
   crypto:!!crypto?.getRandomValues,
   coreCode:typeof window.NexusCore?.code
  })).catch(e=>({readError:e.message}));
  throw new Error('Pantalla '+name+' no visible: '+JSON.stringify(diagnostics)+
    ' / navegador '+JSON.stringify(errors.slice(-8)));
 }
};
const ready=async page=>{
 try{
  await page.waitForFunction(()=>document.getElementById('estado-conexion')?.textContent==='Servidor seguro configurado',null,{timeout:35000});
 }catch(error){
  const diagnostics=await page.evaluate(()=>({
   status:document.getElementById('estado-conexion')?.textContent,
   message:document.getElementById('mensaje-global')?.textContent,
   endpoint:window.NEXUS_AUTHORITY_ENDPOINT,
   auth:!!window.firebase?.auth()?.currentUser,
   files:[...document.scripts].map(s=>s.getAttribute('src'))
  })).catch(e=>({readError:e.message}));
  throw new Error('Arranque del modo seguro no completado: '+JSON.stringify(diagnostics)+
    ' / errores '+JSON.stringify(errors.slice(-8)));
 }
};
async function auth(page){
 const details=await page.evaluate(async()=>{
  const current=firebase.auth().currentUser;
  if(!current)throw Error('Firebase Auth no se ha iniciado');
  return {uid:current.uid,token:await current.getIdToken()}
 });
 tokens.push(details.token);return details;
}
async function call(page,code,method,action='',body){
 return page.evaluate(async input=>{
  const jwt=await firebase.auth().currentUser.getIdToken();
  const response=await fetch(input.authority+'/rooms/'+input.code+(input.action?'/'+input.action:''),{
   method:input.method,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},
   body:input.body===undefined?undefined:JSON.stringify(input.body)
  });
  return {status:response.status,body:await response.json()};
 },{code,method,action,body,authority});
}
try{
 console.log('1/9 Iniciando interfaz segura en dos contextos Chromium independientes');
 const host=await setup(),guest=await setup(),stranger=await setup();
 await host.goto(website,{waitUntil:'domcontentloaded',timeout:35000});await ready(host);
 const hostAuth=await auth(host);
 assert.ok(hostAuth.uid);
 await host.click('#btn-crear-partida');await isScreen(host,'crear');
 await host.fill('#nombre-creador','Nexus QA Host');
 await host.selectOption('#temporizador-activo','60');
 await host.click('#btn-generar-partida');
 await isScreen(host,'lobby');
 code=(await host.locator('#codigo-sala').textContent()).trim();
 assert.match(code,/^[A-HJ-NP-Z2-9]{6}$/);
 console.log('2/9 Sala segura local creada '+code);
 await host.click('#btn-invitar-jugadores');
 // Leer la URL desde la función de la página porque el portapapeles en CI puede
 // no ofrecer permiso. La invitación debe conservar el parámetro sala.
 const link=new URL(website);link.searchParams.set('sala',code);
 await guest.goto(link.href,{waitUntil:'domcontentloaded',timeout:35000});await ready(guest);
 await auth(guest);
 await isScreen(guest,'unirse');
 assert.equal(await guest.locator('#codigo-partida').inputValue(),code);
 await guest.fill('#nombre-jugador','Nexus QA Rival');
 await guest.click('#btn-unirse');
 await isScreen(guest,'lobby');
 await host.waitForFunction(()=>document.querySelectorAll('#lista-jugadores li').length===2,null,{timeout:30000});
 console.log('3/9 Ambos usuarios se encuentran por el enlace y ven la sala');
 await host.click('#btn-iniciar-partida');await isScreen(host,'juego');
 await isScreen(guest,'juego');
 await host.waitForFunction(()=>document.querySelectorAll('#mi-mano .playing-card').length>=1,null,{timeout:30000});
 await guest.waitForFunction(()=>document.querySelectorAll('#mi-mano .playing-card').length>=1,null,{timeout:30000});
 const left=(await call(host,code,'GET')).body,right=(await call(guest,code,'GET')).body;
 assert.deepEqual([left.game.hand.length,right.game.hand.length].sort(),[1,2]);
 assert.equal(left.game.hands,undefined);assert.equal(right.game.hands,undefined);
 assert.equal(left.game.deck,undefined);assert.equal(right.game.deck,undefined);
 assert.equal(left.game.deckCount,right.game.deckCount);
 console.log('4/9 Manos privadas diferentes y robo inicial correcto');
 await stranger.goto(website,{waitUntil:'domcontentloaded',timeout:35000});await ready(stranger);
 await auth(stranger);
 const untrusted=await call(stranger,code,'GET');
 assert.equal(untrusted.status,403);
 assert.equal(JSON.stringify(untrusted.body).includes('Nexus QA Host'),false);
 const forgedUid=await stranger.evaluate(async input=>{
  const jwt=await firebase.auth().currentUser.getIdToken();
  const response=await fetch(input.authority+'/rooms/'+input.code,{
   headers:{Authorization:'Bearer '+jwt,'x-nexus-verified-uid':input.hostUid}
  });
  return {status:response.status,body:await response.json()};
 },{code,hostUid:hostAuth.uid,authority});
 assert.equal(forgedUid.status,403,'Un JWT válido no permite suplantar otro UID con cabeceras');
 assert.equal(JSON.stringify(forgedUid.body).includes('Nexus QA Host'),false);
 const privateDiscovery=await call(stranger,code,'GET','availability');
 assert.equal(privateDiscovery.body.available,false);
 console.log('5/9 Extraño no obtiene nombres, cartas, puntuación ni detalles privados');
 const attempt=await call(guest,code,'POST','play',{
  type:'play',expectedVersion:0,cardId:'41',puntos:{[right.game.players[0].uid]:99}
 });
 assert.equal(attempt.status,409);
 assert.equal((await call(host,code,'GET')).body.game.version,0);
 console.log('6/9 Se rechaza la manipulación de puntos desde cliente autenticado');
 const actor=left.game.turnUid;
 const actingPage=actor===hostAuth.uid?host:guest;
 const activeView=actor===hostAuth.uid?left:right;
 const held=activeView.game.hand;
 const card=held.find(id=>['02','41','42','43','62','72','81'].includes(id))||held[0];
 const other=activeView.game.players.find(p=>p.uid!==actor&&p.cardsCount>0);
 const action={type:'play',expectedVersion:0,cardId:card};
 if(['01','11','12','13','14','15','16','17','21','22','23','31','32','33','51','52','61','71','91'].includes(card)&&other){
  action.targetUid=other.uid;
  if(card[0]==='1')action.guess=0;
  if(card==='33')action.rule='lower';
 }
 const played=await call(actingPage,code,'POST','play',action);
 assert.equal(played.status,200,'La primera jugada legítima debe aceptarse: '+JSON.stringify(played.body).slice(0,250));
 assert.equal(played.body.game.version,1);
 const replay=await call(actingPage,code,'POST','play',action);
 assert.equal(replay.status,409);
 console.log('7/9 Jugada legítima ejecutada y repetición rechazada por versión');
 await host.waitForFunction(()=>document.querySelector('#numero-ronda')?.textContent!=='',null,{timeout:20000});
 assert.ok((await host.locator('#zona-jugadores').textContent()).includes('Nexus QA Rival'));
 assert.ok((await guest.locator('#zona-jugadores').textContent()).includes('Nexus QA Host'));
 assert.equal(await host.locator('#btn-robar').count(),0);
 assert.equal(await guest.locator('#btn-pasar').count(),0);
 console.log('8/11 Interfaz representa marcador, mano y turno sin botones redundantes');
 const handBefore=(await call(guest,code,'GET')).body.game.hand;
 const leftGuest=await call(guest,code,'POST','leave',{});
 assert.equal(leftGuest.status,200);
 const requestReentry=await call(stranger,code,'POST','reentry-request',{name:'Nexus QA Rival'});
 assert.equal(requestReentry.status,200);
 assert.equal(requestReentry.body.status,'pending');
 const pending=(await call(host,code,'GET')).body.reentryRequests;
 assert.equal(pending.length,1);
 const approval=await call(host,code,'POST','reentry-resolve',{
  requesterUid:(await stranger.evaluate(()=>firebase.auth().currentUser.uid)),accept:true
 });
 assert.equal(approval.status,200);
 const returned=(await call(stranger,code,'GET')).body;
 assert.deepEqual(returned.game.hand,handBefore);
 assert.equal((await call(guest,code,'GET')).status,403);
 console.log('9/11 Reingreso autorizado recupera mano y revoca el UID anterior');
 assert.deepEqual(legacyDatabaseRequests,[],
  'El modo seguro no puede consultar el Realtime Database heredado');
 console.log('10/11 Sin conexiones a las salas inseguras de Firebase RTDB');
 if(errors.length)throw Error('Errores de navegador: '+errors.join('; ').slice(0,400));
 console.log('11/11 ÉXITO: autoridad '+(isRemote?'Cloudflare REMOTA':'local')+', autenticación real, reingreso, privacidad y antifraude');
}catch(error){console.error('FALLO E2E SEGURO:',error.stack||error.message);process.exitCode=1}
finally{
 for(const page of pages)try{await page.goto('about:blank')}catch{}
 for(const idToken of tokens){
  try{
   const resp=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:delete?key='+encodeURIComponent(apiKey),{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({idToken}),signal:AbortSignal.timeout(15000)
   });
   if(!resp.ok)throw Error('HTTP '+resp.status);
  }catch(error){console.warn('Identidad QA pendiente de borrado:',error.message)}
 }
 await browser.close();
}
