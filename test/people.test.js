import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, addPerson, OWNER, PASSWORD } from './helpers.js';
import { isValidId, cleanMobile } from '../public/lib.js';

const ADMIN = '58203914';
const SAM = '40917263';
const login = (env, id) => call(env, 'POST', '/api/login', { body: { id, password: PASSWORD } });
const people = (env, cookie) => call(env, 'GET', '/api/admin/people', { cookie });
const state = (env, cookie) => call(env, 'GET', '/api/state', { cookie });

async function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 });
  const env = await makeEnv();
  await addPerson(env, { id: ADMIN, name: 'Priya', role: 'admin' });
  await addPerson(env, { id: SAM, name: 'Sam', mobile: '+919876543210' });
  const admin = (await login(env, ADMIN)).cookie;
  const sam = (await login(env, SAM)).cookie;
  const add = (body) => call(env, 'POST', '/api/admin/people',
    { cookie: admin, body: { name: 'New', mobile: '+911234567', role: 'audience', ...body } });
  const patch = (id, body) => call(env, 'PATCH', `/api/admin/people/${id}`, { cookie: admin, body });
  const del = (path) => call(env, 'DELETE', `/api/admin/${path}`, { cookie: admin });
  const find = async (id) => (await people(env, admin)).data.find((p) => p.id === id);
  return { env, admin, sam, add, patch, del, find };
}

test('isValidId', () => {
  for (const id of ['00417263', '40917263']) assert.equal(isValidId(id), true, id);
  for (const id of ['11111111', '12345678', '87654321', '01234567', '4091726', '4091726a', 40917263])
    assert.equal(isValidId(id), false, String(id));
});

test('cleanMobile', () => {
  assert.equal(cleanMobile('+91 98765-43210'), '+919876543210');
  for (const m of ['12345', 'abc', '+1234567890123456', 9876543210]) assert.equal(cleanMobile(m), null);
});

test('add a leading-zero ID and sign in with it', async (t) => {
  const { env, add, find } = await setup(t);
  assert.equal((await add({ id: '00417263', mobile: '+91 98765-43210' })).status, 201);
  assert.equal((await find('00417263')).mobile, '+919876543210');
  assert.equal((await call(env, 'POST', '/api/login', { body: { id: '00417263', password: '00417263' } })).status, 200);
});

test('invalid additions are refused', async (t) => {
  const { add, patch } = await setup(t);
  assert.equal((await add({ id: SAM })).status, 409);
  assert.equal((await add({ id: OWNER })).status, 409);
  assert.equal((await patch(SAM, { newId: ADMIN })).status, 409);
  for (const bad of [{ id: '12345678' }, { id: 40917264 }, { id: '40917264', mobile: '12' },
    { id: '40917264', name: '  ' }, { id: '40917264', name: 'x'.repeat(81) }, { id: '40917264', role: 'root' }])
    assert.equal((await add(bad)).status, 400, JSON.stringify(bad));
});

test('names are stored as typed', async (t) => {
  const { add, find } = await setup(t);
  const name = '<img src=x onerror=alert(1)> प्रिया';
  await add({ id: '40917264', name });
  assert.equal((await find('40917264')).name, name);
});

test('only admins reach admin routes; audience never sees mobiles', async (t) => {
  const { env, sam } = await setup(t);
  for (const [method, path] of [['GET', 'people'], ['POST', 'people'], ['PATCH', `people/${SAM}`],
    ['DELETE', `people/${SAM}`], ['DELETE', `session/${SAM}`]]) {
    const body = method === 'GET' ? undefined : {};
    assert.equal((await call(env, method, `/api/admin/${path}`, { cookie: sam, body })).status, 403, path);
    assert.equal((await call(env, method, `/api/admin/${path}`, { body })).status, 401, path);
  }
  assert.doesNotMatch(JSON.stringify((await state(env, sam)).data), /9876543210/);
});

for (const [label, act] of [
  ['ID change', (s) => s.patch(SAM, { newId: '40917265' })],
  ['disable', (s) => s.patch(SAM, { enabled: false })],
  ['delete', (s) => s.del(`people/${SAM}`)],
  ['force-disconnect', (s) => s.del(`session/${SAM}`)],
]) {
  test(`${label} ends the session`, async (t) => {
    const s = await setup(t);
    assert.ok((await act(s)).status < 300);
    assert.equal((await state(s.env, s.sam)).status, 401);
  });
}

test('name edit keeps the session; role change applies at once', async (t) => {
  const { env, sam, patch } = await setup(t);
  assert.equal((await patch(SAM, { name: 'Samir' })).status, 200);
  assert.equal((await state(env, sam)).status, 200);
  await patch(SAM, { role: 'admin' });
  assert.equal((await people(env, sam)).status, 200);
});

test('an admin cannot remove their own access', async (t) => {
  const { patch, del } = await setup(t);
  for (const body of [{ newId: '40917266' }, { role: 'audience' }, { enabled: false }])
    assert.equal((await patch(ADMIN, body)).status, 400, JSON.stringify(body));
  assert.equal((await del(`people/${ADMIN}`)).status, 400);
  assert.equal((await patch(ADMIN, { name: 'P', role: 'admin', enabled: true, newId: ADMIN })).status, 200);
});

test('the owner cannot be edited or disconnected', async (t) => {
  const { env, patch, del } = await setup(t);
  await login(env, OWNER);
  assert.equal((await patch(OWNER, { name: 'X' })).status, 404);
  assert.equal((await del(`people/${OWNER}`)).status, 404);
  assert.equal((await del(`session/${OWNER}`)).status, 404);
});

test('status follows check-ins', async (t) => {
  const { env, admin, patch, find } = await setup(t);
  assert.equal((await find(SAM)).status, 'online');
  t.mock.timers.setTime(Date.now() + 91_000);
  await state(env, admin);
  assert.equal((await find(SAM)).status, 'offline');
  await patch(SAM, { enabled: false });
  assert.equal((await find(SAM)).status, 'disabled');
});

test('signedIn stays true for a silent session until an admin signs the person out', async (t) => {
  const { env, admin, sam, del, find } = await setup(t);
  t.mock.timers.setTime(Date.now() + 91_000);
  await state(env, admin);
  assert.equal((await find(SAM)).status, 'offline');
  assert.equal((await find(SAM)).signedIn, true);
  assert.equal((await del(`session/${SAM}`)).status, 204);
  assert.equal((await find(SAM)).signedIn, false);
  assert.equal((await state(env, sam)).status, 401);
});
