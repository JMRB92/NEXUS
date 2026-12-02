/* Auditoría aislada de las 27 cartas, sin modificar app.js. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const window={crypto:globalThis.crypto,confirm:()=>true,FIREBASE_CONFIG:{}};
const sandbox={window,document:{addEventListener(){}},console,crypto:globalThis.crypto,TextEncoder,localStorage:{getItem:()=>null}};
vm.runInNewContext(readFileSync('nexus-core.js','utf8'),sandbox);
const Core=window.NexusCore;
let app=readFileSync('app.js','utf8');
if(!app.trimEnd().endsWith('})();'))throw Error('Cierre inesperado de app.js');
const injection=[
"  chooseTarget=async(g,data,actorUid,_label,_protected,entry,excluded=[])=>{",
"    const found=Object.values(data.jugadores).find(p=>p.uid!==actorUid&&!excluded.includes(p.uid));",
"    if(!found&&entry)entry.noEligibleTargets=true;",
"    return found||null;",
"  };",
"  chooseFromDropdown=async(title)=>title.startsWith('Zevran:')?'menor':'2';",
"  announce=()=>{};",
"  showPrivatePeek=()=>{};",
"  window.__AUDIT={resolveCardEffect,eliminateOrSave};",
"})();"].join('\n');
app=app.trimEnd().slice(0,-5)+injection;
vm.runInNewContext(app,sandbox);
const engine=window.__AUDIT;
const card=id=>({id,value:Number(id[0]),name:'Carta '+id});
const game=(held='14',target='21')=>({
  estado:'jugando',version:0,ronda:1,turnoUid:'a',cartaRobada:true,cartaJugada:true,
  manos:{a:[card(held)],b:[card(target)],c:[card('41')]},
  mazo:['11','12','13','21','22','23','31','32','33','41','42','43','51','52','61','62','71'].map(card),
  jugadas:[],historial:[],protegidos:{},apuestasTheon:{},eliminados:{},puntos:{a:0,b:0,c:0}
});
const players={a:{uid:'a',nombre:'Jugador A',conectado:true},b:{uid:'b',nombre:'Jugador B',conectado:true},c:{uid:'c',nombre:'Jugador C',conectado:true}};
const data={jugadores:players};
async function resolve(id,held='14',target='21'){
 const g=game(held,target),entry={timestamp:Date.now(),uid:'a',carta:card(id)};
 await engine.resolveCardEffect(g,data,'a',card(id),entry);
 return {g,entry};
}
test('cobertura del motor: se procesan las 27 cartas sin excepciones',async t=>{
  assert.equal(Core.allCardIds.length,27);
  for(const id of Core.allCardIds){
    await t.test('carta '+id,async()=>{
      const {g,entry}=await resolve(id);
      assert.ok(entry,'No se creó resolución');
      assert.ok(Array.isArray(g.manos.a));
    });
  }
});
test('Guerrero adivinando 2 elimina al jugador objetivo',async()=>{
 const {g,entry}=await resolve('11','14','21');
 assert.equal(entry.numeroElegido,2);
 assert.equal(g.manos.b.length,0);
});
test('La Sombra y Kaelen evitan eliminación si pueden robar',()=>{
 for(const id of ['02','18']){
   const g=game('14',id),res=engine.eliminateOrSave(g,data,'b','ataque',{});
   assert.equal(res.saved,true);assert.equal(g.manos.b.length,1);
 }
});
test('Lady Lyanna se elimina si es descartada',async()=>{
 const {g}=await resolve('81');
 assert.equal(g.manos.a.length,0);
});
test('Maeve concede +1 al valor final de ronda',async()=>{
 const {g}=await resolve('42');
 assert.equal(g.bonusFinalUid,'a');
 assert.equal(g.protegidos.a,true);
});
test('Gemelo detecta la otra carta de valor 5',async()=>{
 const {g}=await resolve('51','14','52');
 assert.equal(g.forcedWinnerUid,'a');
});
test('Bahamut atacando Malikor elimina al atacante',async()=>{
 const {g}=await resolve('91','14','62');
 assert.equal(g.manos.a.length,0);
});
test('Zevran inicia reacción desde la carta del defensor',async()=>{
 const {g}=await resolve('31','14','33');
 assert.equal(g.reaccionZevran?.defensorUid,'b');
});
test('Elowen: el efecto obliga a descartarla, pero hay que verificar la selección previa',async()=>{
 const {entry}=await resolve('72','51','21');
 assert.ok(entry.resultado.includes('obligatoriamente'));
});
