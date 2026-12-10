import { api } from './app.js';
import { mountPlayer } from './player.js';
import { filterPeople, sortPeople } from './lib.js';

const $ = (selector) => document.querySelector(selector);

let people = [];
let sort = { key: 'name', dir: 1 };
let editing = null; // ID being edited, or null when adding
let live = null;
let previewId = null;
let preview = null;

function element(tag, text, onClick) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (onClick) {
    node.type = 'button';
    node.addEventListener('click', onClick);
  }
  return node;
}

function renderPreview() {
  const wanted = $('#preview').open ? live : null;
  if ((wanted?.videoId ?? null) === previewId) return;
  previewId = wanted?.videoId ?? null;
  preview ??= mountPlayer($('#preview-player'));
  preview.load(wanted);
}

function renderStream(stream) {
  live = stream.live;
  const inputs = {
    channel: stream.channel ?? '',
    overrideUrl: stream.overrideVideoId ? `https://youtu.be/${stream.overrideVideoId}` : '',
  };
  for (const [name, value] of Object.entries(inputs)) {
    const input = $(`input[name=${name}]`);
    if (!input.dataset.dirty) input.value = value; // do not overwrite what the admin is typing
  }
  $('#broadcasting').checked = stream.broadcasting;
  $('#stream-status').textContent = live ? `Now: LIVE "${live.title}"` : 'Now: no live stream';
  $('#stream-error').textContent = stream.lastError ? `YouTube: ${stream.lastError}` : '';
  renderPreview();
}

function renderPeople() {
  const watching = people.filter((p) => p.status === 'watching');
  $('#watching-count').textContent = `Watching now (${watching.length})`;
  $('#watching').replaceChildren(...watching.map((p) => element('li', `${p.name}, ${p.id}, ${p.mobile}`)));

  for (const th of document.querySelectorAll('th[data-key]')) {
    if (th.dataset.key === sort.key) th.ariaSort = sort.dir === 1 ? 'ascending' : 'descending';
    else th.removeAttribute('aria-sort');
  }
  const rows = sortPeople(filterPeople(people, $('#search').value), sort.key, sort.dir).map((person) => {
    const row = document.createElement('tr');
    row.append(...[person.name, person.id, person.mobile, person.role, person.status].map((v) => element('td', v)));
    const actions = element('td', '');
    actions.append(
      element('button', 'Edit', () => openForm(person)),
      element('button', 'Delete', () => {
        if (confirm(`Delete ${person.name} (${person.id})?`)) act('DELETE', `/api/admin/people/${person.id}`);
      }),
    );
    const resetPassword = element('button', 'Reset password', () => {
      if (confirm(`Reset the password of ${person.name} to their ITS ID? They will be signed out and can sign in with their ITS ID again.`)) {
        act('POST', `/api/admin/people/${person.id}/reset-password`);
      }
    });
    const signOut = element('button', 'Sign out', () => act('DELETE', `/api/admin/session/${person.id}`));
    signOut.disabled = !person.signedIn;
    actions.append(...(person.role === 'admin' ? [resetPassword] : []), signOut); // only admins have a password
    row.append(actions);
    return row;
  });
  $('#people').replaceChildren(...rows);
}

async function refresh() {
  try {
    const [stream, list] = await Promise.all([api('GET', '/api/admin/stream'), api('GET', '/api/admin/people')]);
    people = list;
    renderStream(stream);
    renderPeople();
  } catch (error) {
    $('#stream-error').textContent = error.message;
  }
}

async function act(method, path) {
  try {
    await api(method, path);
  } catch (error) {
    alert(error.message);
  }
  await refresh();
}

async function saveStream(change) {
  try {
    renderStream(await api('PUT', '/api/admin/stream', change));
    renderPeople();
    return true;
  } catch (error) {
    $('#stream-error').textContent = error.message;
    return false;
  }
}

function openForm(person) {
  editing = person?.id ?? null;
  const form = $('#person-form');
  form.reset();
  $('#person-heading').textContent = person ? 'Edit person' : 'Add person';
  $('#person-error').textContent = '';
  $('#enabled-field').hidden = !person;
  if (person) {
    for (const key of ['name', 'id', 'mobile', 'role']) form.elements[key].value = person[key];
    form.elements.enabled.checked = person.enabled;
  }
  $('#person').showModal();
}

async function savePerson(event) {
  event.preventDefault();
  const form = event.target.elements;
  const person = { name: form.name.value, mobile: form.mobile.value, role: form.role.value };
  try {
    if (editing) {
      await api('PATCH', `/api/admin/people/${editing}`, { ...person, enabled: form.enabled.checked, newId: form.id.value });
    } else {
      await api('POST', '/api/admin/people', { ...person, id: form.id.value });
    }
    $('#person').close();
    await refresh();
  } catch (error) {
    $('#person-error').textContent = error.message;
  }
}

export function start() {
  for (const id of ['channel-form', 'override-form']) {
    const input = $(`#${id} input`);
    input.addEventListener('input', () => { input.dataset.dirty = '1'; });
    $(`#${id}`).addEventListener('submit', async (event) => {
      event.preventDefault();
      delete input.dataset.dirty;
      if (!await saveStream({ [input.name]: input.value.trim() })) input.dataset.dirty = '1';
    });
  }
  $('#broadcasting').addEventListener('change', (event) => saveStream({ broadcasting: event.target.checked }));
  $('#preview').addEventListener('toggle', renderPreview);
  $('#search').addEventListener('input', renderPeople);
  for (const th of document.querySelectorAll('th[data-key]')) {
    th.querySelector('button').addEventListener('click', () => {
      sort = { key: th.dataset.key, dir: sort.key === th.dataset.key ? -sort.dir : 1 };
      renderPeople();
    });
  }
  $('#add').addEventListener('click', () => openForm(null));
  $('#cancel').addEventListener('click', () => $('#person').close());
  $('#person-form').addEventListener('submit', savePerson);
  return { update: refresh };
}
