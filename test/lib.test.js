import test from 'node:test';
import assert from 'node:assert/strict';
import { playerAction } from '../public/lib.js';

test('playerAction', () => {
  assert.equal(playerAction(null, null, false), 'keep');
  assert.equal(playerAction(null, 'a', false), 'load');
  assert.equal(playerAction('a', 'a', false), 'keep');
  assert.equal(playerAction('a', 'a', true), 'load');
  assert.equal(playerAction('a', 'b', false), 'load');
  assert.equal(playerAction('a', null, false), 'remove');
});
