import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, addPerson, fakeYouTube, OWNER, PASSWORD } from './helpers.js';

const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';
const O = 'ooooooooooo';
const SAM = '40917263';
const url = (id) => `https://youtu.be/${id}`;
const live = (id) => ({ videoId: id, title: `title ${id}` });
const login = (env, id) => call(env, 'POST', '/api/login', { body: { id, password: PASSWORD } });

async function setup(t, { channel = '@NASA', liveId = A, videos } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 });
  const env = await makeEnv();
  const yt = fakeYouTube(t, { liveId, videos });
  await addPerson(env, { id: SAM });
  const admin = (await login(env, OWNER)).cookie;
  const sam = (await login(env, SAM)).cookie;
  const put = (body) => call(env, 'PUT', '/api/admin/stream', { cookie: admin, body });
  const stream = async () => (await call(env, 'GET', '/api/admin/stream', { cookie: admin })).data;
  const watch = async () => (await call(env, 'GET', '/api/state', { cookie: sam })).data.live;
  const later = (ms = 31_000) => t.mock.timers.setTime(Date.now() + ms);
  if (channel) assert.equal((await put({ channel })).status, 200);
  return { env, yt, admin, sam, put, stream, watch, later };
}

test('saving a channel shows its live', async (t) => {
  const { watch, stream } = await setup(t);
  assert.deepEqual(await watch(), live(A));
  assert.equal((await stream()).channel, '@NASA');
});

test('unknown channel is refused and nothing changes', async (t) => {
  const { put, stream } = await setup(t);
  assert.equal((await put({ channel: '@nobody' })).status, 400);
  assert.equal((await put({ channel: 'Some Name' })).status, 400);
  assert.equal((await stream()).channel, '@NASA');
});

test('result is cached for 30 s and refreshed once', async (t) => {
  const { yt, watch, later } = await setup(t);
  const before = yt.playlistItems;
  await watch();
  await watch();
  assert.equal(yt.playlistItems, before);
  later();
  await Promise.all(Array.from({ length: 10 }, watch));
  assert.equal(yt.playlistItems, before + 1);
});

test('ended, new and replaced lives are followed', async (t) => {
  const { yt, watch, later } = await setup(t);
  yt.liveId = null; later();
  assert.equal(await watch(), null);
  yt.liveId = B; later();
  assert.deepEqual(await watch(), live(B));
  yt.liveId = A; later();
  assert.deepEqual(await watch(), live(A));
});

test('YouTube errors keep the last live and show to admins only', async (t) => {
  const { yt, watch, stream, later } = await setup(t);
  yt.error = true; later();
  assert.deepEqual(await watch(), live(A));
  assert.equal((await stream()).lastError, 'quotaExceeded');
  yt.error = false; later();
  await watch();
  assert.equal((await stream()).lastError, null);
});

test('override wins while live, waits while scheduled, clears when ended', async (t) => {
  const videos = { [O]: { live: 'live' } };
  const { yt, put, watch, stream, later } = await setup(t, { videos });
  assert.equal((await put({ overrideUrl: url(O) })).status, 200);
  assert.deepEqual(await watch(), live(O));
  yt.videos[O] = { live: 'upcoming' }; later();
  assert.equal(await watch(), null);
  yt.videos[O] = { live: 'none' }; later();
  assert.deepEqual(await watch(), live(A));
  assert.equal((await stream()).overrideVideoId, null);
});

test('unusable override URLs are refused', async (t) => {
  const { put } = await setup(t, { videos: { [O]: { live: 'none' }, [B]: { live: 'live', embeddable: false } } });
  for (const overrideUrl of ['https://evil.com/x', url(O), url(B)])
    assert.equal((await put({ overrideUrl })).status, 400, overrideUrl);
});

test('broadcasting off hides the stream from the audience only', async (t) => {
  const { env, admin, put, watch } = await setup(t);
  await put({ broadcasting: false });
  assert.equal(await watch(), null);
  assert.deepEqual((await call(env, 'GET', '/api/state', { cookie: admin })).data.live, live(A));
});

test('no channel means no YouTube calls', async (t) => {
  const { yt, watch } = await setup(t, { channel: null });
  assert.equal(await watch(), null);
  assert.equal(yt.playlistItems + yt.videoCalls + yt.channels, 0);
});

test('watching means online audience while on air', async (t) => {
  const { env, admin, put, watch } = await setup(t);
  await addPerson(env, { id: '58203914', role: 'admin' });
  await login(env, '58203914');
  await watch();
  const statuses = async () => Object.fromEntries(
    (await call(env, 'GET', '/api/admin/people', { cookie: admin })).data.map((p) => [p.id, p.status]));
  assert.deepEqual(await statuses(), { [SAM]: 'watching', '58203914': 'online' });
  await put({ broadcasting: false });
  assert.equal((await statuses())[SAM], 'online');
});
