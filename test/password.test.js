import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, addPerson, OWNER, PASSWORD } from './helpers.js';
import { hashPassword, verifyPassword } from '../src/password.js';

const ADMIN = '58203914';
const NEW = '40917263'; // an admin who has not chosen a password yet
const VIEWER = '88812345'; // a viewer: signs in with the ITS ID alone
const login = (env, id, password, opts = {}) => call(env, 'POST', '/api/login', { body: { id, password }, ...opts });
const change = (env, cookie, body, ip) => call(env, 'POST', '/api/password', { cookie, body, ip });
const reset = (env, cookie, id) => call(env, 'POST', `/api/admin/people/${id}/reset-password`, { cookie });

async function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 });
  const env = await makeEnv();
  await addPerson(env, { id: ADMIN, name: 'Priya', role: 'admin' });
  await addPerson(env, { id: NEW, name: 'Sam', role: 'admin', defaultPassword: true });
  await addPerson(env, { id: VIEWER, name: 'Vik', defaultPassword: true });
  const admin = (await login(env, ADMIN, PASSWORD)).cookie;
  return { env, admin };
}

test('hashes are salted, slow-format and verify only the right password', async () => {
  const a = await hashPassword('s3cret pass');
  const b = await hashPassword('s3cret pass');
  assert.match(a, /^pbkdf2-sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('s3cret pass', a), true);
  assert.equal(await verifyPassword('s3cret pasS', a), false);
  assert.equal(await verifyPassword('s3cret pass', 'plain'), false);
});

test('a new admin signs in with their ITS ID as the password', async (t) => {
  const { env } = await setup(t);
  const r = await login(env, NEW, NEW);
  assert.equal(r.status, 200);
  assert.equal(r.data.defaultPassword, true);
  const state = await call(env, 'GET', '/api/state', { cookie: r.cookie });
  assert.deepEqual(state.data, { role: 'admin', name: 'Sam', id: NEW, defaultPassword: true, live: null });
});

test('wrong password, wrong ITS ID and disabled people get the same answer', async (t) => {
  const { env } = await setup(t);
  await addPerson(env, { id: '66612345', enabled: 0 });
  const answers = [];
  let n = 0;
  for (const [id, password] of [[NEW, 'nope'], ['55512345', 'nope'], ['66612345', PASSWORD], [NEW, 123], [NEW, 'x'.repeat(5000)]]) {
    const r = await login(env, id, password, { ip: `9.9.9.${n++}` });
    assert.equal(r.status, 401, `${id} ${String(password).slice(0, 5)}`);
    answers.push(r.data.error);
  }
  assert.equal(new Set(answers).size, 1);
});

test('the default password is allowed to stay: everything works without changing it', async (t) => {
  const { env } = await setup(t);
  await addPerson(env, { id: '77712345', name: 'Boss', role: 'admin', defaultPassword: true });
  const { cookie } = await login(env, '77712345', '77712345');
  assert.equal((await call(env, 'GET', '/api/admin/people', { cookie })).status, 200);
  assert.equal((await call(env, 'GET', '/api/admin/stream', { cookie })).status, 200);
  assert.equal((await call(env, 'GET', '/api/state', { cookie })).data.defaultPassword, true);
});

test('the ITS ID can be chosen as the password on purpose', async (t) => {
  const { env } = await setup(t);
  const { cookie } = await login(env, NEW, NEW);
  assert.equal((await change(env, cookie, { current: NEW, next: 'something else 9' })).status, 204);
  assert.equal((await change(env, cookie, { current: 'something else 9', next: NEW })).status, 204);
  const { data } = await call(env, 'GET', '/api/state', { cookie });
  assert.equal(data.defaultPassword, false, 'a stored hash, not the default');
  assert.equal((await login(env, NEW, NEW, { cookie })).status, 200);
});

