import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, addPerson, OWNER, PASSWORD } from './helpers.js';

const ID = '40917263';
const login = (env, id = ID, opts = {}) => call(env, 'POST', '/api/login', { body: { id, password: PASSWORD }, ...opts });
const state = (env, cookie) => call(env, 'GET', '/api/state', { cookie });
async function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 });
  const env = await makeEnv();
  await addPerson(env, { id: ID, name: 'Sam' });
  return env;
}
const wait = (t, ms) => t.mock.timers.setTime(Date.now() + ms);

test('valid ID signs in with a safe cookie and no raw token stored', async (t) => {
  const env = await setup(t);
  const r = await login(env);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { role: 'audience', name: 'Sam', defaultPassword: false });
  assert.match(r.setCookie, /HttpOnly/);
  assert.match(r.setCookie, /SameSite=Strict/);
  const row = await env.DB.prepare('SELECT token_hash FROM session').first();
  assert.notEqual(row.token_hash, r.cookie.split('=')[1]);
});

test('owner signs in as admin without a person row', async () => {
  const r = await login(await makeEnv(), OWNER);
  assert.equal(r.status, 200);
  assert.equal(r.data.role, 'admin');
});

test('unknown and disabled IDs look the same', async (t) => {
  const env = await setup(t);
  await addPerson(env, { id: '55512345', enabled: 0 });
  const a = await login(env, '66612345');
  const b = await login(env, '55512345');
  assert.equal(a.status, 401);
  assert.equal(b.status, 401);
  assert.deepEqual(a.data, b.data);
});

test('second device is refused; same device is accepted', async (t) => {
  const env = await setup(t);
  const first = await login(env);
  const second = await login(env);
  assert.equal(second.status, 409);
  assert.equal(second.data.error, 'This ITS ID is already in use.');
  assert.equal((await login(env, ID, { cookie: first.cookie })).status, 200);
});

test('signing the other device out: an admin needs the right password, a viewer just the ITS ID', async (t) => {
  const env = await setup(t);
  await addPerson(env, { id: '58203914', name: 'Priya', role: 'admin' });
  const as = (id, password, extra = {}) => call(env, 'POST', '/api/login', { body: { id, password, takeOver: true, ...extra } });

  const first = await login(env, '58203914');
  const wrong = await as('58203914', 'nope');
  assert.equal(wrong.status, 401);
  assert.equal((await state(env, first.cookie)).status, 200, 'a wrong password kicks nobody');
  const second = await as('58203914', PASSWORD);
  assert.equal(second.status, 200);
  assert.equal((await state(env, first.cookie)).status, 401, 'the first device is signed out');
  assert.equal((await state(env, second.cookie)).status, 200);
  assert.equal((await login(env, '58203914')).status, 409, 'and the new one is now the one in use');

  const viewer = await login(env);
  assert.equal((await as(ID)).status, 200, 'a viewer needs no password');
  assert.equal((await state(env, viewer.cookie)).status, 401);
});

test('simultaneous logins: exactly one wins', async (t) => {
  const env = await setup(t);
  const results = await Promise.all([login(env), login(env)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
});

test('after 91 s of silence another device takes over', async (t) => {
  const env = await setup(t);
  const first = await login(env);
  wait(t, 91_000);
  assert.equal((await login(env)).status, 200);
  assert.equal((await state(env, first.cookie)).status, 401);
});

test('silence alone does not log out', async (t) => {
  const env = await setup(t);
  const first = await login(env);
  wait(t, 91_000);
  const r = await state(env, first.cookie);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { role: 'audience', name: 'Sam', id: ID, defaultPassword: false, live: null });
});

test('logout frees the ID', async (t) => {
  const env = await setup(t);
  const first = await login(env);
  assert.equal((await call(env, 'POST', '/api/logout', { cookie: first.cookie })).status, 204);
  assert.equal((await login(env)).status, 200);
});

test('disabled or deleted person loses the session', async (t) => {
  const env = await setup(t);
  const first = await login(env);
  await env.DB.prepare('UPDATE person SET enabled = 0').run();
  assert.equal((await state(env, first.cookie)).status, 401);
  await env.DB.prepare('UPDATE person SET enabled = 1').run();
  const again = await login(env);
  await env.DB.prepare('DELETE FROM person').run();
  assert.equal((await state(env, again.cookie)).status, 401);
});

test('sixth wrong try from one IP is blocked for 15 minutes', async (t) => {
  const env = await setup(t);
  for (let i = 0; i < 5; i++) assert.equal((await login(env, '66612345')).status, 401);
  const blocked = await login(env);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.data.error, 'Too many tries. Wait 15 minutes.');
  assert.equal((await login(env, OWNER, { ip: '2.2.2.2' })).status, 200);
  wait(t, 900_001);
  assert.equal((await login(env)).status, 200);
});

