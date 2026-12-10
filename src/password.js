// Password hashing with the Web Crypto API only (no dependencies).
// PBKDF2-SHA256 with a random salt per password. 100,000 rounds is the most Cloudflare Workers allow;
// the round count is stored with each hash so it can be raised later without locking anyone out.
const ROUNDS = 100_000;
export const MIN_LENGTH = 8;
export const MAX_LENGTH = 128;

const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

// Same input in any Unicode form gives the same hash.
async function derive(password, salt, rounds) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256));
}

// Compares every character, so the time taken does not reveal where two strings first differ.
export function same(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${ROUNDS}$${hex(salt)}$${await derive(password, salt, ROUNDS)}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, rounds, salt, hash] = stored.split('$');
  if (scheme !== 'pbkdf2-sha256') return false;
  return same(await derive(password, unhex(salt), Number(rounds)), hash);
}
