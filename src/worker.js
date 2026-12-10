import { isValidId, cleanMobile } from '../public/lib.js';
import { parseChannel, parseVideoId, lookupChannel, findLive, checkVideo } from './youtube.js';
import { hashPassword, verifyPassword, same, MIN_LENGTH, MAX_LENGTH } from './password.js';

const SILENCE_MS = 90_000;
const LOGIN_WINDOW_MS = 900_000;
const LOGIN_TRIES = 5;
const LIVE_CACHE_MS = 30_000;

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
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
  const chosen = await one(env, 'SELECT 1 AS yes FROM credential WHERE user_id = ?1', account.id);
  return { ...account, tokenHash, defaultPassword: account.role === 'admin' && !chosen };
}

// No credential row means the person is still on the default password, their ITS ID. They may keep it.
async function checkPassword(env, id, password) {
  const usable = typeof password === 'string' && password.length <= 256;
  const row = usable && await one(env, 'SELECT pw_hash FROM credential WHERE user_id = ?1', id);
  // Every path does one hash, so the time taken does not say whether an account exists or has a custom password.
  if (!row) {
    await hashPassword(usable ? password : '');
    return { ok: usable && same(password, id), defaultPassword: true };
  }
  return { ok: await verifyPassword(password, row.pw_hash), defaultPassword: false };
}

function passwordProblem(next, current) {
  if (typeof next !== 'string' || next.length < MIN_LENGTH || next.length > MAX_LENGTH) {
    return `Password must be ${MIN_LENGTH} to ${MAX_LENGTH} characters.`;
  }
  if (next === current) return 'Choose a password different from the current one.';
  return null;
}

// One IPv6 user controls a whole /64, so the login limit counts that prefix, not the full address.
function limitKey(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':');
}

// On Cloudflare, CF-Connecting-IP is the visitor. Behind our own proxies (Docker, Caddy, Tailscale Funnel) it is only
// the proxy, so CLIENT_IP_HEADER=X-Forwarded-For makes the first address of that header the visitor. Never set it
// where visitors can reach the app directly, because they could then write that header themselves.
const clientIp = (request, env) => limitKey((env.CLIENT_IP_HEADER === 'X-Forwarded-For'
  ? request.headers.get('X-Forwarded-For')?.split(',')[0].trim()
  : request.headers.get('CF-Connecting-IP')) ?? 'local');

// Count the try before checking the password, so parallel guesses cannot slip past the limit.
async function countTry(env, ip) {
  const now = Date.now();
  const { failures } = await one(env, `
    INSERT INTO login_attempt (ip, failures, window_start) VALUES (?1, 1, ?2)
    ON CONFLICT(ip) DO UPDATE SET
      failures = CASE WHEN window_start < ?3 THEN 1 ELSE failures + 1 END,
      window_start = CASE WHEN window_start < ?3 THEN ?2 ELSE window_start END
    RETURNING failures`, ip, now, now - LOGIN_WINDOW_MS);
  if (failures > LOGIN_TRIES) throw new HttpError(429, 'Too many tries. Wait 15 minutes.');
}

const forgiveTry = (env, ip, tries = 1) => run(env, 'UPDATE login_attempt SET failures = MAX(failures - ?2, 0) WHERE ip = ?1', ip, tries);

