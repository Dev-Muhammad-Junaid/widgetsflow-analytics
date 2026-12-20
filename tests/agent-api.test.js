import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, seedUserAndSite, mockReqRes } from './helpers/db';

let client;
let authUser = null;

vi.mock('@/lib/db', () => ({ getDb: async () => client }));
vi.mock('@/lib/auth', () => ({ getAuthUser: () => authUser }));

const tokens = await import('@/lib/agent-tokens');
const data = await import('@/lib/agent-data');
const { default: indexHandler } = await import('@/pages/api/agent/index');
const { default: summaryHandler } = await import('@/pages/api/agent/summary');
const { default: searchHandler } = await import('@/pages/api/agent/search');
const { default: tokensHandler } = await import('@/pages/api/sites/[id]/agent-tokens/index');
const { default: revokeHandler } = await import('@/pages/api/sites/[id]/agent-tokens/[tokenId]');
const { default: overviewHandler } = await import('@/pages/api/analytics/[siteId]/overview');

async function call(handler, opts) {
  const { req, res } = mockReqRes(opts);
  await handler(req, res);
  return res;
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

function insertSession(id, siteId, { visitor = id, daysAgo = 1, country = 'US', utm = null, ref = null, entry = '/', pages = 1, bounce = 1 } = {}) {
  client.raw
    .prepare(
      `INSERT INTO sessions (id, site_id, visitor_id, started_at, last_activity, entry_page, exit_page,
        referrer_domain, utm_source, country, device_type, page_count, is_bounce, duration)
       VALUES (?, ?, ?, datetime('now', ?), datetime('now', ?), ?, ?, ?, ?, ?, 'desktop', ?, ?, 30)`
    )
    .run(id, siteId, visitor, `-${daysAgo} days`, `-${daysAgo} days`, entry, entry, ref, utm, country, pages, bounce);
  for (let i = 0; i < pages; i++) {
    client.raw
      .prepare(`INSERT INTO page_views (site_id, session_id, visitor_id, pathname, timestamp) VALUES (?, ?, ?, ?, datetime('now', ?))`)
      .run(siteId, id, visitor, i === 0 ? entry : `/p${i}`, `-${daysAgo} days`);
  }
}

describe('agent tokens', () => {
  beforeEach(() => {
    client = createTestDb();
    authUser = null;
  });

  it('generates prefixed, unique tokens and hashes them deterministically', () => {
    const a = tokens.generateAgentToken();
    const b = tokens.generateAgentToken();
    expect(a).toMatch(/^tsa_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(tokens.hashAgentToken(a)).toBe(tokens.hashAgentToken(a));
    expect(tokens.hashAgentToken(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('parses only well-formed Bearer headers', () => {
    expect(tokens.bearerFromHeaders({ authorization: 'Bearer tsa_abc' })).toBe('tsa_abc');
    expect(tokens.bearerFromHeaders({ authorization: 'bearer tsa_abc ' })).toBe('tsa_abc');
    expect(tokens.bearerFromHeaders({ authorization: 'Basic xyz' })).toBeNull();
    expect(tokens.bearerFromHeaders({})).toBeNull();
  });

  it('stores only the hash, verifies, and stops working once revoked', async () => {
    const { siteId, userId } = await seedUserAndSite(client);
    const { token, record } = await tokens.createAgentToken({ siteId, userId, name: 'seo' });
    const row = client.raw.prepare('SELECT * FROM agent_tokens WHERE id = ?').get(record.id);
    expect(row.token_hash).toBe(tokens.hashAgentToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(record.token_prefix).toBe(token.slice(0, 10));

    expect(await tokens.verifyAgentToken(token)).toEqual({ tokenId: record.id, siteId, name: 'seo', scopes: ['read'] });
    expect(client.raw.prepare('SELECT last_used_at FROM agent_tokens').get().last_used_at).not.toBeNull();

    expect(await tokens.revokeAgentToken(siteId, record.id)).toBe(true);
    expect(await tokens.verifyAgentToken(token)).toBeNull();
    expect(await tokens.revokeAgentToken(siteId, record.id)).toBe(false);
  });

  it('dies with its site', async () => {
    const { siteId, userId } = await seedUserAndSite(client);
    const { token } = await tokens.createAgentToken({ siteId, userId, name: 'x' });
    client.raw.prepare('DELETE FROM sites WHERE id = ?').run(siteId);
    expect(await tokens.verifyAgentToken(token)).toBeNull();
  });
});

describe('agent API auth', () => {
  let siteId, userId, token;
  beforeEach(async () => {
    client = createTestDb();
    authUser = null;
    ({ siteId, userId } = await seedUserAndSite(client));
    ({ token } = await tokens.createAgentToken({ siteId, userId, name: 'seo' }));
  });

  it('rejects missing and wrong tokens with 401', async () => {
    expect((await call(summaryHandler, {})).statusCode).toBe(401);
    expect((await call(summaryHandler, { headers: bearer('tsa_nope') })).statusCode).toBe(401);
    expect((await call(summaryHandler, { headers: bearer('not-a-token') })).statusCode).toBe(401);
  });

  it('is read-only: POST, PUT and DELETE get 405 even with a valid token', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const res = await call(summaryHandler, { method, headers: bearer(token) });
      expect(res.statusCode).toBe(405);
    }
  });

  it('refuses another site via ?site=', async () => {
    const other = await seedUserAndSite(client, { domain: 'other.com' });
    const res = await call(summaryHandler, { headers: bearer(token), query: { site: String(other.siteId) } });
    expect(res.statusCode).toBe(403);
    const ok = await call(summaryHandler, { headers: bearer(token), query: { site: String(siteId) } });
    expect(ok.statusCode).toBe(200);
  });

  it('does not open dashboard routes: a bearer token alone is not a login', async () => {
    const res = await call(overviewHandler, { headers: bearer(token), query: { siteId: String(siteId) } });
    expect(res.statusCode).toBe(401);
  });

  it('marks responses noindex and no-store', async () => {
    const res = await call(indexHandler, { headers: bearer(token) });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toContain('noindex');
    expect(res.body.site.id).toBe(siteId);
    expect(res.body.site.kind).toBe('website');
    expect(res.body.read_only).toBe(true);
  });
});

describe('/api/agent/summary', () => {
  let siteId, userId, token;
  beforeEach(async () => {
    client = createTestDb();
    ({ siteId, userId } = await seedUserAndSite(client));
    ({ token } = await tokens.createAgentToken({ siteId, userId, name: 'seo' }));
  });

  it('summarises traffic, sources, pages, events and conversions for the window', async () => {
    insertSession('s1', siteId, { visitor: 'v1', ref: 'news.ycombinator.com', entry: '/blog', pages: 3, bounce: 0 });
    insertSession('s2', siteId, { visitor: 'v2', utm: 'newsletter', entry: '/' });
    insertSession('s3', siteId, { visitor: 'v1', entry: '/' });
    insertSession('old', siteId, { visitor: 'v9', daysAgo: 10 }); // previous window
    insertSession('ancient', siteId, { visitor: 'v8', daysAgo: 40 }); // outside both
    client.raw
      .prepare(`INSERT INTO events (site_id, session_id, visitor_id, name, timestamp) VALUES (?, 's1', 'v1', 'signup_clicked', datetime('now', '-1 days'))`)
      .run(siteId);
    client.raw
      .prepare(
        `INSERT INTO conversions (site_id, session_id, visitor_id, amount, currency, status, referrer_domain, created_at)
         VALUES (?, 's1', 'v1', 4900, 'usd', 'completed', 'news.ycombinator.com', datetime('now', '-1 days'))`
      )
      .run(siteId);

    const res = await call(summaryHandler, { headers: bearer(token), query: { days: '7' } });
    expect(res.statusCode).toBe(200);
    const t = res.body.traffic;
    expect(t.totals).toMatchObject({ visitors: 2, sessions: 3, pageviews: 5 });
    expect(t.totals.bounce_rate).toBeCloseTo(66.7, 1);
    expect(t.previous_totals.sessions).toBe(1);
    expect(t.change_pct.sessions).toBe(200);
    expect(t.top_pages[0]).toMatchObject({ path: '/', views: 2 });
    expect(t.sources.map((s) => s.source).sort()).toEqual(['Direct', 'news.ycombinator.com', 'newsletter']);
    expect(t.referrers).toEqual([{ domain: 'news.ycombinator.com', sessions: 1 }]);
    expect(t.events).toEqual([{ name: 'signup_clicked', count: 1, visitors: 1 }]);
    expect(t.conversions).toMatchObject({ count: 1, revenue_cents: 4900, currency: 'usd' });
    expect(t.daily.reduce((n, d) => n + d.sessions, 0)).toBe(3);
    expect(res.body.search.google).toEqual({ linked: false });
    expect(res.body.search.bing).toEqual({ linked: false });
  });

  it('honours exclude_internal like the dashboard', async () => {
    insertSession('a', siteId, { country: 'US' });
    insertSession('b', siteId, { country: 'PK' });
    insertSession('smoketest-1', siteId, { country: 'US' });
    const all = await call(summaryHandler, { headers: bearer(token), query: { exclude_internal: '0' } });
    expect(all.body.traffic.totals.sessions).toBe(3);
    const ext = await call(summaryHandler, { headers: bearer(token), query: { exclude_internal: '1' } });
    expect(ext.body.internal_traffic_excluded).toBe(true);
    expect(ext.body.traffic.totals.sessions).toBe(1);
  });

  it('only ever returns the token site’s rows', async () => {
    const other = await seedUserAndSite(client, { domain: 'other.com' });
    insertSession('mine', siteId);
    insertSession('theirs', other.siteId);
    const res = await call(summaryHandler, { headers: bearer(token) });
    expect(res.body.traffic.totals.sessions).toBe(1);
  });

  it('clamps days and limit', () => {
    expect(data.agentParams({ days: '9999', limit: '0' })).toMatchObject({ days: 90, limit: 1 });
    expect(data.agentParams({ days: 'abc' })).toMatchObject({ days: 7, limit: 10, filters: {} });
    expect(data.agentParams({}, { defaultDays: 28 }).days).toBe(28);
  });
});

describe('/api/agent/search', () => {
  let siteId, userId, token;
  const day = (n) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
  };

  beforeEach(async () => {
    client = createTestDb();
    ({ siteId, userId } = await seedUserAndSite(client));
    ({ token } = await tokens.createAgentToken({ siteId, userId, name: 'seo' }));
    client.raw.prepare(`INSERT INTO gsc_site_links (site_id, gsc_property, status, last_sync_at) VALUES (?, 'sc-domain:example.com', 'active', datetime('now'))`).run(siteId);
    const q = client.raw.prepare(`INSERT INTO gsc_daily (site_id, date, query, page, clicks, impressions, ctr, position) VALUES (?, ?, ?, '', ?, ?, 0, ?)`);
    // current window (days 2..8 ago for days=7)
    q.run(siteId, day(3), 'web design studio', 10, 100, 3);
    q.run(siteId, day(4), 'figma to webflow', 1, 200, 8);
    // previous window
    q.run(siteId, day(12), 'web design studio', 4, 80, 5);
    q.run(siteId, day(12), 'old query', 5, 50, 6);
    const t = client.raw.prepare(`INSERT INTO gsc_daily_totals (site_id, date, clicks, impressions, ctr, position) VALUES (?, ?, ?, ?, 0, ?)`);
    t.run(siteId, day(3), 10, 100, 3);
    t.run(siteId, day(4), 1, 200, 8);
    t.run(siteId, day(12), 9, 130, 5);
    client.raw.prepare(`INSERT INTO gsc_daily_pages (site_id, date, page, clicks, impressions, ctr, position) VALUES (?, ?, 'https://example.com/', 11, 300, 0, 6)`).run(siteId, day(3));
    client.raw.prepare(`INSERT INTO bing_site_links (site_id, bing_url, status) VALUES (?, 'https://example.com/', 'active')`).run(siteId);
    client.raw.prepare(`INSERT INTO bing_daily (site_id, date, clicks, impressions) VALUES (?, ?, 3, 40)`).run(siteId, day(1));
    client.raw.prepare(`INSERT INTO bing_queries (site_id, date, query, clicks, impressions, avg_impression_position) VALUES (?, ?, 'widgetsflow', 3, 40, 1.2)`).run(siteId, day(1));
    client.raw.prepare(`INSERT INTO bing_crawl (site_id, date, crawled_pages, in_index) VALUES (?, ?, 25, 20)`).run(siteId, day(1));
  });

  it('returns Search Console totals, movers and opportunities with weighted position', async () => {
    const res = await call(searchHandler, { headers: bearer(token), query: { days: '7' } });
    expect(res.statusCode).toBe(200);
    const g = res.body.google;
    expect(g.linked).toBe(true);
    expect(g.totals).toMatchObject({ clicks: 11, impressions: 300 });
    expect(g.totals.position).toBeCloseTo((3 * 100 + 8 * 200) / 300, 1);
    expect(g.previous_totals.clicks).toBe(9);
    expect(g.top_queries[0]).toMatchObject({ query: 'web design studio', clicks: 10, prev_clicks: 4, delta_clicks: 6 });
    expect(g.opportunities.map((q) => q.query)).toEqual(['figma to webflow']);
    expect(g.winners[0].query).toBe('web design studio');
    expect(g.losers[0]).toMatchObject({ query: 'old query', delta_clicks: -5 });
    expect(g.top_pages[0]).toMatchObject({ page: 'https://example.com/', clicks: 11 });
    expect(Array.isArray(g.daily)).toBe(true);
  });

  it('returns Bing totals, queries and crawl history', async () => {
    const res = await call(searchHandler, { headers: bearer(token), query: { days: '7' } });
    const b = res.body.bing;
    expect(b.totals).toMatchObject({ clicks: 3, impressions: 40 });
    expect(b.top_queries[0]).toMatchObject({ query: 'widgetsflow', clicks: 3, position: 1.2 });
    expect(b.crawl[0]).toMatchObject({ crawled_pages: 25, in_index: 20 });
  });
});

describe('token management routes', () => {
  let siteId, userId;
  beforeEach(async () => {
    client = createTestDb();
    ({ siteId, userId } = await seedUserAndSite(client));
    authUser = { userId, email: 'x@test' };
  });

  it('creates (showing the token once), lists without secrets, and revokes', async () => {
    const created = await call(tokensHandler, { method: 'POST', query: { id: String(siteId) }, body: { name: 'seo agent' } });
    expect(created.statusCode).toBe(201);
    expect(created.body.token).toMatch(/^tsa_/);

    const list = await call(tokensHandler, { query: { id: String(siteId) } });
    expect(list.body.tokens).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(created.body.token);
    expect(list.body.tokens[0]).not.toHaveProperty('token_hash');

    const del = await call(revokeHandler, { method: 'DELETE', query: { id: String(siteId), tokenId: String(created.body.record.id) } });
    expect(del.statusCode).toBe(200);
    expect(await tokens.verifyAgentToken(created.body.token)).toBeNull();
  });

  it('will not manage tokens on someone else’s site', async () => {
    const other = await seedUserAndSite(client, { domain: 'other.com' });
    const res = await call(tokensHandler, { method: 'POST', query: { id: String(other.siteId) }, body: {} });
    expect(res.statusCode).toBe(404);
  });

  it('requires a login', async () => {
    authUser = null;
    const res = await call(tokensHandler, { query: { id: String(siteId) } });
    expect(res.statusCode).toBe(401);
  });
});
