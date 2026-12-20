import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, mockReqRes } from './helpers/db';

let client;

vi.mock('@/lib/db', () => ({ getDb: async () => client }));
// A fast stand-in for bcrypt: hash "plain:<pw>" matches password <pw>. The
// spy lets the tests check a compare still runs when the user doesn't exist.
const verifyPassword = vi.fn(async (password, hash) => hash === `plain:${password}`);
vi.mock('@/lib/auth', () => ({
  verifyPassword: (...args) => verifyPassword(...args),
  generateToken: () => 'jwt',
  setAuthCookie: (res) => res.setHeader('Set-Cookie', 'ts_auth=jwt'),
  getAuthUser: () => null,
}));

const limit = await import('@/lib/auth-limit');
const { default: loginHandler } = await import('@/pages/api/auth/login');
const { withAgentToken } = await import('@/lib/withAgentToken');
const tokens = await import('@/lib/agent-tokens');

const EMAIL = 'owner@example.test';
const PASSWORD = 'correct horse';
let ipCounter = 0;

async function login({ email = EMAIL, password = PASSWORD, ip = '203.0.113.7' } = {}) {
  const headers = ip ? { 'cf-connecting-ip': ip } : {};
  const { req, res } = mockReqRes({ method: 'POST', body: { email, password }, headers });
  await loginHandler(req, res);
  return res;
}

async function failTimes(n, opts = {}) {
  for (let i = 0; i < n; i++) {
    const res = await login({ password: `wrong-${i}`, ...opts });
    expect(res.statusCode).toBe(401);
  }
}

function rows() {
  return client.raw.prepare('SELECT * FROM login_attempts').all();
}

beforeEach(async () => {
  client = createTestDb();
  verifyPassword.mockClear();
  await client
    .prepare("INSERT INTO users (email, password_hash, name) VALUES (?, ?, 'Owner')")
    .run(EMAIL, `plain:${PASSWORD}`);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('dashboard sign-in limits', () => {
  it('signs in normally with the right password', async () => {
    const res = await login();
    expect(res.statusCode).toBe(200);
    expect(res.body.user.email).toBe(EMAIL);
  });

  it('locks an email after 5 failures, even for the right password', async () => {
    await failTimes(5);
    const res = await login();
    expect(res.statusCode).toBe(429);
    expect(res.body.error).toBe('Too many attempts. Try again in 15 minutes.');
    // A locked attempt never reaches the password check.
    expect(verifyPassword).toHaveBeenCalledTimes(5);
  });

  it('counts the email however it is typed', async () => {
    await failTimes(3);
    await failTimes(2, { email: `  ${EMAIL.toUpperCase()} ` });
    expect((await login()).statusCode).toBe(429);
  });

  it('locks the email across IPs', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await login({ password: 'nope', ip: `198.51.100.${i}` })).statusCode).toBe(401);
    }
    expect((await login({ ip: '198.51.100.99' })).statusCode).toBe(429);
  });

  it('sends Retry-After in seconds and no-store on 429', async () => {
    await failTimes(5);
    vi.setSystemTime(new Date('2026-12-20T10:05:30Z'));
    const res = await login();
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe(String(9 * 60 + 30));
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.retryAfter).toBe(570);
    expect(res.body.error).toBe('Too many attempts. Try again in 10 minutes.');
  });

  it('clears the email counter after a successful sign-in', async () => {
    await failTimes(4);
    expect((await login()).statusCode).toBe(200);
    // Four more failures are allowed again before the lock.
    await failTimes(4);
    expect((await login()).statusCode).toBe(200);
  });

  it('a success does not clear the IP counter', async () => {
    const ip = '192.0.2.50';
    for (let i = 0; i < 19; i++) {
      expect((await login({ email: `nobody${i}@example.test`, ip })).statusCode).toBe(401);
    }
    expect((await login({ ip })).statusCode).toBe(200);
    expect((await login({ email: 'one-more@example.test', ip })).statusCode).toBe(401);
    expect((await login({ ip })).statusCode).toBe(429);
  });

  it('locks an IP after 20 failures across many emails', async () => {
    const ip = '192.0.2.10';
    for (let i = 0; i < 20; i++) {
      const res = await login({ email: `guess${i}@example.test`, password: 'x', ip });
      expect(res.statusCode).toBe(401);
    }
    const blocked = await login({ ip });
    expect(blocked.statusCode).toBe(429);
    // Another IP is not affected.
    expect((await login({ ip: '192.0.2.11' })).statusCode).toBe(200);
  });

  it('unlocks after the 15-minute window, and the count starts again', async () => {
    await failTimes(5);
    vi.setSystemTime(new Date('2026-12-20T10:14:59Z'));
    expect((await login()).statusCode).toBe(429);
    vi.setSystemTime(new Date('2026-12-20T10:15:01Z'));
    await failTimes(4);
    expect((await login()).statusCode).toBe(200);
  });

  it('failures spread beyond the window do not add up', async () => {
    await failTimes(4);
    vi.setSystemTime(new Date('2026-12-20T10:16:00Z'));
    await failTimes(4);
    expect((await login()).statusCode).toBe(200);
  });

  it('gives the same answer for a wrong email and a wrong password, and still runs the compare', async () => {
    const wrongPassword = await login({ password: 'wrong' });
    const wrongEmail = await login({ email: 'stranger@example.test', password: 'wrong' });
    expect(wrongEmail.statusCode).toBe(wrongPassword.statusCode);
    expect(wrongEmail.body).toEqual(wrongPassword.body);
    expect(wrongEmail.headers).toEqual(wrongPassword.headers);
    expect(verifyPassword).toHaveBeenCalledTimes(2);
    // The missing user is compared against a real cost-12 bcrypt hash.
    expect(verifyPassword.mock.calls[1][1]).toMatch(/^\$2[aby]\$12\$/);
  });

  it('the stand-in hash is a real bcrypt hash that never matches', async () => {
    const bcrypt = (await import('bcryptjs')).default;
    await login({ email: 'stranger@example.test', password: 'anything' });
    const dummy = verifyPassword.mock.calls.at(-1)[1];
    expect(bcrypt.getRounds(dummy)).toBe(12);
    expect(await bcrypt.compare('anything', dummy)).toBe(false);
  });

  it('locks an email with no account exactly like a real one', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await login({ email: 'ghost@example.test', ip: `10.0.0.${i}` })).statusCode).toBe(401);
    }
    const ghost = await login({ email: 'ghost@example.test', ip: '10.0.0.9' });
    await failTimes(5, { ip: null });
    const real = await login({ ip: null });
    expect(ghost.statusCode).toBe(429);
    expect(real.statusCode).toBe(429);
    expect(ghost.body).toEqual(real.body);
  });

  it('stores only hashed keys, never raw emails or IPs', async () => {
    await failTimes(1);
    const stored = JSON.stringify(rows());
    expect(stored).not.toContain(EMAIL);
    expect(stored).not.toContain('203.0.113.7');
    expect(rows().map((r) => r.key)).toEqual(
      expect.arrayContaining([limit.attemptKey('email', EMAIL), limit.attemptKey('ip', '203.0.113.7')])
    );
    for (const r of rows()) expect(r.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('prunes rows whose window and lock have passed', async () => {
    await failTimes(2, { email: 'old@example.test', ip: '10.1.1.1' });
    expect(rows()).toHaveLength(2);
    vi.setSystemTime(new Date('2026-12-20T11:00:00Z'));
    await failTimes(1, { ip: '10.2.2.2' });
    const keys = rows().map((r) => r.key);
    expect(keys).not.toContain(limit.attemptKey('email', 'old@example.test'));
    expect(keys).not.toContain(limit.attemptKey('ip', '10.1.1.1'));
    expect(keys).toHaveLength(2);
  });

  it('lets sign-in through if the limiter table is missing', async () => {
    client.raw.exec('DROP TABLE login_attempts');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await login({ password: 'wrong' })).statusCode).toBe(401);
    expect((await login()).statusCode).toBe(200);
    spy.mockRestore();
  });
});

