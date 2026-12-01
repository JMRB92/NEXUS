/* NEXUS: public site only. Never ship backend logic, audits, rules or credentials. */
import {cpSync,existsSync,mkdirSync,rmSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
const target='site-dist';
rmSync(target,{force:true,recursive:true});
mkdirSync(join(target,'authority'),{recursive:true});
const publicFiles=[
  'index.html','styles.css','app.js','authority-ui.mjs','authority-config.js',
  'firebase-config.js','nexus-core.js','manifest.webmanifest','service-worker.js',
  'authority/client.mjs','authority/catalog.mjs'
];
for(const filename of publicFiles){
  if(!existsSync(filename))throw new Error('Public asset missing: '+filename);
  cpSync(filename,join(target,filename));
}
cpSync('assets',join(target,'assets'),{recursive:true});
const cards=readdirSync(join(target,'assets','cartas')).filter(name=>/^\d\d\.jpg$/.test(name));
if(cards.length!==27)throw new Error('Expected 27 NEXUS card images, got '+cards.length);
console.log('NEXUS: safe static bundle built with 27 cards and no server secrets');
