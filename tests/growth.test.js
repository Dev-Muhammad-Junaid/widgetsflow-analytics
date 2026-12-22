import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, seedUserAndSite, mockReqRes } from './helpers/db';

let client;
let authUser = null;
vi.mock('@/lib/db', () => ({ getDb: async () => client }));
vi.mock('@/lib/auth', () => ({ getAuthUser: () => authUser }));

const search = await import('@/lib/growth-search');
const checks = await import('@/lib/growth-checks');
const index = await import('@/lib/growth-index');
const links = await import('@/lib/growth-links');
const ai = await import('@/lib/ai-visibility');
const sync = await import('@/lib/growth-sync');
const { buildDigest } = await import('@/lib/growth-report');
const { default: growthRoute } = await import('@/pages/api/sites/[id]/growth/index');
const { default: promptsRoute } = await import('@/pages/api/sites/[id]/growth/prompts');
const { default: listingsRoute } = await import('@/pages/api/sites/[id]/growth/listings');

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

describe('search growth analysis', () => {
  it('puts positions into ranking bands', () => {
    expect([1, 3.4, 3.6, 10, 11, 20.4, 30, 70, 0].map(search.bucketFor)).toEqual(['1-3', '1-3', '4-10', '4-10', '11-20', '11-20', '21-50', '51+', null]);
  });

  it('starts brand terms from the name and domain, skipping store hosts', () => {
    expect(search.defaultBrandTerms({ name: 'Widgets Flow', domain: 'widgetsflow.com' })).toEqual(['widgets flow', 'widgetsflow']);
    expect(search.defaultBrandTerms({ name: 'Distract', domain: 'chromewebstore.google.com/detail/distract/x' })).toEqual(['distract']);
  });

  it('reads competitors as Name | domain', () => {
    expect(search.parseCompetitors('Plausible | https://www.plausible.io/\nFathom\nplausible')).toEqual([
      { name: 'Plausible', domain: 'plausible.io' },
      { name: 'Fathom', domain: null },
    ]);
  });

  it('splits branded and non-branded clicks, spacing and dashes ignored', () => {
    const terms = ['widgetsflow'];
    const out = search.brandSplit(
      [
        { query: 'widgets flow pricing', clicks: 5, impressions: 50 },
        { query: 'widgetsflow', clicks: 10, impressions: 20 },
        { query: 'free website widgets', clicks: 3, impressions: 400 },
      ],
      terms
    );
    expect(out.branded).toEqual({ clicks: 15, impressions: 70, queries: 2 });
    expect(out.nonBranded).toEqual({ clicks: 3, impressions: 400, queries: 1 });
  });

  it('counts keywords per band per week, weighting position by impressions', () => {
    const rows = [
      { week: '2026-11-30', query: 'a', impressions: 10, position: 2 },
      { week: '2026-11-30', query: 'a', impressions: 30, position: 6 },
      { week: '2026-11-30', query: 'b', impressions: 5, position: 15 },
      { week: '2026-12-07', query: 'a', impressions: 10, position: 3 },
      { week: '2026-12-07', query: 'c', impressions: 0, position: 1 },
    ];
    const dist = search.rankingDistribution(rows);
    expect(dist).toEqual([
      { week: '2026-11-30', '1-3': 0, '4-10': 1, '11-20': 1, '21-50': 0, '51+': 0, total: 2 },
      { week: '2026-12-07', '1-3': 1, '4-10': 0, '11-20': 0, '21-50': 0, '51+': 0, total: 1 },
    ]);
  });

  it('finds decaying and growing pages', () => {
    const cur = search.aggregate([
      { page: '/a', clicks: 2, impressions: 100, position: 9 },
      { page: '/b', clicks: 20, impressions: 900, position: 5 },
      { page: '/c', clicks: 0, impressions: 50, position: 30 },
    ]);
    const prev = search.aggregate([
      { page: '/a', clicks: 10, impressions: 120, position: 6 },
      { page: '/b', clicks: 8, impressions: 500, position: 7 },
      { page: '/c', clicks: 0, impressions: 300, position: 25 },
    ]);
    const { decaying, growing } = search.pageChanges(cur, prev);
    expect(decaying.map((r) => r.page)).toEqual(['/a', '/c']);
    expect(growing.map((r) => r.page)).toEqual(['/b']);
  });

  it('flags a keyword split between two pages', () => {
    const out = search.cannibalization([
      { query: 'seo widget', page: '/x', impressions: 60, clicks: 1, position: 12 },
      { query: 'seo widget', page: '/y', impressions: 40, clicks: 0, position: 18 },
      { query: 'seo widget', page: '/z', impressions: 2, clicks: 0, position: 50 },
      { query: 'solo', page: '/x', impressions: 500, clicks: 9, position: 3 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].pages.map((p) => [p.page, p.share])).toEqual([['/x', 59], ['/y', 39]]);
  });

  it('ranks pages by impressions from keywords in positions 4-20', () => {
    const out = search.strikingPages([
      { query: 'a', page: '/x', impressions: 100, position: 8 },
      { query: 'b', page: '/x', impressions: 50, position: 12 },
      { query: 'c', page: '/y', impressions: 400, position: 2 },
      { query: 'd', page: '/y', impressions: 30, position: 25 },
    ]);
    expect(out).toEqual([expect.objectContaining({ page: '/x', impressions: 150, keywords: 2 })]);
  });

  it('measures a site before and after a Google update', () => {
    const totals = [];
    for (let i = 0; i < 60; i++) {
      const date = addDays('2026-10-01', i);
      const after = date > '2026-10-24';
      totals.push({ date, clicks: after ? 5 : 10, impressions: after ? 300 : 400, position: after ? 12 : 10 });
    }
    const impact = search.updateImpact(totals, { begins_at: '2026-10-20T16:00:00+00:00', ends_at: '2026-10-24T10:00:00+00:00' });
    expect(impact).toMatchObject({ status: 'ok', clicks_pct: -50, impressions_pct: -25, position_change: 2 });
    expect(search.impactVerdict(impact)).toBe('hit');
    expect(search.updateImpact(totals, { begins_at: '2026-11-28T00:00:00Z', ends_at: null }).status).toBe('no_data');
    const base = { status: 'ok', before: { clicks_per_day: 4 } };
    expect(search.impactVerdict({ ...base, clicks_pct: -67, impressions_pct: 22 })).toBe('mixed');
    expect(search.impactVerdict({ ...base, clicks_pct: -6, impressions_pct: 39 })).toBe('gain');
    expect(search.impactVerdict({ ...base, clicks_pct: 5, impressions_pct: -10 })).toBe('steady');
    // Under 100 impressions a day on both sides, neither number means anything.
    const small = { status: 'ok', clicks_pct: 100, impressions_pct: 60 };
    expect(search.impactVerdict({ ...small, before: { clicks_per_day: 0.1, impressions_per_day: 60 }, after: { impressions_per_day: 96 } })).toBe(null);
    expect(search.impactVerdict({ ...small, before: { clicks_per_day: 0.1, impressions_per_day: 80 }, after: { impressions_per_day: 128 } })).toBe('gain');
    // Under two clicks a day, clicks are noise and only impressions decide.
    expect(search.impactVerdict({ status: 'ok', before: { clicks_per_day: 1 }, clicks_pct: -75, impressions_pct: 51 })).toBe('gain');
  });

  it('names update kinds', () => {
    expect(search.classifyUpdate('December 2026 core update', 'Ranking')).toBe('core');
    expect(search.classifyUpdate('August 2026 spam update', 'Ranking')).toBe('spam');
    expect(search.classifyUpdate('Serving was experiencing an issue', 'Serving')).toBe('incident');
  });
});

describe('Google Search Status feed', () => {
  it('keeps ranking updates and drops serving incidents', () => {
    const out = sync.parseIncidents([
      { id: 'a', begin: '2026-11-24T15:02:00+00:00', end: null, external_desc: 'December 2026 core update', service_name: 'Ranking', uri: 'incidents/a' },
      { id: 'b', begin: '2026-02-25T03:55:00+00:00', end: '2026-02-25T04:10:00+00:00', external_desc: 'Serving was experiencing an issue', service_name: 'Serving' },
    ]);
    expect(out).toEqual([
      { id: 'a', title: 'December 2026 core update', kind: 'core', begins_at: '2026-11-24T15:02:00+00:00', ends_at: null, url: 'https://status.search.google.com/incidents/a' },
    ]);
  });
});

describe('site checks', () => {
  const robots = `
User-agent: *
Disallow: /admin
Allow: /

User-agent: GPTBot
User-agent: CCBot
Disallow: /

User-agent: PerplexityBot
Disallow: /private/
Content-Signal: search=yes, ai-train=no
Sitemap: https://example.com/sitemap.xml
`;

  it('applies the most specific user-agent group and the longest rule', () => {
    const parsed = checks.parseRobots(robots);
    expect(checks.robotsAllows(parsed, 'GPTBot', '/')).toEqual({ allowed: false, explicit: true });
    expect(checks.robotsAllows(parsed, 'OAI-SearchBot', '/')).toEqual({ allowed: true, explicit: false });
    expect(checks.robotsAllows(parsed, 'Googlebot', '/admin/x').allowed).toBe(false);
    expect(checks.robotsAllows(parsed, 'PerplexityBot', '/private/a').allowed).toBe(false);
    expect(checks.robotsAllows(parsed, 'PerplexityBot', '/').allowed).toBe(true);
    expect(checks.robotsAllows(checks.parseRobots('User-agent: *\nDisallow: /*.pdf$'), 'Googlebot', '/a.pdf').allowed).toBe(false);
  });

  it('reports crawler access, sitemaps and content signals', () => {
    const out = checks.crawlerAccess(robots);
    expect(out.sitemaps).toEqual(['https://example.com/sitemap.xml']);
    expect(out.signals).toEqual(['search=yes, ai-train=no']);
    const byToken = Object.fromEntries(out.crawlers.map((c) => [c.token, c.allowed]));
    expect(byToken).toMatchObject({ GPTBot: false, CCBot: false, 'OAI-SearchBot': true, Googlebot: true, PerplexityBot: true });
  });

  it('reads sitemaps and sitemap indexes', () => {
    expect(checks.parseSitemap('<urlset><url><loc>https://a.com/</loc></url><url><loc> https://a.com/b?x=1&amp;y=2 </loc></url></urlset>')).toEqual({
      isIndex: false,
      urls: ['https://a.com/', 'https://a.com/b?x=1&y=2'],
      children: [],
    });
    expect(checks.parseSitemap('<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap></sitemapindex>').children).toEqual(['https://a.com/s1.xml']);
  });

  it('inspects a page for title, canonical, schema and noindex', () => {
    const html = `<html lang="en"><head><title>Widgets &amp; more</title>
      <meta name="description" content="Free widgets.">
      <link rel="canonical" href="https://a.com/">
      <meta property="og:image" content="x.png">
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization"},{"@type":["WebSite"]},{"@type":"SoftwareApplication","offers":{"@type":"Offer"}}]}</script>
      <script type="application/ld+json">{bad json</script>
      </head><body><h1>Hi</h1></body></html>`;
    const p = checks.inspectPage(html);
    expect(p).toMatchObject({ title: 'Widgets & more', description: 'Free widgets.', canonical: 'https://a.com/', lang: 'en', h1: 1, noindex: false, og_image: true, schema_errors: 1 });
    expect(p.schema_types).toEqual(['Organization', 'WebSite', 'SoftwareApplication', 'Offer']);
    expect(checks.inspectPage('<meta name="robots" content="noindex, nofollow">').noindex).toBe(true);
  });

  it('turns a check into findings, worst first', () => {
    const access = checks.crawlerAccess('User-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /');
    const findings = checks.findingsFor({
      robots: { status: 200, ...access },
      sitemap: null,
      home: { status: 200, page: checks.inspectPage('<title>x</title><h1>a</h1>') },
      llms: { found: false },
      speed: { performance: 0.42 },
    });
    expect(findings[0].level).toBe('fail');
    expect(findings.map((f) => f.text).join(' ')).toContain('blocks OAI-SearchBot');
    expect(findings.some((f) => f.text.includes('Training-only crawlers blocked: GPTBot'))).toBe(true);
    expect(findings.some((f) => f.area === 'Speed' && f.level === 'fail')).toBe(true);
  });

  it('reads PageSpeed scores and real-user vitals', () => {
    const out = checks.parsePageSpeed({
      lighthouseResult: { categories: { performance: { score: 0.91 }, seo: { score: 1 } }, audits: { 'largest-contentful-paint': { numericValue: 1800 } } },
      originLoadingExperience: { overall_category: 'FAST', metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2100 }, INTERACTION_TO_NEXT_PAINT: { percentile: 120 }, CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 5 } } },
    });
    expect(out).toMatchObject({ performance: 0.91, seo: 1, field_source: 'origin', field: { lcp_ms: 2100, inp_ms: 120, cls: 0.05 }, lab: { lcp_ms: 1800 } });
  });
});

