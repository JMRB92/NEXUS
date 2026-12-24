import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../service-worker.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const cacheName = source.match(/const CACHE\s*=\s*['"]([^'"]+)['"]/)?.[1];

test('declares the current registration scope', () => {
  assert.match(source, /new URL\(self\.registration\.scope\)/);
});

test('rejects requests outside the application path', () => {
  assert.match(source, /pathname\.startsWith\(APP_SCOPE\.pathname\)/);
});

test('uses an application-specific cache identity', () => {
  assert.ok(cacheName, 'CACHE must have a literal identity');
  assert.ok(cacheName.startsWith('nexus-art-'), 'CACHE prefix must belong to this app');
});

test('never performs global CacheStorage matching', () => {
  assert.doesNotMatch(source, /\bcaches\.match\s*\(/);
});

test('does not delete any Cache Storage entry during activation', () => {
  assert.doesNotMatch(source, /\bcaches\.delete\s*\(/);
});

test('reads resources only through the named application cache', () => {
  assert.match(source, /cache\.match\s*\(/);
});

test('browser-local state is namespaced to this NEXUS environment', () => {
  assert.match(app, /const STORAGE_PREFIX='nexus\\.production\\.'/);
  assert.doesNotMatch(app, /localStorage\\.(?:getItem|setItem|removeItem)\\(['"`]nexus\\./);
  assert.doesNotMatch(app, /localStorage\\.(?:getItem|setItem|removeItem)\\(\\`nexus\\./);
});
