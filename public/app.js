import { playerAction } from './lib.js';
import { mountPlayer } from './player.js';

const CHECK_IN_MS = 30_000;
const $ = (selector) => document.querySelector(selector);

let timer = null;
let admin = null;
let shown = null; // { videoId, title } currently in the viewer's player
let wasOffline = false;
let player = null;

export async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(data?.error ?? 'Something went wrong.'), { status: response.status });
  return data;
}

function show(id) {
  for (const section of ['blocked', 'login', 'viewer', 'admin']) $(`#${section}`).hidden = section !== id;
}

function updatePlayer(live) {
  const action = playerAction(shown?.videoId ?? null, live?.videoId ?? null, wasOffline);
  wasOffline = false;
  if (action === 'keep') return;
  shown = action === 'load' ? live : null;
  player.load(shown);
  $('#live-title').textContent = shown?.title ?? 'webStream';
}

async function checkIn() {
  let state;
  try {
    state = await api('GET', '/api/state');
  } catch (error) {
    if (error.status === 401) {
      // Reloading drops the player, timers and any admin data in one go.
      if (timer) location.reload();
      else show('login');
    } else if (!timer) {
      show('login');
    }
    return; // network trouble: keep what is on screen and try again
  }
  timer ??= setInterval(checkIn, CHECK_IN_MS);
  if (state.role === 'admin') {
    show('admin');
    admin ??= import('./admin.js').then((module) => module.start());
    (await admin).update(state);
  } else {
    show('viewer');
    $('#viewer-id').textContent = `ITS ID ${state.id}`;
    updatePlayer(state.live);
  }
}

function start() {
  player = mountPlayer($('#viewer-player'));
  $('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('#login-error').textContent = '';
    try {
      await api('POST', '/api/login', { id: $('#login-id').value });
      await checkIn();
    } catch (error) {
      $('#login-error').textContent = error.message;
    }
  });
  for (const button of document.querySelectorAll('.logout')) {
    button.addEventListener('click', async () => {
      await api('POST', '/api/logout').catch(() => {});
      location.reload();
    });
  }
  addEventListener('offline', () => { wasOffline = true; });
  addEventListener('online', () => { if (timer) checkIn(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !timer) return;
    checkIn();
  });
  checkIn();
}

// One tab per browser. Web Locks needs HTTPS or localhost; without it, skip the check.
if (navigator.locks) {
  navigator.locks.request('webstream', { ifAvailable: true }, (lock) => {
    if (!lock) return show('blocked');
    start();
    return new Promise(() => {}); // hold the lock for the life of the page
  });
} else {
  start();
}
