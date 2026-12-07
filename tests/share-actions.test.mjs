import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync('index.html','utf8');
const app=readFileSync('app.js','utf8');
const css=readFileSync('styles.css','utf8');
test('compartir aplicación y sala nunca copia automáticamente',()=>{
  const script=html.slice(html.lastIndexOf('<script>'),html.lastIndexOf('</script>'));
  assert.ok(script.includes('window.NexusShare={open}'));
  assert.ok(script.includes('nexus-share-whatsapp'));
  assert.ok(script.includes('nexus-share-instagram'));
  assert.ok(script.includes('navigator.share'));
  assert.ok(!script.includes('clipboard.writeText'));
  const invite=app.slice(app.indexOf('function invitePlayers()'),app.indexOf('function showHandCardActions('));
  assert.ok(invite.includes('NexusShare.open'));
  assert.ok(!invite.slice(0,invite.indexOf('async function copyRoomCode')).includes('clipboard.writeText'));
});
test('solo tocar el codigo copia los seis caracteres',()=>{
  assert.match(html,/<button id="codigo-sala"/);
  assert.match(app,/\$('codigo-sala'\)\?\.addEventListener\('click',copyRoomCode\)/);
  assert.match(app,/await navigator.clipboard.writeText\(code\)/);
  assert.ok(css.includes('.room-code-copy'));
});
test('el usuario tiene opcion WhatsApp e Instagram y cierre accesible',()=>{
  for(const id of ['nexus-share-modal','nexus-share-close','nexus-share-whatsapp','nexus-share-instagram','nexus-share-native'])
    assert.ok(html.includes('id="'+id+'"'));
  assert.ok(html.includes('https://api.whatsapp.com/send?text='));
  assert.ok(html.includes("if(event.key==='Escape'"));
});