describe('index coverage', () => {
  it('reads an inspection and groups the reason', () => {
    const r = index.parseInspection({ inspectionResult: { indexStatusResult: { verdict: 'NEUTRAL', coverageState: 'Crawled - currently not indexed', lastCrawlTime: '2026-12-01T00:00:00Z' } } });
    expect(r).toMatchObject({ verdict: 'NEUTRAL', coverage_state: 'Crawled - currently not indexed' });
    expect(index.indexGroup({ ...r, inspected_at: 'x' })).toBe('crawled_not_indexed');
    expect(index.indexGroup({ verdict: 'PASS', inspected_at: 'x' })).toBe('indexed');
    expect(index.indexGroup({ coverage_state: 'Discovered - currently not indexed', inspected_at: 'x' })).toBe('discovered_not_indexed');
    expect(index.indexGroup({ coverage_state: 'URL is unknown to Google', inspected_at: 'x' })).toBe('unknown');
    expect(index.indexGroup({})).toBe('pending');
  });

  it('keeps the URL list in step with the sitemap and inspects the due ones first', async () => {
    client = createTestDb();
    const { siteId } = await seedUserAndSite(client, { domain: 'a.com' });
    await index.refreshIndexUrls(client, siteId, ['https://a.com/', 'https://a.com/b'], ['https://a.com/c']);
    let rows = await client.prepare('SELECT url, in_sitemap FROM index_status WHERE site_id = ? ORDER BY url').all(siteId);
    expect(rows).toEqual([{ url: 'https://a.com/', in_sitemap: 1 }, { url: 'https://a.com/b', in_sitemap: 1 }, { url: 'https://a.com/c', in_sitemap: 0 }]);
    await index.refreshIndexUrls(client, siteId, ['https://a.com/'], []);
    rows = await client.prepare('SELECT url FROM index_status WHERE site_id = ?').all(siteId);
    expect(rows.map((r) => r.url)).toEqual(['https://a.com/']);
    expect(await index.dueUrls(client, siteId, 10)).toEqual([{ url: 'https://a.com/' }]);
  });
});

