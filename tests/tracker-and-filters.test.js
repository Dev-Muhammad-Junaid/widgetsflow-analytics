import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, seedUserAndSite, mockReqRes } from './helpers/db';

let client;
let authUser = null;
vi.mock('@/lib/db', () => ({ getDb: async () => client }));
vi.mock('@/lib/auth', () => ({ getAuthUser: () => authUser }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    throw new Error('not in a worker');
  },
}));

const { default: collect } = await import('@/pages/api/collect');
const tokens = await import('@/lib/agent-tokens');
const data = await import('@/lib/agent-data');
const { default: summary } = await import('@/pages/api/agent/summary');
const { default: agentIndex } = await import('@/pages/api/agent/index');
const { default: overview } = await import('@/pages/api/analytics/[siteId]/overview');
const { default: events } = await import('@/pages/api/analytics/[siteId]/events');
const { default: limitsRoute } = await import('@/pages/api/settings/integrations/limits');

let siteId, userId;

async function hit(body, headers = {}) {
  const { req, res } = mockReqRes({
    method: 'POST',
    body,
    headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15', ...headers },
  });
  await collect(req, res);
  return res.statusCode;
}

const pv = (session, pathname, extra = {}) => ({
  site_id: siteId, visitor_id: `v-${session}`, session_id: session, type: 'pageview', pathname, screen_width: 1440, ...extra,
});

beforeEach(async () => {
  client = createTestDb();
  authUser = null;
  ({ siteId, userId } = await seedUserAndSite(client));
});

