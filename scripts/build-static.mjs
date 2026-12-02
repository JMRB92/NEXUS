/* NEXUS amigos — solo se publica la web y sus 27 cartas.
 * Los scripts internos y firebase-rules.json no forman parte del artefacto. */
import {cpSync,existsSync,mkdirSync,rmSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
const target='site-dist';
rmSync(target,{force:true,recursive:true});
mkdirSync(target,{recursive:true});
for(const f of ['index.html','historia.html','app.js','nexus-core.js','nexus-stats.js','styles.css','firebase-config.js',
               'manifest.webmanifest','service-worker.js']){
  if(!existsSync(f))throw Error('Falta el recurso '+f);
  cpSync(f,join(target,f));
}
cpSync('assets',join(target,'assets'),{recursive:true});
const cards=readdirSync(join(target,'assets','cartas')).filter(f=>/^\d\d\.jpg$/.test(f));
if(cards.length!==27)throw Error('Se esperaban 27 cartas, se encontraron '+cards.length);
console.log('NEXUS amigos: sitio estático con 27 cartas listo');
