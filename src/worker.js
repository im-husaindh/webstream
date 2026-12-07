const SILENCE_MS = 90_000;
const LOGIN_WINDOW_MS = 900_000;
const LOGIN_TRIES = 5;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(data === null ? null : JSON.stringify(data), {
    status,
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json', ...headers },
  });
}

const one = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();

const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

async function cookieHash(request) {
  const token = /(?:^|;\s*)ws=([0-9a-f]{64})/.exec(request.headers.get('Cookie') ?? '')?.[1];
  return token ? sha256(token) : '';
}

function cookie(request, value, maxAge) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `ws=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

async function body(request) {
  const data = await request.json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Invalid request.');
  return data;
}

async function findAccount(env, id) {
  if (env.ADMIN_ID && id === env.ADMIN_ID) return { id, name: 'Owner', role: 'admin' };
  return one(env, 'SELECT id, name, role FROM person WHERE id = ?1 AND enabled = 1', id);
}

async function currentUser(request, env) {
  const tokenHash = await cookieHash(request);
  if (!tokenHash) return null;
  const session = await one(env, 'SELECT user_id FROM session WHERE token_hash = ?1', tokenHash);
  if (!session) return null;
  const account = await findAccount(env, session.user_id);
  if (!account) {
    await run(env, 'DELETE FROM session WHERE token_hash = ?1', tokenHash);
    return null;
  }
  await run(env, 'UPDATE session SET last_seen = ?1 WHERE token_hash = ?2', Date.now(), tokenHash);
  return { ...account, tokenHash };
}

async function login(request, env) {
  const { id } = await body(request);
  const now = Date.now();
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
  // Count the try before checking the ID, so parallel guesses cannot slip past the limit.
  const { failures } = await one(env, `
    INSERT INTO login_attempt (ip, failures, window_start) VALUES (?1, 1, ?2)
    ON CONFLICT(ip) DO UPDATE SET
      failures = CASE WHEN window_start < ?3 THEN 1 ELSE failures + 1 END,
      window_start = CASE WHEN window_start < ?3 THEN ?2 ELSE window_start END
    RETURNING failures`, ip, now, now - LOGIN_WINDOW_MS);
  if (failures > LOGIN_TRIES) throw new HttpError(429, 'Too many tries. Wait 15 minutes.');

  const account = typeof id === 'string' ? await findAccount(env, id) : null;
  if (!account) throw new HttpError(401, 'That ID is not recognised.');
  await run(env, 'UPDATE login_attempt SET failures = failures - 1 WHERE ip = ?1', ip);

  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const oldHash = await cookieHash(request);
  const claimed = await run(env, `
    INSERT INTO session (user_id, token_hash, last_seen) VALUES (?1, ?2, ?3)
    ON CONFLICT(user_id) DO UPDATE SET token_hash = ?2, last_seen = ?3
    WHERE session.last_seen < ?4 OR session.token_hash = ?5`,
    id, await sha256(token), now, now - SILENCE_MS, oldHash);
  if (!claimed.meta.changes) throw new HttpError(409, 'This ID is already in use.');
  if (oldHash) await run(env, 'DELETE FROM session WHERE token_hash = ?1', oldHash);

  return json({ role: account.role, name: account.name }, 200, { 'Set-Cookie': cookie(request, token, 2_592_000) });
}

async function route(request, env) {
  const { pathname } = new URL(request.url);
  const method = request.method;

  if (method !== 'GET') {
    if (request.headers.get('Origin') !== new URL(request.url).origin) throw new HttpError(403, 'Not allowed.');
    if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
  }
  if (method === 'POST' && pathname === '/api/login') return login(request, env);

  const user = await currentUser(request, env);
  if (!user) throw new HttpError(401, 'Please sign in.');

  if (method === 'POST' && pathname === '/api/logout') {
    await run(env, 'DELETE FROM session WHERE token_hash = ?1', user.tokenHash);
    return json(null, 204, { 'Set-Cookie': cookie(request, '', 0) });
  }
  if (method === 'GET' && pathname === '/api/state') return json({ role: user.role, name: user.name, live: null });
  throw new HttpError(404, 'Not found.');
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error(error.message);
      return json({ error: 'Something went wrong.' }, 500);
    }
  },
};