describe('tracker: /api/collect', () => {
  it('answers CORS preflight and rejects bad payloads', async () => {
    const { req, res } = mockReqRes({ method: 'OPTIONS' });
    await collect(req, res);
    expect(res.statusCode).toBe(200);
    expect(await hit({ type: 'pageview' })).toBe(400);
    expect(await hit(pv('s', '/', { type: 'click' }))).toBe(400);
    expect(await hit(pv('s', '/', { site_id: 999 }))).toBe(404);
    const get = mockReqRes({ method: 'GET' });
    await collect(get.req, get.res);
    expect(get.res.statusCode).toBe(405);
  });

  it('a first pageview opens a session with referrer, UTM, country and device', async () => {
    expect(await hit(pv('s1', '/pricing', { referrer: 'https://www.perplexity.ai/search?q=x', utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'dec' }), { 'cf-ipcountry': 'GB', 'cf-ipcity': 'London', 'cf-connecting-ip': '203.0.113.9' })).toBe(200);
    const s = client.raw.prepare('SELECT * FROM sessions WHERE id = ?').get('s1');
    expect(s).toMatchObject({
      entry_page: '/pricing', referrer_domain: 'www.perplexity.ai', utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'dec',
      country: 'GB', city: 'London', ip: '203.0.113.9', device_type: 'desktop', page_count: 1, is_bounce: 1,
    });
    expect(client.raw.prepare('SELECT page_views, sessions, visitors FROM daily_stats').get()).toEqual({ page_views: 1, sessions: 1, visitors: 1 });
  });

  it('a second pageview extends the session and clears the bounce flag', async () => {
    await hit(pv('s1', '/'));
    await hit(pv('s1', '/contact'));
    const s = client.raw.prepare('SELECT page_count, is_bounce, exit_page FROM sessions WHERE id = ?').get('s1');
    expect(s).toEqual({ page_count: 2, is_bounce: 0, exit_page: '/contact' });
    expect(client.raw.prepare('SELECT COUNT(*) AS n FROM page_views').get().n).toBe(2);
    expect(client.raw.prepare('SELECT page_views, sessions FROM daily_stats').get()).toEqual({ page_views: 2, sessions: 1 });
  });

  it('events are stored but never change pageviews or bounce', async () => {
    await hit(pv('s1', '/'));
    expect(await hit({ ...pv('s1', '/'), type: 'event', event_name: 'book_call_click', event_props: '{"plan":"pro"}' })).toBe(200);
    expect(await hit({ ...pv('s1', '/'), type: 'event', event_name: '' })).toBe(400);
    expect(await hit({ ...pv('s1', '/'), type: 'event', event_name: 'x', event_props: 'not json' })).toBe(200);
    const s = client.raw.prepare('SELECT page_count, is_bounce FROM sessions').get();
    expect(s).toEqual({ page_count: 1, is_bounce: 1 });
    const ev = client.raw.prepare('SELECT name, props FROM events ORDER BY id').all();
    expect(ev).toEqual([{ name: 'book_call_click', props: '{"plan":"pro"}' }, { name: 'x', props: null }]);
  });

  it('visits and events on a local or preview copy are answered but not recorded', async () => {
    const copies = ['localhost', '127.0.0.1', '[::1]', 'mac.local', 'grandtheftauto67.pages.dev', 'branch.pixelhand.pages.dev', 'x.someone.workers.dev'];
    for (const [i, hostname] of copies.entries()) {
      expect(await hit(pv(`t${i}`, '/', { hostname })), hostname).toBe(200);
      expect(await hit({ ...pv(`t${i}`, '/', { hostname }), type: 'event', event_name: 'signup' }), hostname).toBe(200);
    }
    for (const table of ['sessions', 'page_views', 'events', 'daily_stats']) {
      expect(client.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, table).toBe(0);
    }
  });

  it('real addresses still count, and so does a product whose own address is a preview host', async () => {
    await hit(pv('r1', '/', { hostname: 'www.example.com' }));
    await hit(pv('r2', '/', { hostname: 'example-com.translate.goog' }));
    await hit(pv('r3', '/'));
    await hit(pv('r4', '/', { hostname: 'specs.someone.workers.dev' }));
    expect(client.raw.prepare('SELECT COUNT(*) AS n FROM sessions').get().n).toBe(3);
    client.raw.prepare('UPDATE sites SET domain = ? WHERE id = ?').run('specs.someone.workers.dev', siteId);
    await hit(pv('r5', '/', { hostname: 'specs.someone.workers.dev' }));
    expect(client.raw.prepare('SELECT COUNT(*) AS n FROM sessions').get().n).toBe(4);
  });

  it('a returning visitor on the same day is one visitor, two sessions', async () => {
    await hit(pv('a', '/', { visitor_id: 'same' }));
    await hit(pv('b', '/', { visitor_id: 'same' }));
    expect(client.raw.prepare('SELECT sessions, visitors FROM daily_stats').get()).toEqual({ sessions: 2, visitors: 1 });
  });

  it('end to end: tracked visits show up in the dashboard and the agent API with the right channels', async () => {
    await hit(pv('c1', '/', { referrer: 'https://chatgpt.com/' }), { 'cf-ipcountry': 'US' });
    await hit(pv('c2', '/blog', { utm_source: 'chatgpt.com' }), { 'cf-ipcountry': 'US' });
    await hit(pv('c3', '/', { referrer: 'https://www.google.com/' }), { 'cf-ipcountry': 'DE' });
    await hit(pv('c4', '/'), { 'cf-ipcountry': 'US' });
    await hit({ ...pv('c4', '/'), type: 'event', event_name: 'signup' });

    authUser = { userId };
    const o = mockReqRes({ query: { siteId: String(siteId), period: '7d' } });
    await overview(o.req, o.res);
    expect(o.res.body.current.sessions).toBe(4);
    expect(Object.fromEntries(o.res.body.channels.map((c) => [c.name, c.sessions]))).toEqual({ 'AI assistants': 2, 'Organic search': 1, Direct: 1 });

    const e = mockReqRes({ query: { siteId: String(siteId), period: '7d' } });
    await events(e.req, e.res);
    expect(JSON.stringify(e.res.body)).toContain('signup');

    const { token } = await tokens.createAgentToken({ siteId, userId, name: 't' });
    const a = mockReqRes({ headers: { authorization: `Bearer ${token}` }, query: { days: '1' } });
    await summary(a.req, a.res);
    expect(a.res.body.traffic.totals.sessions).toBe(4);
    expect(a.res.body.traffic.ai_assistants.by_assistant).toEqual([expect.objectContaining({ assistant: 'ChatGPT', sessions: 2 })]);
  });
});