test('changing the password', async (t) => {
  const { env } = await setup(t);
  const { cookie } = await login(env, NEW, NEW);
  assert.equal((await change(env, cookie, { current: 'wrong', next: 'a fresh start' })).status, 401);
  for (const next of ['short', 'x'.repeat(129), 5, undefined])
    assert.equal((await change(env, cookie, { current: NEW, next })).status, 400, String(next).slice(0, 8));
  assert.equal((await change(env, cookie, { current: NEW, next: 'a fresh start' })).status, 204);

  assert.equal((await call(env, 'GET', '/api/state', { cookie })).data.defaultPassword, false);
  assert.equal((await login(env, NEW, NEW)).status, 401, 'the old password stops working');
  const again = await login(env, NEW, 'a fresh start', { cookie });
  assert.equal(again.status, 200);
  assert.equal(again.data.defaultPassword, false);
  assert.equal((await change(env, again.cookie, { current: 'a fresh start', next: 'a fresh start' })).status, 400);
});

test('only the hash is stored, with its own salt for each person', async (t) => {
  const { env } = await setup(t);
  const { cookie } = await login(env, NEW, NEW);
  await change(env, cookie, { current: NEW, next: 'same password!' });
  const other = (await login(env, ADMIN, PASSWORD)).cookie;
  await change(env, other, { current: PASSWORD, next: 'same password!' });
  const { results } = await env.DB.prepare('SELECT user_id, pw_hash FROM credential WHERE user_id IN (?1, ?2)').bind(NEW, ADMIN).all();
  assert.equal(results.length, 2);
  assert.notEqual(results[0].pw_hash, results[1].pw_hash);
  assert.ok(results.every((row) => !row.pw_hash.includes('same password!')));
});

test('the owner starts on the default password too', async (t) => {
  const env = await makeEnv();
  await env.DB.prepare('DELETE FROM credential WHERE user_id = ?1').bind(OWNER).run();
  const r = await login(env, OWNER, OWNER);
  assert.equal(r.status, 200);
  assert.equal(r.data.defaultPassword, true);
});

test('wrong passwords count toward the sign-in limit, also when changing a password', async (t) => {
  const { env } = await setup(t);
  for (let i = 0; i < 5; i++) assert.equal((await login(env, NEW, 'nope')).status, 401);
  assert.equal((await login(env, NEW, NEW)).status, 429);

  const { cookie } = await login(env, NEW, NEW, { ip: '2.2.2.2' });
  for (let i = 0; i < 5; i++) assert.equal((await change(env, cookie, { current: 'nope', next: 'a fresh start' }, '2.2.2.2')).status, 401);
  assert.equal((await change(env, cookie, { current: NEW, next: 'a fresh start' }, '2.2.2.2')).status, 429);
});

test('an admin resets a password: back to the ITS ID, signed out, must change again', async (t) => {
  const { env, admin } = await setup(t);
  await addPerson(env, { id: '55512345', name: 'Ria', role: 'admin' });
  const ria = (await login(env, '55512345', PASSWORD)).cookie;

  assert.equal((await reset(env, admin, '55512345')).status, 204);
  assert.equal((await call(env, 'GET', '/api/state', { cookie: ria })).status, 401, 'signed out at once');
  assert.equal((await login(env, '55512345', PASSWORD)).status, 401);
  const back = await login(env, '55512345', '55512345');
  assert.equal(back.status, 200);
  assert.equal(back.data.defaultPassword, true);
});

test('reset has guards', async (t) => {
  const { env, admin } = await setup(t);
  assert.equal((await reset(env, admin, ADMIN)).status, 400, 'not your own');
  assert.equal((await reset(env, admin, '11223344')).status, 404);
  assert.equal((await reset(env, admin, OWNER)).status, 404, 'owner is not a listed person');
  assert.equal((await reset(env, admin, VIEWER)).status, 400, 'viewers have no password to reset');
  const viewer = (await login(env, VIEWER)).cookie;
  assert.equal((await reset(env, viewer, ADMIN)).status, 403, 'viewers cannot reset');
});