describe('agent token limits', () => {
  const handler = withAgentToken(async (req, res) => res.status(200).json({ ok: true }));

  async function agentCall(token, ip) {
    const { req, res } = mockReqRes({
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, 'cf-connecting-ip': ip },
    });
    await handler(req, res);
    return res;
  }

  it('blocks an IP after 60 invalid tokens, and only that IP', async () => {
    const user = await client
      .prepare("INSERT INTO users (email, password_hash) VALUES ('agent@example.test', 'x')")
      .run();
    const site = await client
      .prepare("INSERT INTO sites (user_id, domain, name) VALUES (?, 'example.test', 'Example')")
      .run(user.lastInsertRowid);
    const { token } = await tokens.createAgentToken({ siteId: Number(site.lastInsertRowid), userId: Number(user.lastInsertRowid) });

    const ip = `198.18.0.${++ipCounter}`;
    for (let i = 0; i < 60; i++) {
      expect((await agentCall(`tsa_bad${i}`, ip)).statusCode).toBe(401);
    }
    const blocked = await agentCall(token, ip);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBe('900');
    expect((await agentCall(token, '198.18.1.1')).statusCode).toBe(200);

    vi.setSystemTime(new Date('2026-12-20T10:15:01Z'));
    expect((await agentCall(token, ip)).statusCode).toBe(200);
  });

  it('does not count valid tokens', async () => {
    const user = await client
      .prepare("INSERT INTO users (email, password_hash) VALUES ('agent2@example.test', 'x')")
      .run();
    const site = await client
      .prepare("INSERT INTO sites (user_id, domain, name) VALUES (?, 'example2.test', 'Example')")
      .run(user.lastInsertRowid);
    const { token } = await tokens.createAgentToken({ siteId: Number(site.lastInsertRowid), userId: Number(user.lastInsertRowid) });
    for (let i = 0; i < 80; i++) expect((await agentCall(token, '198.18.2.2')).statusCode).toBe(200);
    expect(rows()).toHaveLength(0);
  });
});