describe('links and listings', () => {
  it('counts referring domains and the share of deep links', () => {
    const out = links.linkStats([
      { source_url: 'https://x.com/a', target_url: 'https://me.com/', source_domain: 'x.com', first_seen_at: '2026-12-01' },
      { source_url: 'https://x.com/b', target_url: 'https://me.com/pricing', source_domain: 'x.com', first_seen_at: '2026-11-01' },
      { source_url: 'https://y.org/', target_url: 'https://me.com/blog/post', source_domain: 'y.org', first_seen_at: '2026-12-05' },
    ]);
    expect(out).toMatchObject({ backlinks: 3, referring_domains: 2, linked_pages: 3, deep_link_pct: 67 });
    expect(out.domains[0]).toEqual({ domain: 'x.com', links: 2, first_seen_at: '2026-11-01' });
  });

  it('finds a followed link on a listing page over a nofollow one', () => {
    const html = '<a rel="nofollow ugc" href="https://me.com/?ref=ph">Site</a> <a href="https://www.me.com/">Again</a>';
    expect(links.listingLink(html, ['me.com'])).toEqual({ has_link: true, nofollow: false, mentioned: false });
    expect(links.listingLink('<a rel="sponsored" href="https://me.com">x</a>', ['me.com']).nofollow).toBe(true);
    expect(links.listingLink('<p>Try me.com today</p>', ['me.com'])).toEqual({ has_link: false, nofollow: null, mentioned: true });
  });
});

