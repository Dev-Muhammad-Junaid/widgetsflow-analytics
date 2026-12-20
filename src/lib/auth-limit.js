/**
 * Brute-force limits for sign-in and agent-token checks.
 *
 * Failed attempts are counted in D1 (login_attempts) per hashed key, in a
 * 15-minute window that starts at the first failure. Reaching the limit locks
 * the key for 15 minutes from that failure; while locked, every attempt gets
 * 429, even with the right password, so guessing gains nothing.
 *
 * - Dashboard sign-in: 5 failures per email and 20 per IP. A successful
 *   sign-in clears that email's counter (not the IP's).
 * - Agent bearer tokens: 60 invalid tokens per IP.
 *
 * Keys are SHA-256 of "email:<address>", "ip:<address>" or "agent-ip:<address>",
 * so the table never holds a raw email or IP address.
 *
 * If the limiter itself fails (for example the migration hasn't been applied
 * yet), it logs and lets the request through to the normal password or token
 * check, rather than locking everyone out.
 */
import crypto from 'node:crypto';
import { getDb } from './db';

export const WINDOW_MS = 15 * 60 * 1000;

export const LIMITS = {
  email: { prefix: 'email', max: 5 },
  ip: { prefix: 'ip', max: 20 },
  agentIp: { prefix: 'agent-ip', max: 60 },
};

export function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

export function attemptKey(prefix, value) {
  return crypto.createHash('sha256').update(`${prefix}:${value}`).digest('hex');
}

/** The keys to check for one request. A missing value (no IP locally) is skipped. */
export function limitKeys(entries) {
  return entries
    .filter(({ value }) => value != null && value !== '')
    .map(({ limit, value }) => ({ key: attemptKey(limit.prefix, value), max: limit.max }));
}

/**
 * Returns { limited: false } or { limited: true, retryAfter } with retryAfter
 * in whole seconds, the longest lock among the keys.
 */
export async function checkLimit(keys, now = Date.now()) {
  if (!keys.length) return { limited: false };
  let until = 0;
  try {
    const db = await getDb();
    for (const { key } of keys) {
      const row = await db.prepare('SELECT locked_until FROM login_attempts WHERE key = ?').get(key);
      const locked = Number(row?.locked_until) || 0;
      if (locked > now && locked > until) until = locked;
    }
  } catch (err) {
    console.error('Sign-in limit check failed:', err);
    return { limited: false };
  }
  if (!until) return { limited: false };
  return { limited: true, retryAfter: Math.max(1, Math.ceil((until - now) / 1000)) };
}

/**
 * Counts one failure against each key, in a single upsert per key, so
 * concurrent requests can't lose a count. A key whose window has passed starts
 * again at 1. Reaching the key's max sets locked_until to now + window.
 */
export async function recordFailure(keys, now = Date.now()) {
  if (!keys.length) return;
  try {
    await upsertFailures(keys, now);
    await pruneAttempts(now);
  } catch (err) {
    console.error('Sign-in limit record failed:', err);
  }
}

async function upsertFailures(keys, now) {
  const db = await getDb();
  const expired = now - WINDOW_MS;
  const lockUntil = now + WINDOW_MS;
  for (const { key, max } of keys) {
    await db
      .prepare(
        `INSERT INTO login_attempts (key, count, window_start, locked_until, updated_at)
         VALUES (?, 1, ?, CASE WHEN 1 >= ? THEN ? ELSE NULL END, ?)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN login_attempts.window_start <= ? THEN 1 ELSE login_attempts.count + 1 END,
           window_start = CASE WHEN login_attempts.window_start <= ? THEN excluded.window_start ELSE login_attempts.window_start END,
           locked_until = CASE
             WHEN (CASE WHEN login_attempts.window_start <= ? THEN 1 ELSE login_attempts.count + 1 END) >= ? THEN ?
             ELSE login_attempts.locked_until
           END,
           updated_at = excluded.updated_at`
      )
      .run(key, now, max, lockUntil, now, expired, expired, expired, max, lockUntil);
  }
}

/** Forgets a key's failures, after a successful sign-in. */
export async function clearFailures(keys) {
  if (!keys.length) return;
  try {
    const db = await getDb();
    for (const { key } of keys) {
      await db.prepare('DELETE FROM login_attempts WHERE key = ?').run(key);
    }
  } catch (err) {
    console.error('Sign-in limit clear failed:', err);
  }
}

/** Deletes rows whose window and lock have both passed. */
export async function pruneAttempts(now = Date.now()) {
  const db = await getDb();
  await db
    .prepare('DELETE FROM login_attempts WHERE window_start <= ? AND (locked_until IS NULL OR locked_until <= ?)')
    .run(now - WINDOW_MS, now);
}

export function tooManyMessage(retryAfter) {
  const minutes = Math.max(1, Math.ceil(retryAfter / 60));
  return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

/** Sends the 429 answer with Retry-After. */
export function sendTooMany(res, retryAfter) {
  res.setHeader('Retry-After', String(retryAfter));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(429).json({ error: tooManyMessage(retryAfter), retryAfter });
}
