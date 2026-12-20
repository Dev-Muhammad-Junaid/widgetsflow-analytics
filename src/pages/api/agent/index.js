import { getDb } from '@/lib/db';
import { withAgentToken } from '@/lib/withAgentToken';
import { loadAgentSite, MAX_DAYS, MAX_LIMIT, AGENT_FILTER_KEYS } from '@/lib/agent-data';
import { listProviderStates } from '@/lib/rate-limit';

/** GET /api/agent — which site this token reads, and the endpoints it can call. */
export default withAgentToken(async function handler(req, res) {
  const db = await getDb();
  const site = await loadAgentSite(db, req.agent.siteId);
  const gsc = await db.prepare('SELECT status, last_sync_at FROM gsc_site_links WHERE site_id = ?').get(site.id);
  const bing = await db.prepare('SELECT status, last_sync_at FROM bing_site_links WHERE site_id = ?').get(site.id);
  const ga4 = await db.prepare('SELECT status, last_sync_at, property_name FROM ga4_site_links WHERE site_id = ?').get(site.id);
  const isApp = site.kind === 'ios_app' || site.kind === 'android_app';
  const app = isApp ? await db.prepare('SELECT store, app_ref, last_sync_at, status FROM app_links WHERE site_id = ?').get(site.id) : null;
  const cal = site.kind === 'cal_link' ? await db.prepare('SELECT slug, last_event_at FROM cal_links WHERE site_id = ?').get(site.id) : null;
  return res.status(200).json({
    site,
    sources: {
      tracker: true,
      google_search_console: gsc ? { linked: true, ...gsc } : { linked: false },
      bing_webmaster: bing ? { linked: true, ...bing } : { linked: false },
      google_analytics_4: ga4 ? { linked: true, ...ga4 } : { linked: false },
      ...(isApp ? { [site.kind === 'ios_app' ? 'app_store_connect' : 'google_play']: app ? { linked: true, ...app } : { linked: false } } : {}),
      ...(site.kind === 'cal_link' ? { cal_com: cal ? { linked: true, short_link: `/go/${cal.slug}`, last_event_at: cal.last_event_at } : { linked: false } } : {}),
    },
    endpoints: {
      '/api/agent/summary': `Traffic, pages, channels, AI assistants, sources, events, conversions, and compact Search Console, Bing and GA4 summaries. Params: days (1-${MAX_DAYS}, default 7) or from/to, limit (1-${MAX_LIMIT}, default 10), exclude_internal (0/1), and any session filter.`,
      '/api/agent/search': `Search Console and Bing detail: queries, pages, opportunities, winners, losers, countries, devices, crawl. Params: days (default 28), limit.`,
      ...(isApp ? { '/api/agent/app': 'App store data: installs vs previous period, re-downloads, updates, uninstalls, in-app purchases, refunds, proceeds by currency, rating, active devices, installs by country, recent reviews, crash and ANR rates (Android), daily series. Params: days (default 28), limit.' } : {}),
      ...(site.kind === 'cal_link' ? { '/api/agent/bookings': 'Cal.com bookings: short-link clicks, bookings, cancellations, click-to-booking rate, bookings by channel, recent bookings. Params: days (default 28), limit.' } : {}),
      '/api/agent/growth': 'SEO, AEO and GEO growth: what changed this week, Google ranking updates and their impact, branded vs non-branded clicks, keywords by ranking band, decaying pages, cannibalization, index coverage, technical and AI-crawler checks, AI answer mentions and citations, AI referrals, backlinks, authority and listings.',
      '/api/agent/ga4': `Google Analytics 4: totals vs previous period, channels, sources, AI-assistant sessions, top and landing pages, daily series. Params: days (default 28), limit.`,
      '/api/agent/reports': 'Research and audit reports for this product, newest first, with findings counts and new/gone since the previous report. Params: limit, source. POST (write token) saves a report: { title, markdown, date?, source?, findings?, cost_usd?, external_ref?, full? }.',
      '/api/agent/reports/<id>': 'One report: its Markdown, its findings with current status, and week-over-week. PATCH (write token) updates a report the bot wrote.',
      '/api/agent/findings': 'The fix list across all reports: open findings, most severe first. Params: status (open|fixed|ignored|all), severity, source, limit.',
      '/api/agent/findings/<id>': 'One finding and the reports that listed it. PATCH (write token) { status: open|fixed|ignored, note } to mark it.',
    },
    filters: {
      dates: 'from=YYYY-MM-DD&to=YYYY-MM-DD (or days=N); the previous period is the same length right before',
      session: AGENT_FILTER_KEYS.concat('page'),
      note: 'Session filters apply to tracker data only; Search Console, Bing and GA4 come from those platforms.',
    },
    limits: (await listProviderStates()).map(({ provider, calls, daily_cap, cooldown_until }) => ({ provider, calls_today: calls, daily_cap, cooldown_until })),
    read_only: !req.agent.scopes?.includes('write'),
    scopes: req.agent.scopes || ['read'],
  });
});
