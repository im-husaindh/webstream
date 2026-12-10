import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../src/worker.js';
import { hashPassword } from '../src/password.js';

// Test people have already chosen this password. Pass defaultPassword to addPerson for one who has not.
export const PASSWORD = 'correct horse 1';
const CHOSEN = await hashPassword(PASSWORD);

export function makeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { prepare: (sql) => statement(sql) };
}

export const OWNER = '90317264';
export async function makeEnv() {
  const env = { DB: makeD1(), ADMIN_ID: OWNER, YOUTUBE_API_KEY: 'k' };
  await env.DB.prepare('INSERT INTO credential (user_id, pw_hash) VALUES (?1, ?2)').bind(OWNER, CHOSEN).run();
  return env;
}

export async function call(env, method, path, { body, raw, cookie, headers: extra = {}, ip = '1.1.1.1', ipHeader = 'CF-Connecting-IP', origin = 'http://localhost', type = 'application/json' } = {}) {
  const headers = { [ipHeader]: ip, ...extra };
  if (cookie) headers.Cookie = cookie;
  if (method !== 'GET') {
    if (origin) headers.Origin = origin;
    headers['Content-Type'] = type;
  }
  const response = await worker.fetch(new Request(`http://localhost${path}`, {
    method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  }), env);
  const text = await response.text();
  const setCookie = response.headers.get('Set-Cookie') ?? '';
  return { status: response.status, data: text ? JSON.parse(text) : null, setCookie, cookie: setCookie.split(';')[0] };
}

export async function addPerson(env, { id, name = 'A', mobile = '+911234567', role = 'audience', enabled = 1, defaultPassword = false }) {
  await env.DB.prepare('INSERT INTO person (id, name, mobile, role, enabled, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(id, name, mobile, role, enabled, Date.now()).run();
  if (!defaultPassword) await env.DB.prepare('INSERT INTO credential (user_id, pw_hash) VALUES (?1, ?2)').bind(id, CHOSEN).run();
}

// Fake YouTube Data API. Mutate the returned object to change what it reports.
export function fakeYouTube(t, { liveId = null, videos = {} } = {}) {
  const fake = { liveId, videos, error: false, channels: 0, playlistItems: 0, videoCalls: 0 };
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    if (fake.error) return Response.json({ error: { message: 'quotaExceeded' } }, { status: 403 });
    if (url.pathname.endsWith('/channels')) {
      fake.channels++;
      if (url.searchParams.get('forHandle') === '@nobody') return Response.json({ items: [] });
      return Response.json({ items: [{ snippet: { title: 'C' }, contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] });
    }
    if (url.pathname.endsWith('/playlistItems')) {
      fake.playlistItems++;
      return Response.json({ items: fake.liveId ? [{ contentDetails: { videoId: fake.liveId } }] : [] });
    }
    fake.videoCalls++;
    const items = url.searchParams.get('id').split(',').flatMap((id) => {
      const v = fake.videos[id] ?? (id === fake.liveId ? { live: 'live' } : null);
      return v ? [{ id, snippet: { title: `title ${id}`, liveBroadcastContent: v.live },
        status: { embeddable: v.embeddable ?? true }, liveStreamingDetails: {} }] : [];
    });
    return Response.json({ items });
  });
  return fake;
}
