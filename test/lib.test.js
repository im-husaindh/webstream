import test from 'node:test';
import assert from 'node:assert/strict';
import { playerAction, filterPeople, sortPeople } from '../public/lib.js';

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
