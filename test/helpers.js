import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../src/worker.js';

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
export const makeEnv = () => ({ DB: makeD1(), ADMIN_ID: OWNER, YOUTUBE_API_KEY: 'k' });

export async function call(env, method, path, { body, raw, cookie, ip = '1.1.1.1', origin = 'http://localhost', type = 'application/json' } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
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

export async function addPerson(env, { id, name = 'A', mobile = '+911234567', role = 'audience', enabled = 1 }) {
  await env.DB.prepare('INSERT INTO person (id, name, mobile, role, enabled, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(id, name, mobile, role, enabled, Date.now()).run();
}
