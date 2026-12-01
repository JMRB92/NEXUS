/* Genera únicamente el endpoint PÚBLICO del Worker en el artefacto de Pages.
 * Nunca se guardan secretos ni se modifica el repositorio en el paso de CI. */
import {writeFileSync} from 'node:fs';
const raw=(process.env.NEXUS_AUTHORITY_URL||'').trim();
let url='';
if(raw){
  const u=new URL(raw);
  if(u.protocol!=='https:'||!u.hostname||u.username||u.password||
     u.search||u.hash||u.port||(u.pathname!=='/'&&u.pathname!=='')){
    throw new Error('NEXUS_AUTHORITY_URL debe ser el origen HTTPS sin credenciales ni ruta');
  }
  url=u.origin;
}
if(process.env.NEXUS_REQUIRE_AUTHORITY==='true'&&!url)
  throw new Error('El despliegue seguro exige NEXUS_AUTHORITY_URL configurada');
const source='/* Configuración pública generada por el flujo de pruebas. Nunca incluye secretos. */\n'+
  'window.NEXUS_AUTHORITY_ENDPOINT='+(url?JSON.stringify(url):'(window.NEXUS_AUTHORITY_ENDPOINT||"")')+';\n';
writeFileSync('authority-config.js',source,'utf8');
console.log(url?'NEXUS: frontend conectado al Worker HTTPS de pruebas':'NEXUS: sin Worker configurado; no declarar el modo actual como seguro');