test('deleting or renumbering a person drops their password', async (t) => {
  const { env, admin } = await setup(t);
  await addPerson(env, { id: '55512345', role: 'admin' });
  await addPerson(env, { id: '66612345', role: 'admin' });
  await call(env, 'PATCH', '/api/admin/people/55512345', { cookie: admin, body: { newId: '55512399' } });
  await call(env, 'DELETE', '/api/admin/people/66612345', { cookie: admin });
  const left = await env.DB.prepare('SELECT user_id FROM credential WHERE user_id IN (?1, ?2, ?3)').bind('55512345', '55512399', '66612345').all();
  assert.deepEqual(left.results, []);
  assert.equal((await login(env, '55512399', '55512399')).data.defaultPassword, true);
});

test('viewers sign in with the ITS ID alone, and a password they might type is ignored', async (t) => {
  const { env } = await setup(t);
  const plain = await login(env, VIEWER);
  assert.equal(plain.status, 200);
  assert.deepEqual(plain.data, { role: 'audience', name: 'Vik', defaultPassword: false });
  assert.equal((await call(env, 'GET', '/api/state', { cookie: plain.cookie })).data.defaultPassword, false);
  assert.equal((await login(env, VIEWER, 'whatever', { cookie: plain.cookie })).status, 200);
});

test('admins need their password; an unknown ITS ID alone is still refused', async (t) => {
  const { env, admin } = await setup(t);
  for (const missing of [undefined, '']) {
    const r = await login(env, ADMIN, missing, { ip: `5.5.5.${missing === '' ? 1 : 2}` });
    assert.equal(r.status, 401, 'no password');
    assert.equal(r.data.needsPassword, true, 'the sign-in screen is told to ask for one');
  }
  const unknown = await login(env, '99912345');
  assert.equal(unknown.status, 401);
  assert.equal(unknown.data.needsPassword, undefined, 'an unknown ITS ID is not told to enter a password');
  assert.equal((await login(env, VIEWER)).data.needsPassword, undefined);
  assert.equal((await login(env, ADMIN, 'nope', { ip: '2.2.2.2' })).status, 401);
  assert.equal((await login(env, '99912345', undefined, { ip: '3.3.3.3' })).status, 401);
  assert.equal((await login(env, ADMIN, PASSWORD, { ip: '4.4.4.4', cookie: admin })).status, 200);
});

test('viewers have no password to change', async (t) => {
  const { env } = await setup(t);
  const { cookie } = await login(env, VIEWER);
  assert.equal((await change(env, cookie, { current: VIEWER, next: 'a fresh start' })).status, 403);
});

test('promoting a viewer starts the default password; demoting forgets the old one', async (t) => {
  const { env, admin } = await setup(t);
  const patch = (id, body) => call(env, 'PATCH', `/api/admin/people/${id}`, { cookie: admin, body });
  assert.equal((await patch(VIEWER, { role: 'admin' })).status, 200);
  const promoted = await login(env, VIEWER, VIEWER);
  assert.equal(promoted.status, 200);
  assert.equal(promoted.data.defaultPassword, true);
  await change(env, promoted.cookie, { current: VIEWER, next: 'my own phrase' });
  assert.equal((await patch(VIEWER, { role: 'audience' })).status, 200);
  assert.equal((await patch(VIEWER, { role: 'admin' })).status, 200);
  assert.equal((await login(env, VIEWER, 'my own phrase')).status, 401, 'the old password did not survive');
  assert.equal((await login(env, VIEWER, VIEWER, { cookie: promoted.cookie })).status, 200);
});

test('asking an admin for the password counts as a try, but a sign-in that follows does not pile up', async (t) => {
  const { env } = await setup(t);
  const probes = [];
  for (let i = 0; i < 6; i++) probes.push((await login(env, ADMIN, undefined, { ip: '6.6.6.6' })).status);
  assert.deepEqual(probes, [401, 401, 401, 401, 401, 429], 'guessing which IDs are admins is limited');

  let { cookie } = await login(env, NEW, NEW, { ip: '7.7.7.7' });
  for (let i = 0; i < 8; i++) {
    assert.equal((await login(env, NEW, undefined, { ip: '7.7.7.7' })).data.needsPassword, true);
    const again = await login(env, NEW, NEW, { ip: '7.7.7.7', cookie });
    assert.equal(again.status, 200, `sign-in ${i + 1}`);
    cookie = again.cookie;
  }
});
