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
