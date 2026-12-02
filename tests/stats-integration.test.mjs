import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const rules = JSON.parse(readFileSync('firebase-rules.json', 'utf8')).rules;
const ui = readFileSync('index.html', 'utf8');
const stats = readFileSync('nexus-stats.js', 'utf8');

test('conserva reglas de salas sin abrir lectura de manos o partidas privadas', () => {
  assert.equal(rules.salas.$code['.read'].includes("data.child('jugadores')"), true);
  assert.notEqual(rules.salas['.read'], true);
  assert.equal(rules.estadisticasGlobales.partidasFinalizadas['.read'], 'auth != null');
});

test('lectura de estadísticas históricas únicamente con autenticación', () => {
  assert.equal(rules.estadisticasGlobales.salasCreadas['.read'], 'auth != null');
  assert.equal(rules.estadisticasGlobales.jugadoresTotales['.read'], 'auth != null');
  assert.equal(rules.estadisticasPresencia['.read'], 'auth != null');
  assert.equal(rules.estadisticasJugadores.$uid['.read'], 'auth != null && auth.uid === $uid');
});

test('registro de jugador único exige identidad y marcador individual', () => {
  assert.ok(rules.estadisticasGlobales.jugadoresTotales['.write'].includes("estadisticasJugadores"));
  assert.ok(rules.estadisticasJugadores.$uid['.write'].includes('!data.exists()'));
  assert.ok(stats.includes('ServerValue.increment(1)'));
});

test('presencia: cada usuario solo puede modificar su propio registro', () => {
  const write=rules.estadisticasPresencia.$uid.$session['.write'];
  assert.ok(write.includes('auth.uid === $uid'));
  assert.ok(write.includes('lastSeen'));
  assert.ok(write.includes('newData.exists()'));
  assert.ok(stats.includes('onDisconnect().remove()'));
});

test('el cliente espera autenticación antes de suscribirse a estadísticas', () => {
  const callback=stats.indexOf('auth.onAuthStateChanged(current =>');
  const subscribe=stats.indexOf('subscribeAuthenticated();');
  assert.ok(callback > 0 && subscribe > callback);
  assert.ok(stats.includes('FRESH_MS = 90000'));
  for (const id of ['jugadores','activos','salas','partidas']) {
    assert.ok(ui.includes('id="nexus-stat-'+id+'"'));
  }
});
