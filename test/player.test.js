import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayer } from '../public/player.js';

const ORIGIN = 'https://www.youtube-nocookie.com';

// Just enough of a page for the player: each iframe records what is posted to it.
function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const frames = [];
  const handlers = {};
  globalThis.addEventListener = (type, fn) => { handlers[type] = fn; };
  globalThis.document = {
    visibilityState: 'hidden',
    addEventListener() {},
    createElement() {
      const sent = [];
      const frame = { sent, setAttribute() {}, addEventListener() {},
        contentWindow: { postMessage: (m) => sent.push(JSON.parse(m)) } };
      frames.push(frame);
      return frame;
    },
  };
  const element = { replaceChildren() {}, addEventListener() {} };
  const root = {
    dataset: {},
    classList: { add() {}, remove() {}, contains: () => false },
    querySelector: () => element,
    querySelectorAll: () => [],
    addEventListener: (type, fn) => { handlers[type] = fn; },
  };
  const player = createPlayer(root);
  player.load({ videoId: 'abcdefghijk', title: 'T' });
  const press = (act) => handlers.click({ target: { closest: () => ({ dataset: { act } }) } });
  const report = (info) => handlers.message({ origin: ORIGIN, source: frames.at(-1).contentWindow,
    data: JSON.stringify({ event: 'infoDelivery', info }) });
  const tap = (pointerType) => {
    handlers.pointerdown?.({ pointerType });
    handlers.click({ target: { closest: () => null, matches: (s) => s === '.surface' } });
  };
  const key = (k) => handlers.keydown({ key: k, target: { closest: () => null }, preventDefault() {} });
  return { frames, press, report, root, tap, key };
}

test('LIVE reloads the stream in the same player, because a stream without DVR cannot be seeked', (t) => {
  const { frames, press, report, root } = setup(t);
  report({ playerState: 1, muted: false });
  press('live');
  assert.equal(frames.length, 1); // same player, so the viewer's sound choice survives
  const { func, args } = frames[0].sent.at(-1);
  assert.deepEqual([func, args], ['loadVideoById', ['abcdefghijk']]);
  assert.ok(!frames[0].sent.some((m) => m.func === 'seekTo'));
  assert.equal(root.dataset.muted, 'false');
});

test('Reload still builds a new player, for a frozen one', (t) => {
  const { frames, press, report } = setup(t);
  report({ playerState: 1 });
  press('reload');
  assert.equal(frames.length, 2);
});

test('the viewer cannot pause: not by clicking, tapping or keys', (t) => {
  const { frames, report, tap, key } = setup(t);
  report({ playerState: 1 });
  tap('mouse');
  tap('touch');
  key(' ');
  key('k');
  assert.ok(!frames[0].sent.some((m) => m.func === 'pauseVideo'));
});
