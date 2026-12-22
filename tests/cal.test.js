import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, seedUserAndSite, mockReqRes } from './helpers/db';

let client;
let authUser = null;
let workerCtx;

vi.mock('@/lib/db', () => ({ getDb: async () => client }));
vi.mock('@/lib/auth', () => ({ getAuthUser: () => authUser }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: () => ({ cf: { country: 'DE', city: 'Berlin' }, ctx: workerCtx }) }));

const cal = await import('@/lib/cal');
const { calReport } = await import('@/lib/cal-report');
const { default: goHandler } = await import('@/pages/api/go/[slug]');
const { resetCalLinkCache, parseCalLinkFallbacks } = await import('@/lib/cal-link-cache');
const { default: hookHandler } = await import('@/pages/api/hooks/cal/[siteId]');
const { default: calSettings } = await import('@/pages/api/sites/[id]/cal');

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function sign(body, secret) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

/** A request whose body arrives as a stream, like Next with bodyParser off. */
function streamReq({ siteId, body, signature }) {
  const req = Readable.from([Buffer.from(body)]);
  req.method = 'POST';
  req.query = { siteId: String(siteId) };
  req.headers = signature ? { 'x-cal-signature-256': signature } : {};
  const { res } = mockReqRes();
  return { req, res };
}

function webhook(trigger, payload) {
  return JSON.stringify({ triggerEvent: trigger, createdAt: new Date().toISOString(), payload });
}

describe('Cal.com helpers', () => {
  it('normalizes booking page links', () => {
    expect(cal.normalizeCalUrl('cal.com/jd/30min')).toBe('https://cal.com/jd/30min');
    expect(cal.normalizeCalUrl('https://cal.com/jd/30min/')).toBe('https://cal.com/jd/30min');
    expect(cal.normalizeCalUrl('http://book.widgetsflow.com/intro#x')).toBe('https://book.widgetsflow.com/intro');
    expect(cal.normalizeCalUrl('cal.com')).toBeNull();
    expect(cal.normalizeCalUrl('not a url')).toBeNull();
    expect(cal.normalizeCalUrl('javascript:alert(1)')).toBeNull();
  });

  it('makes a readable slug', () => {
    expect(cal.slugFromUrl('https://cal.com/jd/30min')).toBe('jd-30min');
    expect(cal.isValidSlug('jd-30min')).toBe(true);
    expect(cal.isValidSlug('-bad')).toBe(false);
    expect(cal.isValidSlug('Has Space')).toBe(false);
  });

  it('checks the webhook signature', () => {
    const body = '{"a":1}';
    expect(cal.verifyCalSignature(body, sign(body, 's3cret'), 's3cret')).toBe(true);
    expect(cal.verifyCalSignature(body, sign(body, 'other'), 's3cret')).toBe(false);
    expect(cal.verifyCalSignature(body, undefined, 's3cret')).toBe(false);
    expect(cal.verifyCalSignature('{"a":2}', sign(body, 's3cret'), 's3cret')).toBe(false);
  });

  it('passes UTM tags and our ids on to Cal.com', () => {
    const url = new URL(
      cal.bookingRedirectUrl('https://cal.com/jd/30min', {
        query: { utm_source: 'newsletter', other: 'x' },
        sessionId: 'sess-1',
        visitorId: 'vis-1',
      })
    );
    expect(url.searchParams.get('utm_source')).toBe('newsletter');
    expect(url.searchParams.get('other')).toBeNull();
    expect(url.searchParams.get('metadata[ts_session]')).toBe('sess-1');
    expect(url.searchParams.get('metadata[ts_visitor]')).toBe('vis-1');
  });

  it('spots link previews', () => {
    expect(cal.isLinkPreview('Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)')).toBe(true);
    expect(cal.isLinkPreview('facebookexternalhit/1.1')).toBe(true);
    expect(cal.isLinkPreview('WhatsApp/2.23.20.0')).toBe(true);
    expect(cal.isLinkPreview('')).toBe(true);
    expect(cal.isLinkPreview(CHROME)).toBe(false);
  });

  it('keeps only booking events and never the attendee email', () => {
    expect(cal.parseCalWebhook({ triggerEvent: 'PING' })).toBeNull();
    const e = cal.parseCalWebhook(
      JSON.parse(
        webhook('BOOKING_CREATED', {
          uid: 'u1',
          bookingId: 7,
          type: '30min',
          startTime: '2026-12-20T10:00:00Z',
          attendees: [{ email: 'Ana@Acme.io', name: 'Ana' }],
          metadata: { ts_session: 's1', ts_visitor: 'v1' },
          status: 'ACCEPTED',
        })
      )
    );
    expect(e).toMatchObject({ uid: 'u1', status: 'booked', attendeeDomain: 'acme.io', sessionId: 's1', visitorId: 'v1' });
    expect(JSON.stringify(e)).not.toContain('Ana');
  });
});

