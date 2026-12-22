import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, seedUserAndSite, mockReqRes } from './helpers/db';

let client;
let authUser = null;
vi.mock('@/lib/db', () => ({ getDb: async () => client }));
vi.mock('@/lib/auth', () => ({ getAuthUser: () => authUser }));

const { default: funnelRoute } = await import('@/pages/api/analytics/[siteId]/funnel');
const { default: conversionsRoute } = await import('@/pages/api/analytics/[siteId]/conversions');
const { default: overviewRoute } = await import('@/pages/api/analytics/[siteId]/overview');
const { default: flowRoute } = await import('@/pages/api/analytics/[siteId]/flow');

const TODAY = new Date().toISOString().slice(0, 10);
const AT = `${TODAY} 00:00:01`;
let siteId;
let owner;

const session = (id, { country = 'US', asn = 'AS7922', isp = 'Comcast', ref = null } = {}) => {
  client.raw
    .prepare("INSERT INTO sessions (id, site_id, visitor_id, started_at, last_activity, entry_page, country, asn, isp, referrer_domain) VALUES (?, ?, ?, ?, ?, '/', ?, ?, ?, ?)")
    .run(`s-${id}`, siteId, id, AT, AT, country, asn, isp, ref);
  client.raw.prepare("INSERT INTO page_views (site_id, session_id, visitor_id, pathname, timestamp) VALUES (?, ?, ?, '/', ?)").run(siteId, `s-${id}`, id, AT);
};
const event = (id, name, props) =>
  client.raw.prepare('INSERT INTO events (site_id, session_id, visitor_id, name, props, timestamp) VALUES (?, ?, ?, ?, ?, ?)').run(siteId, `s-${id}`, id, name, props ? JSON.stringify(props) : null, AT);
const payment = (id, sessionId, amount) =>
  client.raw
    .prepare("INSERT INTO conversions (site_id, session_id, visitor_id, stripe_event_id, amount, status, created_at) VALUES (?, ?, ?, ?, ?, 'completed', ?)")
    .run(siteId, sessionId, id, `evt-${id}`, amount, AT);

async function call(route, query = {}) {
  const { req, res } = mockReqRes({ query: { siteId: String(siteId), from: TODAY, to: TODAY, ...query } });
  await route(req, res);
  return res;
}

beforeEach(async () => {
  client = createTestDb();
  // The exclusion defaults apply to site 3.
  await seedUserAndSite(client, { domain: 'one.test' });
  await seedUserAndSite(client, { domain: 'two.test' });
  const seeded = await seedUserAndSite(client, { domain: 'three.test' });
  ({ siteId } = seeded);
  owner = seeded.userId;
  authUser = { userId: owner };
  expect(siteId).toBe(3);
});

describe('steps to paid', () => {
  it('counts each visitor once per step, by first channel, without test, sample or server traffic', async () => {
    session('buyer', { ref: 'google.com' });
    event('buyer', 'file_uploaded');
    event('buyer', 'file_uploaded');
    event('buyer', 'convert_success', { txs: 4, source: 'upload' });
    event('buyer', 'signup_completed');
    event('buyer', 'upgrade_starter');
    payment('buyer', 's-buyer', 100);

    session('sampler');
    event('sampler', 'convert_success', { txs: 4, source: 'sample' });
    event('sampler', 'convert_success', { txs: 4 }); // before the source was recorded

    session('stuck');
    event('stuck', 'file_uploaded');
    event('stuck', 'convert_empty', { txs: 0, source: 'upload' });

    session('founder', { country: 'PK' });
    event('founder', 'file_uploaded');
    payment('founder', 's-founder', 100);
    session('crawler', { asn: 'AS16509', isp: 'Amazon.com, Inc.' });
    payment('ghost', null, 100);

    const { body } = await call(funnelRoute);
    expect(body.total).toEqual({ visited: 3, uploaded: 2, got_rows: 1, signed_up: 1, upgrade: 1, paid: 1 });
    expect(body.rows.find((r) => r.channel === 'Organic search')).toMatchObject({ visited: 1, uploaded: 1, paid: 1 });
    expect(body.rows.find((r) => r.channel === 'Direct')).toMatchObject({ visited: 2, uploaded: 1, got_rows: 0, paid: 0 });
    expect(body).toMatchObject({ available: true, enough: false, unmatched_paid: 1, uploads_since: TODAY });

    const all = await call(funnelRoute, { exclude_internal: '0' });
    expect(all.body.total).toMatchObject({ visited: 5, uploaded: 3, paid: 2 });
  });

  it('is off for sites that send no converter events, and private to the owner', async () => {
    session('a');
    expect((await call(funnelRoute)).body).toEqual({ available: false });
    expect((await call(conversionsRoute)).body.has_funnel).toBe(false);
    authUser = { userId: owner - 1 };
    expect((await call(funnelRoute)).statusCode).toBe(404);
  });
});

describe('payments under the internal exclusion', () => {
  it('drops test purchases but never a sale without a matching visit', async () => {
    session('founder', { country: 'PK' });
    payment('founder', 's-founder', 500);
    payment('real', 's-never-recorded', 2900);

    const overview = await call(overviewRoute);
    expect(overview.statusCode).toBe(200);
    expect(overview.body.conversions.totals).toMatchObject({ conversions: 1, revenue: 2900 });
    const list = await call(conversionsRoute);
    expect(list.body.pagination.total).toBe(1);
    expect(list.body.conversions.map((c) => c.visitor_id)).toEqual(['real']);
    expect((await call(conversionsRoute, { exclude_internal: '0' })).body.pagination.total).toBe(2);
    // A filter the visitor must match still needs the visit.
    expect((await call(overviewRoute, { country: 'US' })).body.conversions.totals.conversions).toBe(0);
  });
});

describe('server networks', () => {
  it('leaves them out for site 3 only', async () => {
    session('person');
    session('relay', { asn: 'AS54113', isp: 'Fastly, Inc.' });
    session('unknown', { asn: null, isp: null });
    session('crawler', { asn: 'AS16509', isp: 'Amazon.com, Inc.' });
    session('scanner', { asn: 'AS3356', isp: 'Palo Alto Networks, Inc' });
    expect((await call(flowRoute)).body.totalVisitors).toBe(3);

    const { buildInternalExclusion } = await import('@/lib/session-filters');
    client.raw
      .prepare("INSERT INTO sessions (id, site_id, visitor_id, started_at, last_activity, entry_page, asn) VALUES ('other', 1, 'o', ?, ?, '/', 'AS16509')")
      .run(AT, AT);
    const kept = client.raw.prepare(`SELECT id FROM sessions WHERE ${buildInternalExclusion().clauses.join(' AND ')}`).all().map((r) => r.id);
    expect(kept.sort()).toEqual(['other', 's-person', 's-relay', 's-unknown']);
  });
});
