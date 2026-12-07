import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChannel, parseVideoId, findLive } from '../src/youtube.js';

test('parseChannel', () => {
  for (const i of ['@NASA', 'https://www.youtube.com/@NASA', 'https://youtube.com/@NASA/live?si=x', 'youtube.com/@NASA/'])
    assert.deepEqual(parseChannel(i), { handle: '@NASA' });
  assert.deepEqual(parseChannel('https://www.youtube.com/channel/UCLA_DiR1FfKNvjuUpBHmylQ'),
    { channelId: 'UCLA_DiR1FfKNvjuUpBHmylQ' });
  for (const i of ['NASA Official', 'https://evil.com/@NASA', ''])
    assert.equal(parseChannel(i), null);
});

test('parseVideoId', () => {
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1', 'https://youtu.be/dQw4w9WgXcQ',
    'https://youtube.com/live/dQw4w9WgXcQ?si=x', 'https://www.youtube.com/embed/dQw4w9WgXcQ'])
    assert.equal(parseVideoId(u), 'dQw4w9WgXcQ');
  for (const u of ['https://evil.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ', 'https://youtu.be/short'])
    assert.equal(parseVideoId(u), null);
});

test('findLive picks the newest embeddable live', async (t) => {
  const v = (id, live, embeddable, start) => ({ id, snippet: { title: id, liveBroadcastContent: live },
    status: { embeddable }, liveStreamingDetails: { actualStartTime: start } });
  t.mock.method(globalThis, 'fetch', async (url) => Response.json(String(url).includes('/playlistItems')
    ? { items: ['a', 'b', 'c', 'd'].map((id) => ({ contentDetails: { videoId: id } })) }
    : { items: [v('a', 'live', true, '2026-01-01T00:00:00Z'), v('b', 'live', true, '2026-01-02T00:00:00Z'),
      v('c', 'live', false, '2026-01-03T00:00:00Z'), v('d', 'none', true, '2026-01-04T00:00:00Z')] }));
  assert.deepEqual(await findLive('UU1', 'k'), { videoId: 'b', title: 'b' });
});

test('API errors throw', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'quotaExceeded' } }, { status: 403 }));
  await assert.rejects(findLive('UU1', 'k'), /quotaExceeded/);
});
