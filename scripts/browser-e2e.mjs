/* Prueba E2E desde dos navegadores reales; sala temporal privada en Firebase.
   Elimina la sala y las identidades de prueba al terminar. */
import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const base=process.env.NEXUS_BROWSER_URL||'https://jmrb92.github.io/Nexus_pruebas/';
const cfg=readFileSync('firebase-config.js','utf8');
const databaseURL=cfg.match(/databaseURL\s*:\s*"([^"]+)"/)?.[1];
const apiKey=cfg.match(/apiKey\s*:\s*"([^"]+)"/)?.[1];
if(!databaseURL)throw Error('Falta databaseURL');
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
let hostContext=null,guestContext=null,host=null,guest=null,roomCode=null,token=null,guestToken=null,uid=null;
const issues=[];
const wait=async(page,selector)=>page.locator(selector).waitFor({state:'visible',timeout:30000});
const authReady=async page=>page.waitForFunction(()=>window.firebase?.auth()?.currentUser?.uid,{},{timeout:30000});
const urlFor=code=>databaseURL.replace(/\/$/,'')+'/salas/'+code+'.json?auth='+encodeURIComponent(token);
const api=async (code,method,body)=>{
 const response=await fetch(urlFor(code),{method,headers:{'Content-Type':'application/json'},
   body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
 if(!response.ok)throw Error('Firebase REST '+method+' '+response.status+': '+(await response.text()).slice(0,200));
};
try{
 hostContext=await browser.newContext({permissions:['clipboard-read','clipboard-write']});
 guestContext=await browser.newContext();
 host=await hostContext.newPage();guest=await guestContext.newPage();
 for(const [role,page] of [['host',host],['guest',guest]]){
   page.on('pageerror',error=>issues.push(role+': '+error.message));
 }
 console.log('1/8 Abriendo NEXUS en '+base);
 await host.goto(base,{waitUntil:'domcontentloaded',timeout:30000});
 await authReady(host);
 await host.click('#btn-crear-partida');
 await wait(host,'#pantalla-crear:not(.hidden)');
 const suffix=String(Date.now()).slice(-6);
 await host.fill('#nombre-creador','QA H '+suffix);
 await host.selectOption('#temporizador-activo','no');
 await host.click('#btn-generar-partida');
 await wait(host,'#pantalla-lobby:not(.hidden)');
 roomCode=(await host.locator('#codigo-sala').textContent()).trim();
 assert.match(roomCode,/^[A-HJ-NP-Z2-9]{6}$/);
 token=await host.evaluate(()=>firebase.auth().currentUser.getIdToken());
 uid=await host.evaluate(()=>firebase.auth().currentUser.uid);
 console.log('2/8 Sala temporal creada:',roomCode);
 await host.click('#btn-invitar-jugadores');
 const invitation=await host.evaluate(()=>navigator.clipboard.readText());
 assert.equal(new URL(invitation).searchParams.get('sala'),roomCode,'Invitación incompleta');
 assert.equal(new URL(invitation).origin,new URL(base).origin);
 console.log('3/8 Enlace copiado y código incluido automáticamente');
 await guest.goto(invitation,{waitUntil:'domcontentloaded',timeout:30000});
 await authReady(guest);
 guestToken=await guest.evaluate(()=>firebase.auth().currentUser.getIdToken());
 await wait(guest,'#pantalla-unirse:not(.hidden)');
 assert.equal((await guest.locator('#codigo-partida').inputValue()),roomCode);
 await guest.fill('#nombre-jugador','QA I '+suffix);
 await guest.click('#btn-unirse');
 await wait(guest,'#pantalla-lobby:not(.hidden)');
 await host.waitForFunction(()=>document.querySelectorAll('#lista-jugadores li').length===2,null,{timeout:30000});
 await guest.waitForFunction(()=>document.querySelectorAll('#lista-jugadores li').length===2,null,{timeout:30000});
 console.log('4/8 Dos navegadores muestran a ambos participantes');
 await host.waitForFunction(()=>document.querySelector('#btn-iniciar-partida')?.disabled===false,null,{timeout:30000});
 await host.click('#btn-iniciar-partida');
 await wait(host,'#pantalla-juego:not(.hidden)');
 await wait(guest,'#pantalla-juego:not(.hidden)');
 await Promise.all([host,guest].map(page=>
   page.waitForFunction(()=>[1,2].includes(document.querySelectorAll('#mi-mano .playing-card').length),null,{timeout:30000})));
 const countH=await host.locator('#mi-mano .playing-card').count();
 const countG=await guest.locator('#mi-mano .playing-card').count();
 assert.deepEqual([countH,countG].sort((a,b)=>a-b),[1,2],'Las manos no están correctamente repartidas');
 console.log('5/8 Primera carta automática: mano de dos cartas solo para jugador activo');
 const active=countH===2?host:guest,waiting=countH===2?guest:host;
 assert.ok((await active.locator('#panel-mi-mano').getAttribute('class')).includes('is-my-turn'));
 assert.ok(!(await waiting.locator('#panel-mi-mano').getAttribute('class')).includes('is-my-turn'));
 assert.equal(await host.locator('#btn-robar').count(),0);
 assert.equal(await host.locator('#btn-pasar').count(),0);
 console.log('6/8 Panel azul del turno y eliminación de botones redundantes comprobados');
 const activeCard=active.locator('#mi-mano .playing-card').first();
 await activeCard.click();
 await wait(active,'#modal-carta:not(.hidden)');
 assert.ok((await active.locator('.card-actions button').count())>=1,'No existen acciones de carta');
 await active.locator('#cerrar-modal-carta').click();
 console.log('7/8 Detalle y acciones de carta disponibles');
 if(issues.length)throw Error('Errores JavaScript: '+issues.join('; ').slice(0,450));
 console.log('8/8 ÉXITO: entrada por enlace, dos usuarios, inicio, turno y mano real');
}catch(error){
 console.error('FALLO E2E:',error.message);
 process.exitCode=1;
}finally{
 if(roomCode&&host&&guest){
  // Desactivar onDisconnect antes de eliminar el registro; nunca tocar salas ajenas.
  for(const page of [guest,host]){
   try{await page.evaluate(async code=>{
     const u=firebase.auth().currentUser;
     if(u)await firebase.database().ref('salas/'+code+'/jugadores/'+u.uid).onDisconnect().cancel();
   },roomCode)}catch(error){console.warn('Cancelación de presencia pendiente:',error.message)}
  }
  try{
   const marker=await host.evaluate(async code=>{
     const u=firebase.auth().currentUser;
     const data=(await firebase.database().ref('salas/'+code).once('value')).val();
     return {owner:data?.creadorUid,myUid:u?.uid,mode:data?.tipoSala};
   },roomCode);
   assert.equal(marker.owner,uid);
   assert.equal(marker.myUid,uid);
   assert.equal(marker.mode,'privada');
   await guest.goto('about:blank');
   await host.goto('about:blank');
   await api(roomCode,'PATCH',{estado:'jugando',juego:{
      estado:'finalizada',version:0,turnoUid:uid,puntos:{[uid]:0},
      finalizadaEn:Date.now()-11*60*1000
   }});
   await api(roomCode,'DELETE');
   console.log('Limpieza: sala temporal eliminada de Firebase');
  }catch(error){console.error('FALLO LIMPIEZA E2E:',error.message);process.exitCode=1}
 }
 for(const idToken of [guestToken,token]){
  if(!idToken||!apiKey)continue;
  try{
   const response=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:delete?key='+encodeURIComponent(apiKey),{
     method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({idToken}),signal:AbortSignal.timeout(15000)
   });
   if(!response.ok)throw Error('HTTP '+response.status);
  }catch(e){console.warn('Cuenta anónima temporal pendiente:',e.message)}
 }
 await browser.close();
}
