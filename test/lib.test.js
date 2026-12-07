import test from 'node:test';
import assert from 'node:assert/strict';
import { playerAction, filterPeople, sortPeople, readPlayerMessage, playerView } from '../public/lib.js';

test('playerAction', () => {
  assert.equal(playerAction(null, null, false), 'keep');
  assert.equal(playerAction(null, 'a', false), 'load');
  assert.equal(playerAction('a', 'a', false), 'keep');
  assert.equal(playerAction('a', 'a', true), 'load');
  assert.equal(playerAction('a', 'b', false), 'load');
  assert.equal(playerAction('a', null, false), 'remove');
});

const PEOPLE = [
  { name: 'Sam', id: '40917263', mobile: '+919876543210', role: 'audience', status: 'watching' },
  { name: 'Priya', id: '58203914', mobile: '+911112223334', role: 'admin', status: 'online' },
];
const names = (list) => list.map((p) => p.name);

test('filterPeople matches name, ID or mobile', () => {
  assert.deepEqual(names(filterPeople(PEOPLE, 'PRI')), ['Priya']);
  assert.deepEqual(names(filterPeople(PEOPLE, '4091')), ['Sam']);
  assert.deepEqual(names(filterPeople(PEOPLE, ' 98765 ')), ['Sam']);
  assert.deepEqual(names(filterPeople(PEOPLE, '')), ['Sam', 'Priya']);
});

test('sortPeople sorts a copy both ways', () => {
  assert.deepEqual(names(sortPeople(PEOPLE, 'name', 1)), ['Priya', 'Sam']);
  assert.deepEqual(names(sortPeople(PEOPLE, 'name', -1)), ['Sam', 'Priya']);
  assert.deepEqual(names(PEOPLE), ['Sam', 'Priya']);
});

test('readPlayerMessage picks out what the player reports', () => {
  const read = (m) => readPlayerMessage(JSON.stringify(m));
  assert.deepEqual(read({ event: 'onStateChange', info: 1 }), { state: 1 });
  assert.deepEqual(read({ event: 'infoDelivery', info: { playerState: 2, muted: false, volume: 40, currentTime: 3 } }),
    { state: 2, muted: false, volume: 40 });
  assert.equal(read({ event: 'infoDelivery', info: { currentTime: 3 } }), null);
  for (const data of ['not json', 'null', '{"event":"onReady","info":null}', { info: {} }])
    assert.equal(readPlayerMessage(data), null);
});

test('playerView covers the video until it is really playing', () => {
  assert.equal(playerView(-1, false), 'loading');
  assert.equal(playerView(1, false), 'loading');
  assert.equal(playerView(1, true), 'playing');
  assert.equal(playerView(3, true), 'buffering');
  assert.equal(playerView(2, false), 'paused');
  assert.equal(playerView(0, true), 'ended');
});

test('a player error is reported and shown', () => {
  assert.deepEqual(readPlayerMessage('{"event":"onError","info":150}'), { failed: true });
  assert.equal(playerView(-1, false, true), 'error');
  assert.equal(playerView(1, true, true), 'error');
});