describe('AI answers', () => {
  const ctx = {
    brandTerms: ['widgetsflow'],
    identifiers: [{ type: 'host', value: 'widgetsflow.com' }],
    competitors: [{ name: 'Elfsight', domain: 'elfsight.com' }, { name: 'Common Ninja', domain: null }],
  };

  it('scores a mention, a citation and the place among brands', () => {
    const out = ai.analyzeAnswer(
      {
        text: 'Popular picks: Elfsight, then Widgetsflow for free embeds. Common Ninja is another.',
        citations: [{ url: 'https://www.widgetsflow.com/widgets/faq', title: 'FAQ' }, { url: 'https://elfsight.com/', title: 'Elfsight' }],
      },
      ctx
    );
    expect(out).toMatchObject({ mentioned: true, cited: true, rank: 2, competitors: ['Elfsight', 'Common Ninja'] });
    expect(out.citations.map((c) => c.domain)).toEqual(['widgetsflow.com', 'elfsight.com']);
  });

  it('does not match a brand inside another word, and reads Gemini redirect citations by title', () => {
    const out = ai.analyzeAnswer(
      { text: 'Try mywidgetsflowers for bouquets.', citations: [{ url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'widgetsflow.com' }] },
      ctx
    );
    // Cited without being named in the text: it counts, but has no place among named brands.
    expect(out).toMatchObject({ mentioned: true, cited: true, rank: null });
    expect(out.citations[0].domain).toBe('widgetsflow.com');
    const none = ai.analyzeAnswer({ text: 'Try mywidgetsflowers.', citations: [] }, ctx);
    expect(none).toMatchObject({ mentioned: false, cited: false, rank: null });
  });

  it('counts a store listing citation for an extension', () => {
    const ids = ai.identifiersFor({ kind: 'extension', domain: 'chromewebstore.google.com/detail/distract/moeig' }, ['moeigibfnnfbflpaodpmgigndfkkgbjo', '6818551041']);
    expect(ids).toEqual([{ type: 'url', value: 'moeigibfnnfbflpaodpmgigndfkkgbjo' }, { type: 'url', value: '6818551041' }]);
    const out = ai.analyzeAnswer({ text: 'Distract blocks feeds.', citations: [{ url: 'https://apps.apple.com/us/app/distract/id6818551041' }] }, { brandTerms: ['distract'], identifiers: ids, competitors: [] });
    expect(out).toMatchObject({ mentioned: true, cited: true });
  });

  it('summarizes share of voice and the sites cited in your place', () => {
    const out = ai.summarizeAnswers(
      [
        { engine: 'chatgpt', mentioned: 1, cited: 0, rank: 2, competitors: ['Elfsight'], citations: [{ domain: 'g2.com' }, { domain: 'widgetsflow.com' }] },
        { engine: 'chatgpt', mentioned: 0, cited: 0, rank: null, competitors: ['Elfsight'], citations: [{ domain: 'g2.com' }, { domain: 'reddit.com' }] },
        { engine: 'claude', mentioned: 1, cited: 1, rank: 1, competitors: [], citations: [] },
        { engine: 'gemini', error: 'boom' },
      ],
      { ownDomains: ['widgetsflow.com'] }
    );
    expect(out).toMatchObject({ answers: 3, mention_rate: 67, citation_rate: 33 });
    expect(out.engines.find((e) => e.engine === 'chatgpt')).toMatchObject({ answers: 2, mention_rate: 50, avg_rank: 2 });
    expect(out.top_sources).toEqual([{ domain: 'g2.com', answers: 2 }, { domain: 'reddit.com', answers: 1 }]);
    expect(out.competitors).toEqual([{ name: 'Elfsight', answers: 2 }]);
  });

  it('suggests prompts from longer non-branded keywords', () => {
    const out = ai.suggestPrompts(
      [{ query: 'widgetsflow login' }, { query: 'faq' }, { query: 'free faq widget for website' }, { query: 'testimonial widget free' }],
      { brandCheck: (q) => q.includes('widgetsflow'), existing: ['testimonial widget free'] }
    );
    expect(out).toEqual(['free faq widget for website']);
  });
});