test('successful logins do not use up the limit', async (t) => {
  const env = await setup(t);
  let { cookie } = await login(env);
  for (let i = 0; i < 10; i++) {
    const r = await login(env, ID, { cookie });
    assert.equal(r.status, 200);
    cookie = r.cookie;
  }
});

test('parallel guessing cannot pass the limit', async (t) => {
  const env = await setup(t);
  const results = await Promise.all(Array.from({ length: 20 }, () => login(env, '66612345')));
  assert.equal(results.filter((r) => r.status === 401).length, 5);
  assert.equal(results.filter((r) => r.status === 429).length, 15);
});

test('bad bodies are 400 and a numeric id is refused', async () => {
  const env = await makeEnv();
  for (const raw of ['{', 'null', '[]'])
    assert.equal((await call(env, 'POST', '/api/login', { raw })).status, 400);
  assert.equal((await call(env, 'POST', '/api/login', { body: { id: Number(OWNER) } })).status, 401);
});

test('cross-site and non-JSON writes are refused', async () => {
  const env = await makeEnv();
  assert.equal((await login(env, OWNER, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await login(env, OWNER, { origin: '' })).status, 403);
  assert.equal((await login(env, OWNER, { type: 'text/plain' })).status, 415);
});

test('IPv6 guesses are limited by /64, not by full address', async (t) => {
  const env = await setup(t);
  const addresses = ['2001:db8:0:1::1', '2001:db8:0:1::2', '2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd',
    '2001:db8:0:1:ffff::', '2001:db8:0:1::5'];
  for (const ip of addresses) assert.equal((await login(env, '66612345', { ip })).status, 401);
  assert.equal((await login(env, '66612345', { ip: '2001:db8:0:1::99' })).status, 429);
  assert.equal((await login(env, ID, { ip: '2001:db8:0:2::1' })).status, 200);
});

test('behind Tailscale Funnel the visitor address comes from X-Forwarded-For', async (t) => {
  const env = await setup(t);
  env.CLIENT_IP_HEADER = 'X-Forwarded-For'; // set by the Docker start command, where CF-Connecting-IP is only the proxy
  const funnel = (id, ip) => login(env, id, { ip, ipHeader: 'X-Forwarded-For' });
  for (let i = 0; i < 5; i++) assert.equal((await funnel('66612345', '3.3.3.3')).status, 401);
  assert.equal((await funnel(ID, '3.3.3.3')).status, 429);
  assert.equal((await funnel(ID, '4.4.4.4')).status, 200);
});

test('without that setting a forged X-Forwarded-For cannot dodge the limit', async (t) => {
  const env = await setup(t);
  const forged = (n) => call(env, 'POST', '/api/login', { body: { id: '66612345', password: 'x' }, ip: '8.8.8.8', headers: { 'X-Forwarded-For': `1.2.3.${n}` } });
  for (let n = 0; n < 5; n++) assert.equal((await forged(n)).status, 401);
  assert.equal((await forged(9)).status, 429);
});

test('with that setting the proxy address in CF-Connecting-IP is ignored', async (t) => {
  const env = await setup(t);
  env.CLIENT_IP_HEADER = 'X-Forwarded-For';
  const guess = (n) => call(env, 'POST', '/api/login', { body: { id: '66612345', password: 'x' }, ip: `172.19.0.${n}`, headers: { 'X-Forwarded-For': '5.5.5.5, 172.19.0.1' } });
  for (let n = 0; n < 5; n++) assert.equal((await guess(n)).status, 401);
  assert.equal((await guess(9)).status, 429, 'same visitor, whatever the proxy says');
  const other = await call(env, 'POST', '/api/login', { body: { id: ID, password: PASSWORD }, ip: '172.19.0.3', headers: { 'X-Forwarded-For': '6.6.6.6' } });
  assert.equal(other.status, 200, 'another visitor behind the same proxy is not blocked');
});