describe('short link fallbacks setting', () => {
  it('parses slug=url pairs and skips bad ones', () => {
    const map = parseCalLinkFallbacks(' MJunaid=cal.com/mjunaid , broken, =https://cal.com/x, bad=notaurl');
    expect([...map]).toEqual([['mjunaid', 'https://cal.com/mjunaid']]);
    expect(parseCalLinkFallbacks(undefined).size).toBe(0);
  });
});

describe('booking short link and webhook', () => {
  let siteId;
  let otherSiteId;
  let secret;

  beforeEach(async () => {
    resetCalLinkCache();
    workerCtx = undefined;
    delete process.env.CAL_LINK_FALLBACKS;
    client = createTestDb();
    const seeded = await seedUserAndSite(client, { domain: 'cal.com/jd/30min', kind: 'cal_link' });
    siteId = seeded.siteId;
    authUser = { userId: seeded.userId };
    const other = await client
      .prepare("INSERT INTO sites (user_id, domain, name, kind) VALUES (?, 'cal.com/jd/intro', 'Intro', 'cal_link')")
      .run(seeded.userId);
    otherSiteId = Number(other.lastInsertRowid);

    const { req, res } = mockReqRes({ method: 'POST', query: { id: String(siteId) }, body: {} });
    await calSettings(req, res);
    expect(res.statusCode).toBe(201);
    expect(res.body.link.slug).toBe('jd-30min');
    expect(res.body.link.shortUrl).toMatch(/\/go\/jd-30min$/);
    secret = res.body.link.webhookSecret;
    expect(secret).toMatch(/^[0-9a-f]{48}$/);
  });

  it('stores the secret encrypted', async () => {
    const row = await client.prepare('SELECT webhook_secret FROM cal_links WHERE site_id = ?').get(siteId);
    expect(row.webhook_secret).not.toContain(secret);
  });

  it('refuses a cal link for a website product', async () => {
    const web = await client.prepare("INSERT INTO sites (user_id, domain, name) VALUES (?, 'x.com', 'X')").run(authUser.userId);
    const { req, res } = mockReqRes({ method: 'POST', query: { id: String(web.lastInsertRowid) }, body: {} });
    await calSettings(req, res);
    expect(res.statusCode).toBe(400);
  });

  it('records a click with its channel and redirects with our ids', async () => {
    const { req, res } = mockReqRes({
      query: { slug: 'jd-30min', utm_source: 'chatgpt.com' },
      headers: { 'user-agent': CHROME, referer: 'https://chatgpt.com/' },
    });
    await goHandler(req, res);
    expect(res.statusCode).toBe(302);
    const location = new URL(res.headers.location);
    expect(location.origin + location.pathname).toBe('https://cal.com/jd/30min');
    const sessionId = location.searchParams.get('metadata[ts_session]');
    const session = await client.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    expect(session).toMatchObject({ site_id: siteId, entry_page: '/go/jd-30min', referrer_domain: 'chatgpt.com', country: 'DE' });
    expect(res.headers['set-cookie']).toMatch(/ts_go_vid=/);
    const stats = await client.prepare('SELECT * FROM daily_stats WHERE site_id = ?').get(siteId);
    expect(stats).toMatchObject({ sessions: 1, visitors: 1, page_views: 1 });
  });

  it('redirects link previews without counting them', async () => {
    const { req, res } = mockReqRes({ query: { slug: 'jd-30min' }, headers: { 'user-agent': 'Slackbot-LinkExpanding 1.0' } });
    await goHandler(req, res);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('https://cal.com/jd/30min');
    expect((await client.prepare('SELECT COUNT(*) AS n FROM sessions').get()).n).toBe(0);
  });

  it('answers an unknown short link with 404', async () => {
    const { req, res } = mockReqRes({ query: { slug: 'nope' }, headers: { 'user-agent': CHROME } });
    await goHandler(req, res);
    expect(res.statusCode).toBe(404);
  });

  describe('when the database fails', () => {
    const brokenDb = { prepare() { throw new Error('D1 unavailable'); } };
    const click = (query = { slug: 'jd-30min' }) => {
      const pair = mockReqRes({ query, headers: { 'user-agent': CHROME } });
      return goHandler(pair.req, pair.res).then(() => pair.res);
    };

    it('still redirects with the link it looked up last', async () => {
      await click();
      client = brokenDb;
      const res = await click();
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toMatch(/^https:\/\/cal\.com\/jd\/30min\?/);
    });

    it('falls back to CAL_LINK_FALLBACKS, keeping the UTM tags', async () => {
      client = brokenDb;
      process.env.CAL_LINK_FALLBACKS = 'other=https://cal.com/x, jd-30min = cal.com/jd/30min';
      const res = await click({ slug: 'jd-30min', utm_source: 'pricing' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('https://cal.com/jd/30min?utm_source=pricing');
    });

    it('answers 503, not a crash, when nothing knows the link', async () => {
      client = brokenDb;
      const res = await click();
      expect(res.statusCode).toBe(503);
    });
  });

  it('on Workers, redirects first and saves the click in waitUntil', async () => {
    const pending = [];
    workerCtx = { waitUntil: (p) => pending.push(p) };
    const { req, res } = mockReqRes({ query: { slug: 'jd-30min' }, headers: { 'user-agent': CHROME } });
    await goHandler(req, res);
    expect(res.statusCode).toBe(302);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    const sessionId = new URL(res.headers.location).searchParams.get('metadata[ts_session]');
    expect(await client.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId)).toBeTruthy();
  });

  it('serves a repeat click from memory without a database read', async () => {
    const first = mockReqRes({ query: { slug: 'jd-30min' }, headers: { 'user-agent': 'Slackbot 1.0' } });
    await goHandler(first.req, first.res);
    const spy = vi.spyOn(client, 'prepare');
    const again = mockReqRes({ query: { slug: 'jd-30min' }, headers: { 'user-agent': 'Slackbot 1.0' } });
    await goHandler(again.req, again.res);
    expect(again.res.headers.location).toBe('https://cal.com/jd/30min');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('rejects a webhook with a bad signature and says so in settings', async () => {
    const body = webhook('BOOKING_CREATED', { uid: 'u1' });
    const { req, res } = streamReq({ siteId, body, signature: sign(body, 'wrong') });
    await hookHandler(req, res);
    expect(res.statusCode).toBe(401);
    const link = await client.prepare('SELECT last_error FROM cal_links WHERE site_id = ?').get(siteId);
    expect(link.last_error).toMatch(/signature/);
    expect((await client.prepare('SELECT COUNT(*) AS n FROM cal_bookings').get()).n).toBe(0);
  });

  it('answers a ping test', async () => {
    const body = JSON.stringify({ triggerEvent: 'PING', payload: {} });
    const { req, res } = streamReq({ siteId, body, signature: sign(body, secret) });
    await hookHandler(req, res);
    expect(res.statusCode).toBe(200);
    const link = await client.prepare('SELECT last_event_at, last_error FROM cal_links WHERE site_id = ?').get(siteId);
    expect(link.last_event_at).toBeTruthy();
    expect(link.last_error).toBeNull();
  });

  it('credits a booking to the click, follows a reschedule and a cancel', async () => {
    const click = mockReqRes({ query: { slug: 'jd-30min', utm_source: 'newsletter', utm_medium: 'email' }, headers: { 'user-agent': CHROME } });
    await goHandler(click.req, click.res);
    const sessionId = new URL(click.res.headers.location).searchParams.get('metadata[ts_session]');

    const send = async (trigger, payload) => {
      const body = webhook(trigger, payload);
      const { req, res } = streamReq({ siteId, body, signature: sign(body, secret) });
      await hookHandler(req, res);
      return res;
    };

    let res = await send('BOOKING_CREATED', {
      uid: 'b1',
      type: '30min',
      startTime: '2026-12-20T10:00:00Z',
      attendees: [{ email: 'ana@acme.io' }],
      metadata: { ts_session: sessionId },
    });
    expect(res.body).toMatchObject({ stored: true, credited: true });

    res = await send('BOOKING_RESCHEDULED', { uid: 'b2', rescheduleUid: 'b1', type: '30min', startTime: '2026-12-21T10:00:00Z' });
    expect(res.body).toMatchObject({ stored: true, credited: true });

    const rows = await client.prepare('SELECT uid, status, utm_source, session_id FROM cal_bookings ORDER BY uid').all();
    expect(rows).toEqual([
      { uid: 'b1', status: 'rescheduled', utm_source: 'newsletter', session_id: sessionId },
      { uid: 'b2', status: 'booked', utm_source: 'newsletter', session_id: sessionId },
    ]);

    await send('BOOKING_CANCELLED', { uid: 'b2' });
    const b2 = await client.prepare('SELECT status FROM cal_bookings WHERE uid = ?').get('b2');
    expect(b2.status).toBe('cancelled');

    const today = new Date().toISOString().slice(0, 10);
    const report = await calReport(client, siteId, { from: today, to: today });
    expect(report.totals).toMatchObject({ clicks: 1, bookings: 1, credited: 1, fromLink: 1, fromSites: 0, bookingRate: 1, standing: 1, cancelled: 0 });
    expect(report.recent.every((b) => b.via === null)).toBe(true);
    expect(report.channels.find((c) => c.channel === 'Email')).toMatchObject({ clicks: 1, bookings: 1 });
  });

  it('credits a booking to a visit on another of the owner’s sites', async () => {
    const web = await client.prepare("INSERT INTO sites (user_id, domain, name) VALUES (?, 'widgetsflow.com', 'Widgetsflow')").run(authUser.userId);
    const webId = Number(web.lastInsertRowid);
    await client
      .prepare("INSERT INTO sessions (id, site_id, visitor_id, entry_page, referrer_domain) VALUES ('web-visit', ?, 'v', '/blog/x', 'www.google.com')")
      .run(webId);
    const body = webhook('BOOKING_CREATED', { uid: 'b9', metadata: { ts_session: 'web-visit', ts_visitor: 'v' } });
    const { req, res } = streamReq({ siteId, body, signature: sign(body, secret) });
    await hookHandler(req, res);
    expect(res.body).toMatchObject({ stored: true, credited: true });

    const today = new Date().toISOString().slice(0, 10);
    const report = await calReport(client, siteId, { from: today, to: today });
    expect(report.totals).toMatchObject({ clicks: 0, credited: 1, fromLink: 0, fromSites: 1, bookingRate: null });
    expect(report.channels).toEqual([{ channel: 'Organic search', clicks: 0, bookings: 1 }]);
    expect(report.recent[0].via).toEqual({ site: 'Widgetsflow', entryPage: '/blog/x' });
  });

  it('shows the campaign and ad behind a booking, and keeps them after a move', async () => {
    const web = await client.prepare("INSERT INTO sites (user_id, domain, name) VALUES (?, 'widgetsflow.com', 'Widgetsflow')").run(authUser.userId);
    await client
      .prepare(
        `INSERT INTO sessions (id, site_id, visitor_id, entry_page, utm_source, utm_medium, utm_campaign, utm_content)
         VALUES ('ad-visit', ?, 'v', '/services/x/', 'chatgpt', 'cpc', 'ai-training-us', 'ad_123')`
      )
      .run(Number(web.lastInsertRowid));
    const send = async (trigger, payload) => {
      const body = webhook(trigger, payload);
      const { req, res } = streamReq({ siteId, body, signature: sign(body, secret) });
      await hookHandler(req, res);
      return res.body;
    };
    await send('BOOKING_CREATED', { uid: 'ad1', metadata: { ts_session: 'ad-visit' } });
    await send('BOOKING_RESCHEDULED', { uid: 'ad2', rescheduleUid: 'ad1' });
    await send('BOOKING_CREATED', { uid: 'plain' });

    const today = new Date().toISOString().slice(0, 10);
    const { recent } = await calReport(client, siteId, { from: today, to: today });
    const byUid = Object.fromEntries(recent.map((b) => [b.uid, b]));
    const ad = { channel: 'Paid', utmCampaign: 'ai-training-us', utmContent: 'ad_123', via: { site: 'Widgetsflow', entryPage: '/services/x/' } };
    expect(byUid.ad1).toMatchObject(ad);
    expect(byUid.ad2).toMatchObject(ad);
    expect(byUid.plain).toMatchObject({ channel: null, utmCampaign: null, utmContent: null, via: null });
  });

  it('does not credit a booking to someone else’s session', async () => {
    const stranger = await seedUserAndSite(client, { domain: 'stranger.com' });
    await client
      .prepare("INSERT INTO sessions (id, site_id, visitor_id, entry_page) VALUES ('foreign', ?, 'v', '/')")
      .run(stranger.siteId);
    const body = webhook('BOOKING_CREATED', { uid: 'b9', metadata: { ts_session: 'foreign' } });
    const { req, res } = streamReq({ siteId, body, signature: sign(body, secret) });
    await hookHandler(req, res);
    expect(res.body).toMatchObject({ stored: true, credited: false });
    const today = new Date().toISOString().slice(0, 10);
    const report = await calReport(client, siteId, { from: today, to: today });
    expect(report.channels).toEqual([{ channel: 'Not tracked', clicks: 0, bookings: 1 }]);
  });

  it('will not let one product overwrite another product’s booking', async () => {
    await client.prepare("INSERT INTO cal_bookings (uid, site_id, status) VALUES ('shared', ?, 'booked')").run(otherSiteId);
    const body = webhook('BOOKING_CANCELLED', { uid: 'shared' });
    const { req, res } = streamReq({ siteId, body, signature: sign(body, secret) });
    await hookHandler(req, res);
    expect(res.body).toMatchObject({ stored: false });
    const row = await client.prepare("SELECT status, site_id FROM cal_bookings WHERE uid = 'shared'").get();
    expect(row).toEqual({ status: 'booked', site_id: otherSiteId });
  });
});

describe('bookings in the agent API', () => {
  it('is only there for Cal.com link products', async () => {
    client = createTestDb();
    const { agentBookings } = await import('@/lib/cal-report');
    const web = await seedUserAndSite(client, { domain: 'example.com' });
    expect(await agentBookings(client, { id: web.siteId, kind: 'website' }, { days: 7 })).toBeNull();

    const calSite = await client
      .prepare("INSERT INTO sites (user_id, domain, name, kind) VALUES (?, 'cal.com/a/b', 'B', 'cal_link')")
      .run(web.userId);
    const id = Number(calSite.lastInsertRowid);
    await client.prepare("INSERT INTO cal_links (site_id, slug, target_url, webhook_secret) VALUES (?, 'a-b', 'https://cal.com/a/b', 'x')").run(id);
    await client.prepare("INSERT INTO cal_bookings (uid, site_id, status) VALUES ('z1', ?, 'booked')").run(id);
    const out = await agentBookings(client, { id, kind: 'cal_link' }, { days: 7 });
    expect(out).toMatchObject({ connected: false, short_link: '/go/a-b', totals: { bookings: 1, still_on: 1 } });
  });
});
