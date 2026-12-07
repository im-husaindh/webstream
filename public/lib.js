export function isValidId(id) {
  if (typeof id !== 'string' || !/^\d{8}$/.test(id)) return false;
  const steps = new Set(Array.from(id.slice(1), (digit, i) => digit - id[i]));
  // One step size of 0, +1 or -1 means a repeated digit or a straight run.
  return !(steps.size === 1 && Math.abs([...steps][0]) <= 1);
}

export function cleanMobile(mobile) {
  if (typeof mobile !== 'string') return null;
  const clean = mobile.replace(/[\s-]/g, '');
  return /^\+?\d{7,15}$/.test(clean) ? clean : null;
}

export function playerAction(shownId, liveId, reconnected) {
  if (!liveId) return shownId ? 'remove' : 'keep';
  return liveId !== shownId || reconnected ? 'load' : 'keep';
}

export function filterPeople(people, query) {
  const q = query.trim().toLowerCase();
  return people.filter((p) => [p.name, p.id, p.mobile].some((value) => value.toLowerCase().includes(q)));
}

export function sortPeople(people, key, dir) {
  return [...people].sort((a, b) => dir * String(a[key]).localeCompare(String(b[key])));
}

// Messages from the embedded player (JSON strings). Returns only the fields our controls use.
export function readPlayerMessage(data) {
  let message;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (message?.event === 'onStateChange') return { state: message.info };
  if (message?.event === 'onError') return { failed: true };
  const info = message?.info;
  if (!info || typeof info !== 'object') return null;
  const change = {};
  if (typeof info.playerState === 'number') change.state = info.playerState;
  if (typeof info.muted === 'boolean') change.muted = info.muted;
  if (typeof info.volume === 'number') change.volume = info.volume;
  return Object.keys(change).length ? change : null;
}

// state: -1 not started, 0 ended, 1 playing, 2 paused, 3 buffering.
export function playerView(state, revealed, failed = false) {
  if (failed) return 'error';
  if (state === 0) return 'ended';
  if (state === 2) return 'paused';
  if (!revealed) return 'loading';
  return state === 3 ? 'buffering' : 'playing';
}