describe('digest', () => {
  it('leads with the bad news', () => {
    const out = buildDigest({
      search: {
        linked: true,
        brand: { previous: { nonBranded: { clicks: 50 } }, current: { nonBranded: { clicks: 30 } }, non_branded_clicks_pct: -40 },
        keywords: { page1: 12, page1_prev: 10 },
        updates: [{ title: 'December 2026 core update', ends_at: null }],
        pages: { decaying: [] },
        cannibalization: [],
      },
      index: null,
      checks: null,
      ai: { referrals: { sessions: 4, previous_sessions: 1 }, summary: { answers: 0, top_sources: [] } },
      links: { bing: { new_domains: [] }, referrers: [], listings: [] },
    });
    expect(out[0]).toMatchObject({ tone: 'bad', section: 'search' });
    expect(out.map((d) => d.text)).toEqual(
      expect.arrayContaining(['12 keywords on page one (was 10).', 'December 2026 core update is rolling out. Expect movement until it ends.', '4 visits from AI assistants in 28 days (was 1).'])
    );
  });
});

describe('Growth API', () => {
  let site;
  beforeEach(async () => {
    client = createTestDb();
    const seeded = await seedUserAndSite(client, { domain: 'widgetsflow.com' });
    site = seeded;
    authUser = { userId: seeded.userId };
    await client.prepare("UPDATE sites SET name = 'Widgetsflow' WHERE id = ?").run(seeded.siteId);
  });

  async function call(route, opts) {
    const { req, res } = mockReqRes({ ...opts, query: { id: String(site.siteId), ...(opts.query || {}) } });
    await route(req, res);
    return res;
  }

  it('returns a report with Search Console analysis, update impact and a digest', async () => {
    const db = client;
    await db.prepare("INSERT INTO gsc_site_links (site_id, gsc_property) VALUES (?, 'sc-domain:widgetsflow.com')").run(site.siteId);
    await db.prepare("INSERT INTO search_updates (id, title, kind, begins_at, ends_at, url) VALUES ('u1', 'November 2026 core update', 'core', '2026-11-10T18:06:00Z', '2026-11-24T14:03:00Z', 'https://status.search.google.com/x')").run();
    for (let i = 0; i < 70; i++) {
      const date = addDays('2026-10-02', i);
      await db.prepare('INSERT INTO gsc_daily_totals (site_id, date, clicks, impressions, ctr, position) VALUES (?, ?, ?, ?, 0, ?)').run(site.siteId, date, i < 50 ? 4 : 6, 500, 9);
      await db.prepare("INSERT INTO gsc_daily (site_id, date, query, page, clicks, impressions, ctr, position) VALUES (?, ?, 'widgetsflow', '', 1, 10, 0, 1.2)").run(site.siteId, date);
      await db.prepare("INSERT INTO gsc_daily (site_id, date, query, page, clicks, impressions, ctr, position) VALUES (?, ?, 'free faq widget', '', ?, 40, 0, ?)").run(site.siteId, date, i < 42 ? 0 : 1, i < 42 ? 14 : 8);
    }
    const res = await call(growthRoute, { method: 'GET' });
    expect(res.statusCode).toBe(200);
    const s = res.body.search;
    expect(s.window.current.to).toBe('2026-12-10');
    expect(s.brand.terms).toEqual(['widgetsflow']);
    expect(s.brand.current.nonBranded.clicks).toBe(28);
    expect(s.brand.previous.nonBranded.clicks).toBe(0);
    expect(s.keywords).toMatchObject({ page1: 2, page1_prev: 1 });
    expect(s.updates[0]).toMatchObject({ title: 'November 2026 core update', verdict: 'gain' });
    expect(s.distribution.length).toBeGreaterThan(5);
    expect(res.body.digest.some((d) => d.text.includes('keywords on page one'))).toBe(true);
    expect(res.body.ai.suggestions).toEqual(['free faq widget']);
    expect(res.body.links.listing_suggestions[0].name).toBe('Product Hunt');
  });

  it('saves brand terms and competitors', async () => {
    const res = await call(growthRoute, { method: 'PUT', body: { brand_terms: 'Widgetsflow, widgets flow, wf', competitors: 'Elfsight | elfsight.com\nCommon Ninja' } });
    expect(res.body).toMatchObject({ ok: true, brand_terms: 'widgetsflow, widgets flow', competitors: 'Elfsight | elfsight.com\nCommon Ninja' });
  });

  it('adds prompts once each, within the limit, and refuses to run without an engine', async () => {
    let res = await call(promptsRoute, { method: 'POST', body: { prompts: ['best free faq widget', 'best free faq widget', 'x'] } });
    expect(res.body.added).toBe(1);
    res = await call(promptsRoute, { method: 'POST', body: { prompts: ['Best free FAQ widget'] } });
    expect(res.body.added).toBe(0);
    const id = (await client.prepare('SELECT id FROM ai_prompts').get()).id;
    res = await call(promptsRoute, { method: 'POST', body: { id, run: true } });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/Connect at least one AI engine/);
    res = await call(promptsRoute, { method: 'DELETE', query: { promptId: String(id) } });
    expect((await client.prepare('SELECT COUNT(*) AS n FROM ai_prompts').get()).n).toBe(0);
  });

  it('adds, updates and removes listings, and rejects bad links', async () => {
    let res = await call(listingsRoute, { method: 'POST', body: { name: 'Product Hunt', url: 'producthunt.com/products/widgetsflow' } });
    expect(res.body.ok).toBe(true);
    const row = await client.prepare('SELECT * FROM listings').get();
    expect(row).toMatchObject({ name: 'Product Hunt', url: 'https://producthunt.com/products/widgetsflow', status: 'submitted' });
    res = await call(listingsRoute, { method: 'POST', body: { name: 'Bad', url: 'javascript:alert(1)' } });
    expect(res.statusCode).toBe(400);
    res = await call(listingsRoute, { method: 'PUT', body: { id: row.id, status: 'live' } });
    expect((await client.prepare('SELECT status FROM listings').get()).status).toBe('live');
    res = await call(listingsRoute, { method: 'DELETE', query: { listingId: String(row.id) } });
    expect((await client.prepare('SELECT COUNT(*) AS n FROM listings').get()).n).toBe(0);
  });

  it('keeps other users out', async () => {
    authUser = { userId: 999 };
    const res = await call(growthRoute, { method: 'GET' });
    expect(res.statusCode).toBe(404);
  });
});
