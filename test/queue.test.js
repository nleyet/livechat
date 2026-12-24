'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PlayQueue, MAX_WAITING } = require('../src/main/queue');

function setup() {
  const played = [];
  let idles = 0;
  const queue = new PlayQueue({ play: (i) => played.push(i.key), idle: () => (idles += 1) });
  return { queue, played, idles: () => idles };
}

test('joue un seul média à la fois puis passe au suivant', () => {
  const { queue, played, idles } = setup();
  queue.push([{ key: 'a' }, { key: 'b' }]);
  assert.deepEqual(played, ['a']);
  queue.done(queue.current.id);
  assert.deepEqual(played, ['a', 'b']);
  queue.done(queue.current.id);
  assert.equal(idles(), 1);
  queue.push([{ key: 'c' }]);
  assert.deepEqual(played, ['a', 'b', 'c']);
});

test('ignore les fins de lecture en retard', () => {
  const { queue, played } = setup();
  queue.push([{ key: 'a' }, { key: 'b' }, { key: 'c' }]);
  const { id } = queue.current;
  queue.skip();
  queue.done(id);
  assert.deepEqual(played, ['a', 'b']);
  assert.equal(queue.length, 1);
});

test('limite la file en cas de spam, et clear vide tout', () => {
  const { queue, idles } = setup();
  queue.push(Array.from({ length: 200 }, (_, i) => ({ key: String(i) })));
  assert.equal(queue.length + 1, MAX_WAITING); // dont celui à l’écran
  queue.clear();
  assert.equal(queue.length, 0);
  assert.equal(queue.current, null);
  assert.equal(idles(), 1);
});

test('annonce le nombre de médias en attente', () => {
  const counts = [];
  const queue = new PlayQueue({ play: () => {}, idle: () => {}, waiting: (n) => counts.push(n) });
  queue.push([{ key: 'a' }, { key: 'b' }, { key: 'c' }]);
  queue.push([{ key: 'd' }]);
  queue.skip();
  assert.deepEqual(counts, [2, 3, 2]);
});

test('distingue le texte d’un message de ses médias', () => {
  const { queue } = setup();
  queue.remember('1:t');
  assert.equal(queue.hasMediaFrom('1'), false);
  queue.remember('1:e:https://tenor.com/x');
  assert.equal(queue.hasMediaFrom('1'), true);
  assert.equal(queue.hasMediaFrom('12'), false);
});

test('ne retient un média qu’une fois', () => {
  const { queue } = setup();
  assert.equal(queue.remember('a'), true);
  assert.equal(queue.remember('a'), false);
});
