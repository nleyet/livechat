'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Config, DEFAULTS, sanitize, encodeInvite, decodeInvite } = require('../src/main/config');
const { overlayBounds } = require('../src/main/placement');

const cipher = {
  encrypt: (t) => [...t].reverse().join(''),
  decrypt: (t) => [...t].reverse().join(''),
};
const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'livechat-')), 'config.json');

test('relit les réglages, et la clé n’est pas en clair sur le disque', () => {
  const file = tempFile();
  const config = new Config(file, cipher);
  assert.deepEqual(config.values, DEFAULTS);
  config.update({ volume: 12, corner: 'top-left' });
  config.token = 'ma-cle-secrete';
  assert.ok(!fs.readFileSync(file, 'utf8').includes('ma-cle-secrete'));
  const again = new Config(file, cipher);
  assert.equal(again.values.volume, 12);
  assert.equal(again.token, 'ma-cle-secrete');
});

test('survit à un fichier corrompu et rejette les valeurs absurdes', () => {
  const file = tempFile();
  fs.writeFileSync(file, '{oups');
  assert.deepEqual(new Config(file, cipher).values, DEFAULTS);
  assert.deepEqual(sanitize({ volume: 900, corner: 'milieu', size: NaN, inconnu: 1, paused: true }), { paused: true });
});

test('code d’invitation aller-retour', () => {
  const invite = { token: 'abc.def', guildId: '123456789', channelId: '987654321' };
  const code = encodeInvite(invite);
  assert.deepEqual(decodeInvite(`  ${code}\n`), invite);
  assert.equal(decodeInvite(code.slice(0, -8)), null);
  assert.equal(decodeInvite('abc.def'), null);
});

test('place la zone dans le bon coin, y compris sur un second écran', () => {
  const area = { x: 1920, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(overlayBounds(area, { corner: 'top-left', size: 30, margin: 20 }), { x: 1940, y: 20, width: 576, height: 1000 });
  assert.deepEqual(overlayBounds(area, { corner: 'bottom-right', size: 30, margin: 20 }), { x: 3244, y: 20, width: 576, height: 1000 });
  const big = overlayBounds(area, { corner: 'bottom-left', size: 80, margin: 20 });
  assert.equal(big.height, 1000);
  assert.equal(big.y, 20);
});
