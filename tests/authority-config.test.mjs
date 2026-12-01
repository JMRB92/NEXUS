import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const script=resolve('scripts/prepare-authority-config.mjs');
function run(vars){
 const dir=mkdtempSync(join(tmpdir(),'nexus-authority-cfg-'));
 try{
  const child=spawnSync(process.execPath,[script],{
   cwd:dir,env:{...process.env,NEXUS_AUTHORITY_URL:'',NEXUS_REQUIRE_AUTHORITY:'false',...vars},
   encoding:'utf8'
  });
  const result={code:child.status,stderr:child.stderr,
   content:child.status===0?readFileSync(join(dir,'authority-config.js'),'utf8'):null};
  return result;
 }finally{rmSync(dir,{recursive:true,force:true})}
}
test('configuración sin Worker continúa operativa, pero no anuncia seguridad',()=>{
 const r=run({});
 assert.equal(r.code,0,r.stderr);
 assert.ok(r.content.includes('window.NEXUS_AUTHORITY_ENDPOINT||""'));
});
test('URL HTTPS bien formada activa el modo autoritativo en el artefacto',()=>{
 const r=run({NEXUS_AUTHORITY_URL:'https://nexus-authority-pruebas.example.workers.dev/'});
 assert.equal(r.code,0,r.stderr);
 assert.ok(r.content.includes('https://nexus-authority-pruebas.example.workers.dev'));
 assert.ok(!r.content.includes('firebase-rules'));
});
test('no se generan endpoints con HTTP, credenciales, rutas ni consultas',()=>{
 for(const bad of ['http://example.workers.dev','https://user:pass@example.workers.dev',
   'https://example.workers.dev/secret','https://example.workers.dev/?token=x']){
  const r=run({NEXUS_AUTHORITY_URL:bad});
  assert.notEqual(r.code,0,bad);
  assert.equal(r.content,null);
 }
});
test('el modo seguro estricto se detiene si falta servidor real',()=>{
 const r=run({NEXUS_REQUIRE_AUTHORITY:'true'});
 assert.notEqual(r.code,0);
 assert.equal(r.content,null);
});
