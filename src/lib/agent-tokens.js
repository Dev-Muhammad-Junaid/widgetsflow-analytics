import crypto from 'crypto';
import { getDb } from './db';

/**
 * Bearer tokens for AI agents. Each token belongs to one site and opens the
 * endpoints under /api/agent. Every token can read; a token created with the
 * write scope can also save reports and change the status of findings (and
 * nothing else). The plain token is returned once at creation; the database
 * keeps a SHA-256 hash and a short display prefix.
 */

export const TOKEN_PREFIX = 'tsa_';

/** 'read' for every token; 'read,write' when created with write access. */
export function scopesString({ write = false } = {}) {
  return write ? 'read,write' : 'read';
}

export function parseScopes(value) {
  return String(value || 'read').split(',').map((s) => s.trim()).filter(Boolean);
}

export function generateAgentToken() {
  return TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
}

export function hashAgentToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** Pull the token out of an `Authorization: Bearer <token>` header. */
export function bearerFromHeaders(headers = {}) {
  const raw = headers.authorization || headers.Authorization || '';
  const match = /^Bearer\s+(\S+)\s*$/i.exec(String(raw));
  return match ? match[1] : null;
}

export async function createAgentToken({ siteId, userId, name, write = false }) {
  const db = await getDb();
  const token = generateAgentToken();
  const label = String(name || 'Agent').trim().slice(0, 80) || 'Agent';
  const prefix = token.slice(0, TOKEN_PREFIX.length + 6);
  const result = await db
    .prepare(
      `INSERT INTO agent_tokens (site_id, name, token_hash, token_prefix, created_by, scopes)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(siteId, label, hashAgentToken(token), prefix, userId ?? null, scopesString({ write }));
  const record = await db
    .prepare('SELECT id, name, token_prefix, scopes, created_at, last_used_at, revoked_at FROM agent_tokens WHERE id = ?')
    .get(result.lastInsertRowid);
  return { token, record };
}

export async function listAgentTokens(siteId) {
  const db = await getDb();
  return db
    .prepare(
      `SELECT id, name, token_prefix, scopes, created_at, last_used_at, revoked_at
       FROM agent_tokens WHERE site_id = ? ORDER BY revoked_at IS NOT NULL, created_at DESC`
    )
    .all(siteId);
}

export async function revokeAgentToken(siteId, tokenId) {
  const db = await getDb();
  const result = await db
    .prepare(
      `UPDATE agent_tokens SET revoked_at = datetime('now')
       WHERE id = ? AND site_id = ? AND revoked_at IS NULL`
    )
    .run(tokenId, siteId);
  return result.changes > 0;
}

/**
 * Resolve a plain token to its site. Returns null for unknown or revoked tokens.
 * last_used_at is refreshed at most once a minute to keep writes cheap.
 */
export async function verifyAgentToken(token) {
  if (!token || !String(token).startsWith(TOKEN_PREFIX)) return null;
  const db = await getDb();
  const row = await db
    .prepare(
      `SELECT t.id, t.site_id, t.name, t.scopes, t.last_used_at, t.revoked_at
       FROM agent_tokens t
       INNER JOIN sites s ON s.id = t.site_id
       WHERE t.token_hash = ?`
    )
    .get(hashAgentToken(token));
  if (!row || row.revoked_at) return null;
  await db
    .prepare(
      `UPDATE agent_tokens SET last_used_at = datetime('now')
       WHERE id = ? AND (last_used_at IS NULL OR last_used_at < datetime('now', '-1 minute'))`
    )
    .run(row.id);
  return { tokenId: row.id, siteId: row.site_id, name: row.name, scopes: parseScopes(row.scopes) };
}
