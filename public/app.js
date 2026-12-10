import { playerAction } from './lib.js';
import { mountPlayer } from './player.js';

const CHECK_IN_MS = 30_000;
const $ = (selector) => document.querySelector(selector);

let timer = null;
let admin = null;
let shown = null; // { videoId, title } currently in the viewer's player
let wasOffline = false;
let player = null;
let changing = false; // the change-password screen is open: keep it up when a check-in comes back

export async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(data?.error ?? 'Something went wrong.'), { status: response.status, data });
  return data;
}

function show(id) {
  for (const section of ['blocked', 'login', 'password', 'viewer', 'admin']) $(`#${section}`).hidden = section !== id;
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
  if (state.defaultPassword && !changing && !sessionStorage.getItem('skipPassword')) return openPassword(true);
  if (state.role === 'admin') {
    if (!changing) show('admin');
    admin ??= import('./admin.js').then((module) => module.start());
    (await admin).update(state);
  } else {
    if (!changing) show('viewer');
    $('#viewer-id').textContent = `ITS ID ${state.id}`;
    updatePlayer(state.live);
  }
}

function openPassword(offered) {
  if (!changing) {
    changing = true;
    $('#password-form').reset();
    $('#password-error').textContent = '';
    $('#password-form').elements.current.focus();
  }
  $('#password-heading').textContent = offered ? 'Choose your own password?' : 'Change password';
  $('#password-note').textContent = offered ? 'Your password is your ITS ID right now. You can keep it, or choose your own.' : '';
  $('#password-cancel').textContent = offered ? 'Skip for now' : 'Cancel';
  show('password');
}

async function savePassword(event) {
  event.preventDefault();
  const { current, next, again } = event.target.elements;
  const error = $('#password-error');
  error.textContent = '';
  if (next.value !== again.value) return void (error.textContent = 'The two new passwords do not match.');
  try {
    await api('POST', '/api/password', { current: current.value, next: next.value });
  } catch (failure) {
    return void (error.textContent = failure.message);
  }
  changing = false;
  await checkIn();
}

function start() {
  player = mountPlayer($('#viewer-player'));
  $('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('#login-error').textContent = '';
    try {
      const credentials = { id: $('#login-id').value, password: $('#login-password').value };
      try {
        await api('POST', '/api/login', credentials);
      } catch (error) {
        if (error.data?.needsPassword) { // an admin: the password box is only shown now
          $('#admin-password').hidden = false;
          $('#login-password').focus();
          return void ($('#login-error').textContent = 'Enter your password.');
        }
        // 409 only comes after the sign-in details were accepted: ask, then send the same sign-in again with the answer.
        if (error.status !== 409 || !confirm('This ITS ID is signed in on another device. Sign it out there and continue here?')) throw error;
        await api('POST', '/api/login', { ...credentials, takeOver: true });
      }
      await checkIn();
    } catch (error) {
      $('#login-error').textContent = error.message;
    }
  });
  for (const button of document.querySelectorAll('.logout')) {
    button.addEventListener('click', async () => {
      await api('POST', '/api/logout').catch(() => {});
      sessionStorage.removeItem('skipPassword');
      location.reload();
    });
  }
  $('#login-id').addEventListener('input', () => { // a different ITS ID: hide the password box again
    $('#admin-password').hidden = true;
    $('#login-password').value = '';
  });
  $('#password-form').addEventListener('submit', savePassword);
  $('#password-cancel').addEventListener('click', () => {
    changing = false;
    sessionStorage.setItem('skipPassword', '1'); // asked once per browser session, not on every refresh
    checkIn();
  });
  for (const button of document.querySelectorAll('.open-password')) button.addEventListener('click', () => openPassword(false));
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