async function login(request, env) {
  const { id, password, takeOver } = await body(request);
  const now = Date.now();
  const ip = clientIp(request, env);
  await countTry(env, ip);

  const account = typeof id === 'string' ? await findAccount(env, id) : null;
  // The same answer for an unknown ITS ID, a disabled person and a wrong password.
  // Only admins have a password. A viewer is let in by the ITS ID alone. An admin who sent none is asked for it, which
  // does tell the sign-in screen that this ITS ID is an admin's; the try is counted, so guessing IDs this way is limited.
  if (account?.role === 'admin' && (password === undefined || password === null || password === '')) {
    throw new HttpError(401, 'Enter your password.', { needsPassword: true });
  }
  const checked = !account ? await checkPassword(env, '', password)
    : account.role === 'admin' ? await checkPassword(env, id, password)
    : { ok: true, defaultPassword: false };
  if (!account || !checked.ok) throw new HttpError(401, 'ITS ID or password is wrong.');
  await forgiveTry(env, ip, account.role === 'admin' ? 2 : 1); // an admin's first request, asking for the password, was counted too

  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const oldHash = await cookieHash(request);
  const claimed = await run(env, `
    INSERT INTO session (user_id, token_hash, last_seen) VALUES (?1, ?2, ?3)
    ON CONFLICT(user_id) DO UPDATE SET token_hash = ?2, last_seen = ?3
    WHERE ?6 = 1 OR session.last_seen < ?4 OR session.token_hash = ?5`,
    id, await sha256(token), now, now - SILENCE_MS, oldHash, takeOver === true ? 1 : 0); // takeOver: they confirmed, and the password was right
  if (!claimed.meta.changes) throw new HttpError(409, 'This ITS ID is already in use.');
  if (oldHash) await run(env, 'DELETE FROM session WHERE token_hash = ?1', oldHash);

  return json({ role: account.role, name: account.name, defaultPassword: checked.defaultPassword }, 200, { 'Set-Cookie': cookie(request, token, 2_592_000) });
}

async function changePassword(request, env, user) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only admins have passwords.');
  const { current, next } = await body(request);
  const ip = clientIp(request, env);
  await countTry(env, ip);
  if (!(await checkPassword(env, user.id, current)).ok) throw new HttpError(401, 'Current password is wrong.');
  await forgiveTry(env, ip);
  const problem = passwordProblem(next, current);
  if (problem) throw new HttpError(400, problem);
  await run(env, `INSERT INTO credential (user_id, pw_hash) VALUES (?1, ?2)
    ON CONFLICT(user_id) DO UPDATE SET pw_hash = ?2`, user.id, await hashPassword(next));
  return json(null, 204);
}

function checkFields({ name, mobile, role, enabled }) {
  const clean = {};
  if (name !== undefined) {
    clean.name = typeof name === 'string' ? name.trim() : '';
    if (!clean.name || clean.name.length > 80) throw new HttpError(400, 'Name must be 1 to 80 characters.');
  }
  if (mobile !== undefined) {
    clean.mobile = cleanMobile(mobile);
    if (!clean.mobile) throw new HttpError(400, 'Mobile number must be 7 to 15 digits.');
  }
  if (role !== undefined) {
    if (role !== 'admin' && role !== 'audience') throw new HttpError(400, 'Role must be admin or audience.');
    clean.role = role;
  }
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'Enabled must be true or false.');
    clean.enabled = enabled ? 1 : 0;
  }
  return clean;
}

const BAD_ID = 'ITS ID must be 8 digits, not a repeated digit or a straight run.';
const ID_TAKEN = 'That ITS ID is already taken.';
const endSession = (env, id) => run(env, 'DELETE FROM session WHERE user_id = ?1', id);

const readConfig = (env) => one(env, 'SELECT * FROM config WHERE id = 1');
const liveOf = (config) => config.live_video_id ? { videoId: config.live_video_id, title: config.live_title } : null;

async function refreshLive(env, config, startedAt) {
  const key = env.YOUTUBE_API_KEY;
  const override = config.override_video_id;
  let live = null;
  let error = null;
  try {
    const video = override ? await checkVideo(override, key) : null;
    if (video?.status === 'upcoming') {
      live = null;
    } else if (video?.status === 'live' && video.embeddable) {
      live = { videoId: override, title: video.title };
    } else {
      if (override) {
        await run(env, 'UPDATE config SET override_video_id = NULL WHERE override_video_id = ?1', override);
      }
      if (config.uploads) live = await findLive(config.uploads, key);
    }
  } catch (e) {
    error = e.message;
  }
  // checked_at no longer matches if an admin changed the settings meanwhile, so a stale result is dropped.
  if (error) await run(env, 'UPDATE config SET last_error = ?1 WHERE checked_at = ?2', error, startedAt);
  else {
    await run(env, 'UPDATE config SET live_video_id = ?1, live_title = ?2, last_error = NULL WHERE checked_at = ?3',
      live?.videoId ?? null, live?.title ?? null, startedAt);
  }
}