describe('agent API filters and date ranges', () => {
  let token;
  const session = (id, { ref = null, country = 'US', device = 'desktop', entry = '/', daysAgo = 1 } = {}) =>
    client.raw
      .prepare(
        `INSERT INTO sessions (id, site_id, visitor_id, started_at, referrer_domain, country, device_type, entry_page, page_count, is_bounce)
         VALUES (?, ?, ?, datetime('now', ?), ?, ?, ?, ?, 1, 1)`
      )
      .run(id, siteId, id, `-${daysAgo} days`, ref, country, device, entry);
  const call = async (query) => {
    const { req, res } = mockReqRes({ headers: { authorization: `Bearer ${token}` }, query });
    await summary(req, res);
    return res;
  };

  beforeEach(async () => {
    ({ token } = await tokens.createAgentToken({ siteId, userId, name: 't' }));
    session('a', { ref: 'chatgpt.com', entry: '/services' });
    session('b', { ref: 'claude.ai', country: 'GB', device: 'mobile' });
    session('c', { ref: 'www.google.com', country: 'DE' });
    session('d', {});
    session('old', { ref: 'chatgpt.com', daysAgo: 20 });
  });

  it('filters by channel group, assistant, country, device and landing page', async () => {
    expect((await call({ channel_group: 'AI assistants' })).body.traffic.totals.sessions).toBe(2);
    expect((await call({ ai_assistant: 'Claude' })).body.traffic.totals.sessions).toBe(1);
    expect((await call({ country: 'DE' })).body.traffic.totals.sessions).toBe(1);
    expect((await call({ device: 'mobile' })).body.traffic.totals.sessions).toBe(1);
    expect((await call({ page: '/services' })).body.traffic.totals.sessions).toBe(1);
    const both = await call({ channel_group: 'AI assistants', country: 'US' });
    expect(both.body.traffic.totals.sessions).toBe(1);
    expect(both.body.filters).toEqual({ channel_group: 'AI assistants', country: 'US' });
  });

  it('ignores unknown filter keys instead of putting them in SQL', async () => {
    const res = await call({ 'country; DROP TABLE sessions': 'x', referrer_domain: 'x' });
    expect(res.statusCode).toBe(200);
    expect(res.body.traffic.totals.sessions).toBe(4);
    expect(res.body.filters).toEqual({});
  });

  it('a filter value is bound, not interpolated', async () => {
    const res = await call({ country: "US' OR '1'='1" });
    expect(res.body.traffic.totals.sessions).toBe(0);
  });

  it('from/to picks an exact window and compares with the same length before it', async () => {
    const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    const res = await call({ from: day(25), to: day(15) });
    expect(res.body.days).toBe(11);
    expect(res.body.traffic.window).toEqual({ from: day(25), to: day(15) });
    expect(res.body.traffic.totals.sessions).toBe(1);
    expect(res.body.traffic.previous_window.to).toBe(day(26));
  });

  it('from/to: a future end is clamped to today and a reversed range falls back to days', () => {
    const today = new Date('2026-12-10T10:00:00Z');
    expect(data.agentParams({ from: '2026-12-01', to: '2027-01-01' }, { today }).days).toBe(10);
    expect(data.agentParams({ from: '2026-12-09', to: '2026-12-01', days: '3' }, { today }).days).toBe(3);
    expect(data.agentParams({ from: 'yesterday', to: 'today' }, { today }).now).toBeUndefined();
  });

  it('the agent index lists filters and today’s API limits', async () => {
    const { req, res } = mockReqRes({ headers: { authorization: `Bearer ${token}` } });
    await agentIndex(req, res);
    expect(res.body.filters.session).toContain('channel_group');
    expect(res.body.limits.map((l) => l.provider)).toEqual(['gsc', 'ga4', 'bing', 'google_oauth', 'app_store', 'itunes', 'app_search', 'google_play', 'stripe', 'chrome_web_store', 'gsc_inspect', 'site_fetch', 'pagespeed', 'google_status', 'anthropic', 'openai', 'perplexity', 'gemini']);
  });
});

describe('limits settings route', () => {
  it('shows usage and clears a cooldown, behind login', async () => {
    const r0 = mockReqRes({});
    await limitsRoute(r0.req, r0.res);
    expect(r0.res.statusCode).toBe(401);
    authUser = { userId };
    client.raw.prepare("INSERT INTO provider_limits (provider, day, calls, cooldown_until) VALUES ('ga4', date('now'), 5, datetime('now', '+1 hour'))").run();
    const r1 = mockReqRes({});
    await limitsRoute(r1.req, r1.res);
    const ga4 = r1.res.body.providers.find((p) => p.provider === 'ga4');
    expect(ga4.calls).toBe(5);
    expect(ga4.cooldown_until).not.toBeNull();
    const r2 = mockReqRes({ method: 'DELETE', query: { provider: 'ga4' } });
    await limitsRoute(r2.req, r2.res);
    expect(r2.res.statusCode).toBe(200);
    const r3 = mockReqRes({ method: 'DELETE', query: { provider: 'nope' } });
    await limitsRoute(r3.req, r3.res);
    expect(r3.res.statusCode).toBe(400);
  });
});
