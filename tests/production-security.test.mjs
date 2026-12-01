import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
test('la versión definitiva bloquea el motor RTDB antiguo si no hay servidor seguro',()=>{
 const app=readFileSync('app.js','utf8');
 const body=app.slice(0,app.indexOf('const $ = id => document.getElementById(id);'));
 assert.ok(body.includes("import('./authority-ui.mjs')"));
 assert.ok(body.includes('PRODUCTION RELEASE: the authoritative HTTPS server is mandatory'));
 assert.match(body,/document\.addEventListener\('DOMContentLoaded'/);
 assert.match(body,/\breturn;\s*$/);
 assert.ok(body.includes("button.disabled=true"));
});
test('la versión definitiva no importa Firebase Realtime Database en HTML',()=>{
 const html=readFileSync('index.html','utf8');
 assert.equal(html.includes('firebase-database-compat.js'),false);
 assert.ok(html.includes('firebase-auth-compat.js'));
 assert.ok(html.includes('authority-config.js'));
 assert.ok(html.includes('authority-ui')===false);
});
test('27 cartas conservadas y servicio Cloudflare separado de pruebas',()=>{
 const cards=readdirSync('assets/cartas').filter(name=>/^\d\d\.jpg$/.test(name));
 assert.equal(cards.length,27);
 assert.equal(new Set(cards).size,27);
 const worker=readFileSync('wrangler.toml','utf8');
 assert.ok(worker.includes('name = "nexus-authority"'));
 assert.ok(!worker.includes('nexus-authority-pruebas'));
});
test('la publicación obliga a una URL de motor HTTPS antes de subir Pages',()=>{
 const workflow=readFileSync('.github/workflows/pages.yml','utf8');
 assert.ok(workflow.includes('NEXUS_REQUIRE_AUTHORITY: "true"'));
 assert.ok(workflow.includes('node scripts/prepare-authority-config.mjs'));
 assert.ok(workflow.includes('node scripts/build-public-site.mjs'));
 assert.ok(workflow.includes('path: site-dist'));
});