async function getConfig(env) {
  const now = Date.now();
  // Only the request that wins this update calls YouTube.
  const won = await run(env, 'UPDATE config SET checked_at = ?1 WHERE id = 1 AND checked_at <= ?2', now, now - LIVE_CACHE_MS);
  if (won.meta.changes) {
    const config = await readConfig(env);
    if (config.uploads || config.override_video_id) await refreshLive(env, config, now);
  }
  return readConfig(env);
}

async function streamSettings(env) {
  const config = await getConfig(env);
  return json({
    channel: config.channel,
    overrideVideoId: config.override_video_id,
    broadcasting: Boolean(config.broadcasting),
    live: liveOf(config),
    lastError: config.last_error,
  });
}

async function youtube(call) {
  try {
    return await call;
  } catch (e) {
    throw new HttpError(502, `YouTube: ${e.message}`);
  }
}

async function saveStream(request, env) {
  const { channel, overrideUrl, broadcasting } = await body(request);
  const changes = {};
  if (broadcasting !== undefined) {
    if (typeof broadcasting !== 'boolean') throw new HttpError(400, 'Broadcasting must be true or false.');
    changes.broadcasting = broadcasting ? 1 : 0;
  }
  if (channel !== undefined) {
    if (channel === '') Object.assign(changes, { channel: null, uploads: null });
    else {
      const parsed = parseChannel(channel);
      if (!parsed) throw new HttpError(400, 'Paste the channel @handle or channel link.');
      const found = await youtube(lookupChannel(parsed, env.YOUTUBE_API_KEY));
      if (!found) throw new HttpError(400, 'Channel not found.');
      Object.assign(changes, { channel: found.label, uploads: found.uploads });
    }
  }
  if (overrideUrl !== undefined) {
    if (overrideUrl === '') changes.override_video_id = null;
    else {
      const videoId = parseVideoId(overrideUrl);
      if (!videoId) throw new HttpError(400, 'Paste a YouTube video link.');
      const video = await youtube(checkVideo(videoId, env.YOUTUBE_API_KEY));
      if (video.status === 'ended') throw new HttpError(400, 'That video is not live or scheduled.');
      if (!video.embeddable) throw new HttpError(400, 'That video does not allow embedding.');
      changes.override_video_id = videoId;
    }
  }
  if ('uploads' in changes || 'override_video_id' in changes) {
    Object.assign(changes, { checked_at: 0, live_video_id: null, live_title: null, last_error: null });
  }
  const columns = Object.keys(changes); // fixed names set above, never from the request
  if (columns.length) {
    await run(env, `UPDATE config SET ${columns.map((c, i) => `${c} = ?${i + 1}`).join(', ')} WHERE id = 1`,
      ...Object.values(changes));
  }
  return streamSettings(env);
}

async function listPeople(env) {
  const config = await getConfig(env);
  const onAir = Boolean(config.broadcasting && config.live_video_id);
  const since = Date.now() - SILENCE_MS;
  const { results } = await env.DB.prepare(`
    SELECT id, name, mobile, role, enabled, last_seen FROM person
    LEFT JOIN session ON session.user_id = person.id ORDER BY name`).all();
  return results.map(({ last_seen, enabled, ...person }) => ({
    ...person,
    enabled: Boolean(enabled),
    signedIn: last_seen != null, // a silent session can still resume, so it can still be signed out
    status: !enabled ? 'disabled' : !(last_seen >= since) ? 'offline'
      : onAir && person.role === 'audience' ? 'watching' : 'online',
  }));
}

async function addPerson(request, env) {
  const data = await body(request);
  if (!isValidId(data.id)) throw new HttpError(400, BAD_ID);
  if (data.id === env.ADMIN_ID) throw new HttpError(409, ID_TAKEN);
  const { name, mobile, role } = checkFields({ name: data.name ?? '', mobile: data.mobile ?? '', role: data.role ?? '' });
  const added = await run(env, `INSERT OR IGNORE INTO person (id, name, mobile, role, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5)`, data.id, name, mobile, role, Date.now());
  if (!added.meta.changes) throw new HttpError(409, ID_TAKEN);
  return json({ id: data.id }, 201);
}

async function updatePerson(request, env, user, id) {
  const person = await one(env, 'SELECT * FROM person WHERE id = ?1', id);
  if (!person) throw new HttpError(404, 'No such person.');
  const data = await body(request);
  const next = { ...person, ...checkFields(data), id: data.newId ?? id };
  if (next.id !== id) {
    if (!isValidId(next.id)) throw new HttpError(400, BAD_ID);
    if (next.id === env.ADMIN_ID) throw new HttpError(409, ID_TAKEN);
  }
  if (id === user.id && (next.id !== id || next.role !== person.role || !next.enabled)) {
    throw new HttpError(400, 'You cannot remove your own access.');
  }
  const updated = await run(env, `UPDATE OR IGNORE person SET id = ?1, name = ?2, mobile = ?3, role = ?4, enabled = ?5
    WHERE id = ?6`, next.id, next.name, next.mobile, next.role, next.enabled, id);
  if (!updated.meta.changes) throw new HttpError(409, ID_TAKEN);
  // A new ITS ID or a new role starts again on the default password, the ITS ID.
  if (next.id !== id || next.role !== person.role) await run(env, 'DELETE FROM credential WHERE user_id = ?1', id);
  if (next.id !== id || !next.enabled) await endSession(env, id);
  return json({ id: next.id });
}

async function admin(request, env, user, path) {
  const method = request.method;
  const [resource, id, extra] = path.split('/');
  if (path === 'stream' && method === 'GET') return streamSettings(env);
  if (path === 'stream' && method === 'PUT') return saveStream(request, env);
  if (extra === undefined && resource === 'people') {
    if (!id && method === 'GET') return json(await listPeople(env));
    if (!id && method === 'POST') return addPerson(request, env);
    if (id && method === 'PATCH') return updatePerson(request, env, user, id);
    if (id && method === 'DELETE') {
      if (id === user.id) throw new HttpError(400, 'You cannot remove your own access.');
      const removed = await run(env, 'DELETE FROM person WHERE id = ?1', id);
      if (!removed.meta.changes) throw new HttpError(404, 'No such person.');
      await run(env, 'DELETE FROM credential WHERE user_id = ?1', id);
      await endSession(env, id);
      return json(null, 204);
    }
  }
  if (extra === 'reset-password' && resource === 'people' && id && method === 'POST') {
    if (id === user.id) throw new HttpError(400, 'Use Change password for your own account.');
    const target = await one(env, 'SELECT role FROM person WHERE id = ?1', id);
    if (!target) throw new HttpError(404, 'No such person.');
    if (target.role !== 'admin') throw new HttpError(400, 'Only admins have passwords.');
    await run(env, 'DELETE FROM credential WHERE user_id = ?1', id);
    await endSession(env, id);
    return json(null, 204);
  }
  if (extra === undefined && resource === 'session' && id && method === 'DELETE') {
    if (id === env.ADMIN_ID && id !== user.id) throw new HttpError(404, 'No such person.');
    await endSession(env, id);
    return json(null, 204);
  }
  throw new HttpError(404, 'Not found.');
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
  if (method === 'GET' && pathname === '/api/state') {
    const config = await getConfig(env);
    const live = user.role === 'admin' || config.broadcasting ? liveOf(config) : null;
    return json({ role: user.role, name: user.name, id: user.id, defaultPassword: user.defaultPassword, live });
  }
  if (method === 'POST' && pathname === '/api/password') return changePassword(request, env, user);
  if (pathname.startsWith('/api/admin/')) {
    if (user.role !== 'admin') throw new HttpError(403, 'Admins only.');
    return admin(request, env, user, pathname.slice('/api/admin/'.length));
  }
  throw new HttpError(404, 'Not found.');
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message, ...error.extra }, error.status);
      console.error(error.message);
      return json({ error: 'Something went wrong.' }, 500);
    }
  },
};
