/**
 * The Growth tab's data: search growth (Google updates, rankings, branded vs
 * non-branded, decaying pages, cannibalization), index coverage, technical and
 * AI-readiness checks, AI answers and AI referrals, links and listings, and a
 * short "what changed" summary on top.
 */
import { aiAssistantSummary, trafficWindows, buildFilter } from './agent-data';
import { wantsExcludeInternal } from './session-filters';
import { channelSql } from './channels';
import {
  brandSplit,
  rankingDistribution,
  aggregate,
  pageChanges,
  cannibalization,
  strikingPages,
  updateImpact,
  impactVerdict,
  isBranded,
  bucketFor,
} from './growth-search';
import { indexGroup, INDEX_GROUPS } from './growth-index';
import { linkStats, SUGGESTED_LISTINGS } from './growth-links';
import { summarizeAnswers, suggestPrompts, ENGINES, ENGINE_KEYS, connectedEngines, getGrowthKeys, hostOf, MAX_PROMPTS } from './ai-visibility';
import { getGrowthSettings } from './growth-sync';
import { isAccountHostPage, accountOnlyQueries, withoutAccountPages } from './search-hosts';

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const signedPct = (n) => (n == null ? 'n/a' : `${n > 0 ? '+' : ''}${n}%`);
const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : a ? null : 0);
const parseJson = (s, fallback) => {
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
};

// ───── search ─────

async function searchSection(db, site, settings) {
  const link = await db.prepare('SELECT gsc_property, last_sync_at FROM gsc_site_links WHERE site_id = ?').get(site.id);
  if (!link) return { linked: false };
  const anchorRow = await db.prepare('SELECT MAX(date) AS d FROM gsc_daily_totals WHERE site_id = ?').get(site.id);
  if (!anchorRow?.d) return { linked: true, empty: true };
  const to = anchorRow.d;
  const cur = { from: addDays(to, -27), to };
  const prev = { from: addDays(to, -55), to: addDays(to, -28) };

  // Sign-in pages on their own subdomain (see search-hosts.js) are left out of everything below.
  const allPairs = await db
    .prepare('SELECT query, page, clicks, impressions, position, end_date FROM gsc_query_pages WHERE site_id = ?')
    .all(site.id);
  const pairs = allPairs.filter((r) => !isAccountHostPage(r.page));
  const accountQueries = accountOnlyQueries(allPairs);
  const accountRows = (
    await db
      .prepare(
        `SELECT date, page, clicks, impressions, position FROM gsc_daily_pages
         WHERE site_id = ? AND (page LIKE '%://clerk.%' OR page LIKE '%://accounts.%' OR page LIKE '%://auth.%' OR page LIKE '%://login.%' OR page LIKE '%://sso.%')`
      )
      .all(site.id)
  ).filter((r) => isAccountHostPage(r.page));

  const totals = withoutAccountPages(
    await db
      .prepare('SELECT date, clicks, impressions, position FROM gsc_daily_totals WHERE site_id = ? ORDER BY date ASC')
      .all(site.id),
    accountRows
  );
  const sumWin = (w) => {
    const rows = totals.filter((r) => r.date >= w.from && r.date <= w.to);
    const clicks = rows.reduce((s, r) => s + r.clicks, 0);
    const impressions = rows.reduce((s, r) => s + r.impressions, 0);
    const weighted = rows.reduce((s, r) => s + r.position * r.impressions, 0);
    return { clicks, impressions, position: impressions ? Math.round((weighted / impressions) * 10) / 10 : null };
  };

  const queryRows = async (w) =>
    (await db
      .prepare(
        `SELECT query, SUM(clicks) AS clicks, SUM(impressions) AS impressions,
                CASE WHEN SUM(impressions) > 0 THEN SUM(position * impressions) / SUM(impressions) ELSE 0 END AS position
         FROM gsc_daily WHERE site_id = ? AND date BETWEEN ? AND ? GROUP BY query`
      )
      .all(site.id, w.from, w.to)).filter((r) => !accountQueries.has(r.query));
  const qCur = await queryRows(cur);
  const qPrev = await queryRows(prev);
  const brandCur = brandSplit(qCur, settings.brandTerms);
  const brandPrev = brandSplit(qPrev, settings.brandTerms);
  const countIn = (rows, max) => rows.filter((r) => r.impressions > 0 && r.position > 0 && r.position <= max).length;

  const weekly = await db
    .prepare(
      `SELECT date(date, '-6 days', 'weekday 1') AS week, query, SUM(impressions) AS impressions,
              CASE WHEN SUM(impressions) > 0 THEN SUM(position * impressions) / SUM(impressions) ELSE 0 END AS position
       FROM gsc_daily WHERE site_id = ? AND date >= ? GROUP BY week, query`
    )
    .all(site.id, addDays(to, -83));
  const distribution = rankingDistribution(weekly.filter((r) => !accountQueries.has(r.query)));

  const pagesIn = async (w) =>
    (await db
      .prepare('SELECT page, clicks, impressions, position FROM gsc_daily_pages WHERE site_id = ? AND date BETWEEN ? AND ?')
      .all(site.id, w.from, w.to)).filter((r) => !isAccountHostPage(r.page));
  const changes = pageChanges(aggregate(await pagesIn(cur)), aggregate(await pagesIn(prev)));

  const updates = await db
    .prepare(`SELECT * FROM search_updates WHERE kind != 'incident' AND begins_at >= ? ORDER BY begins_at DESC`)
    .all(addDays(to, -480));
  const withImpact = updates.map((u) => {
    const impact = updateImpact(totals, u);
    return { ...u, impact, verdict: impactVerdict(impact) };
  });

  const nonBranded = qCur
    .filter((r) => !isBranded(r.query, settings.brandTerms))
    .sort((a, b) => b.impressions - a.impressions);

  return {
    linked: true,
    property: link.gsc_property,
    account_impressions_left_out: accountRows.filter((r) => r.date >= cur.from && r.date <= cur.to).reduce((n, r) => n + (r.impressions || 0), 0),
    window: { current: cur, previous: prev },
    totals: { current: sumWin(cur), previous: sumWin(prev) },
    brand: {
      terms: settings.brandTerms,
      current: brandCur,
      previous: brandPrev,
      non_branded_clicks_pct: pct(brandCur.nonBranded.clicks, brandPrev.nonBranded.clicks),
    },
    keywords: {
      page1: countIn(qCur, 10.5),
      page1_prev: countIn(qPrev, 10.5),
      top3: countIn(qCur, 3.5),
      top3_prev: countIn(qPrev, 3.5),
      ranking: qCur.filter((r) => r.impressions > 0).length,
      ranking_prev: qPrev.filter((r) => r.impressions > 0).length,
    },
    distribution,
    series: totals.filter((r) => r.date >= addDays(to, -480)),
    updates: withImpact,
    pages: { decaying: changes.decaying.slice(0, 10), growing: changes.growing.slice(0, 10) },
    cannibalization: cannibalization(pairs).slice(0, 10),
    striking: strikingPages(pairs, { limit: 8 }),
    pairs_through: pairs[0]?.end_date || null,
    top_non_branded: nonBranded.slice(0, 15).map((r) => ({ ...r, band: bucketFor(r.position) })),
  };
}

// ───── index coverage ─────

async function indexSection(db, site) {
  const rows = (await db
    .prepare('SELECT url, in_sitemap, verdict, coverage_state, robots_state, fetch_state, google_canonical, last_crawl_at, inspected_at, error FROM index_status WHERE site_id = ?')
    .all(site.id)).filter((r) => !isAccountHostPage(r.url));
  if (!rows.length) return { total: 0 };
  const groups = {};
  const problems = [];
  for (const r of rows) {
    const g = indexGroup(r);
    groups[g] = (groups[g] || 0) + 1;
    if (g !== 'indexed' && g !== 'pending') problems.push({ ...r, group: g, label: INDEX_GROUPS[g].label });
  }
  const inspected = rows.filter((r) => r.inspected_at).length;
  return {
    total: rows.length,
    inspected,
    indexed: groups.indexed || 0,
    in_sitemap: rows.filter((r) => r.in_sitemap).length,
    not_in_sitemap_with_impressions: rows.filter((r) => !r.in_sitemap).length,
    groups: Object.entries(groups).map(([key, count]) => ({ key, count, ...INDEX_GROUPS[key] })),
    problems: problems.sort((a, b) => b.in_sitemap - a.in_sitemap).slice(0, 60),
    last_inspected_at: rows.reduce((m, r) => (r.inspected_at && r.inspected_at > m ? r.inspected_at : m), ''),
  };
}

// ───── checks ─────

async function checksSection(db, site) {
  const rows = await db.prepare('SELECT date, data FROM site_checks WHERE site_id = ? ORDER BY date DESC LIMIT 2').all(site.id);
  if (!rows.length) return null;
  const latest = parseJson(rows[0].data, {});
  return { date: rows[0].date, ...latest };
}

// ───── AI ─────

async function aiSection(db, site, keys, settings, searchData) {
  const { current, previous } = trafficWindows(28);
  const f = buildFilter(wantsExcludeInternal({}, site.id));
  const referrals = await aiAssistantSummary(db, site.id, current, previous, { limit: 10, f });

  const prompts = await db.prepare('SELECT id, prompt, active, created_at FROM ai_prompts WHERE site_id = ? ORDER BY id').all(site.id);
  const latestRows = await db
    .prepare(
      `SELECT a.* FROM ai_answers a
       JOIN (SELECT prompt_id, engine, MAX(date) AS date FROM ai_answers WHERE site_id = ? GROUP BY prompt_id, engine) m
         ON m.prompt_id = a.prompt_id AND m.engine = a.engine AND m.date = a.date
       WHERE a.site_id = ?`
    )
    .all(site.id, site.id);
  const latest = latestRows.map((a) => ({ ...a, competitors: parseJson(a.competitors, []), citations: parseJson(a.citations, []) }));
  const active = new Set(prompts.filter((p) => p.active).map((p) => p.id));
  const ownDomains = [hostOf(/^https?:/.test(site.domain) ? site.domain : `https://${site.domain}`)];
  const summary = summarizeAnswers(latest.filter((a) => active.has(a.prompt_id)), { ownDomains });

  const trend = await db
    .prepare(
      `SELECT date(date, '-6 days', 'weekday 1') AS week, COUNT(*) AS answers, SUM(mentioned) AS mentioned, SUM(cited) AS cited
       FROM ai_answers WHERE site_id = ? AND error IS NULL AND date >= date('now', '-120 days') GROUP BY week ORDER BY week`
    )
    .all(site.id);

  const byPrompt = prompts.map((p) => ({
    ...p,
    answers: latest
      .filter((a) => a.prompt_id === p.id)
      .map((a) => ({ engine: a.engine, date: a.date, mentioned: !!a.mentioned, cited: !!a.cited, rank: a.rank, competitors: a.competitors, citations: a.citations.slice(0, 8), error: a.error, answer: a.answer })),
  }));

  const suggestions = searchData?.top_non_branded
    ? suggestPrompts(searchData.top_non_branded, { brandCheck: (q) => isBranded(q, settings.brandTerms), existing: prompts.map((p) => p.prompt) })
    : [];

  return {
    referrals,
    engines: ENGINE_KEYS.map((k) => ({ key: k, label: ENGINES[k].label, connected: !!keys[ENGINES[k].keyName], cost: ENGINES[k].cost })),
    prompts: byPrompt,
    max_prompts: MAX_PROMPTS,
    summary,
    trend: trend.map((t) => ({ ...t, mention_rate: t.answers ? Math.round((t.mentioned / t.answers) * 100) : 0, citation_rate: t.answers ? Math.round((t.cited / t.answers) * 100) : 0 })),
    suggestions,
  };
}

// ───── links ─────

async function linksSection(db, site) {
  const rows = await db
    .prepare(`SELECT source_url, target_url, source_domain, anchor, first_seen_at FROM backlinks WHERE site_id = ? AND last_seen_at >= datetime('now', '-45 days')`)
    .all(site.id);
  const stats = linkStats(rows);
  const newDomains = stats.domains.filter((d) => d.first_seen_at >= addDays(new Date().toISOString().slice(0, 10), -30));
  const authority = await db.prepare('SELECT * FROM authority_daily WHERE site_id = ? ORDER BY date DESC LIMIT 30').all(site.id);
  const latest = authority[0] || null;
  const monthAgo = authority.find((a) => a.date <= addDays(latest?.date || '2000-01-01', -25)) || null;

  const { current } = trafficWindows(28);
  const f = buildFilter(wantsExcludeInternal({}, site.id));
  const channel = channelSql();
  const referrers = await db
    .prepare(
      `SELECT referrer_domain AS domain, COUNT(*) AS sessions, COUNT(DISTINCT visitor_id) AS visitors,
              (SELECT MIN(s2.started_at) FROM sessions s2 WHERE s2.site_id = sessions.site_id AND s2.referrer_domain = sessions.referrer_domain) AS first_seen
       FROM sessions WHERE site_id = ? AND started_at >= ? AND started_at < ?${f.sql}
         AND ${channel} = 'Referral' AND referrer_domain IS NOT NULL AND referrer_domain != ''
       GROUP BY referrer_domain ORDER BY sessions DESC LIMIT 25`
    )
    .all(site.id, current.from, current.endExclusive, ...f.params);

  const listings = await db.prepare('SELECT * FROM listings WHERE site_id = ? ORDER BY status = \'live\' DESC, id').all(site.id);
  const have = new Set(listings.map((l) => l.name.toLowerCase()));
  const suggestions = (SUGGESTED_LISTINGS[site.kind || 'website'] || SUGGESTED_LISTINGS.website)
    .filter(([name]) => !have.has(name.toLowerCase()))
    .map(([name, url]) => ({ name, url }));

  return {
    bing: {
      backlinks: stats.backlinks,
      referring_domains: stats.referring_domains,
      linked_pages: stats.linked_pages,
      deep_link_pct: stats.deep_link_pct,
      domains: stats.domains.slice(0, 30),
      new_domains: newDomains.slice(0, 15),
      top_targets: stats.top_targets,
    },
    authority: latest
      ? {
          date: latest.date,
          domain_rating: latest.domain_rating,
          domain_rating_prev: monthAgo?.domain_rating ?? null,
          history: authority.slice().reverse().map((a) => ({ date: a.date, domain_rating: a.domain_rating, referring_domains: a.referring_domains })),
        }
      : null,
    referrers: referrers.map((r) => ({ ...r, is_new: r.first_seen >= current.from })),
    listings,
    listing_suggestions: suggestions,
  };
}

// ───── summary ─────

/** The few things worth knowing this week, worst news first. */
export function buildDigest({ search, index, checks, ai, links }) {
  const out = [];
  const add = (tone, section, text) => out.push({ tone, section, text });
  if (search?.linked && !search.empty) {
    const nb = search.brand;
    if (nb.previous.nonBranded.clicks >= 5 && nb.non_branded_clicks_pct != null) {
      const c = nb.non_branded_clicks_pct;
      if (c <= -15) add('bad', 'search', `Non-branded search clicks fell ${Math.abs(c)}% (${nb.current.nonBranded.clicks} vs ${nb.previous.nonBranded.clicks}).`);
      else if (c >= 15) add('good', 'search', `Non-branded search clicks grew ${c}% (${nb.current.nonBranded.clicks} vs ${nb.previous.nonBranded.clicks}).`);
    }
    const k = search.keywords;
    if (k.page1 !== k.page1_prev) add(k.page1 > k.page1_prev ? 'good' : 'bad', 'search', `${k.page1} keywords on page one (was ${k.page1_prev}).`);
    const rolling = search.updates.find((u) => !u.ends_at);
    if (rolling) add('info', 'search', `${rolling.title} is rolling out. Expect movement until it ends.`);
    for (const u of search.updates.filter((x) => x.verdict === 'hit').slice(0, 2)) {
      add('bad', 'search', `${u.title}: clicks ${signedPct(u.impact.clicks_pct)}, impressions ${signedPct(u.impact.impressions_pct)} after it.`);
    }
    if (search.pages.decaying.length) add('bad', 'search', `${search.pages.decaying.length} page${search.pages.decaying.length === 1 ? ' is' : 's are'} losing search traffic. Top: ${search.pages.decaying[0].page}`);
    if (search.cannibalization.length) add('info', 'search', `${search.cannibalization.length} keyword${search.cannibalization.length === 1 ? ' has' : 's have'} two or more of your pages competing.`);
  }
  if (index?.total) {
    const bad = index.problems.filter((p) => p.in_sitemap).length;
    if (bad) add('bad', 'index', `${bad} sitemap page${bad === 1 ? ' is' : 's are'} not indexed.`);
  }
  for (const f of (checks?.findings || []).filter((x) => x.level === 'fail').slice(0, 3)) add('bad', 'checks', f.text);
  if (ai) {
    const r = ai.referrals;
    if (r.sessions || r.previous_sessions) {
      add(r.sessions >= r.previous_sessions ? 'good' : 'bad', 'ai', `${r.sessions} visits from AI assistants in 28 days (was ${r.previous_sessions}).`);
    }
    if (ai.summary.answers) add('info', 'ai', `AI answers name you in ${ai.summary.mention_rate}% and cite you in ${ai.summary.citation_rate}% of tracked prompts.`);
    if (ai.summary.top_sources[0]) add('info', 'ai', `The site AI cites most in your place: ${ai.summary.top_sources[0].domain}.`);
  }
  if (links?.bing.new_domains.length) add('good', 'links', `${links.bing.new_domains.length} new referring domain${links.bing.new_domains.length === 1 ? '' : 's'} this month (Bing).`);
  const newRef = links?.referrers.filter((r) => r.is_new) || [];
  if (newRef.length) add('good', 'links', `New sites sending visitors: ${newRef.slice(0, 3).map((r) => r.domain).join(', ')}.`);
  // 'mention' (named, not linked) and 'blocked' or 'error' (we could not look) say nothing was lost.
  const brokenListings = (links?.listings || []).filter((l) => l.status === 'live' && ['no_link', 'not_found'].includes(l.check_status));
  if (brokenListings.length) add('bad', 'links', `${brokenListings.length} listing${brokenListings.length === 1 ? '' : 's'} no longer link to you.`);
  const rank = { bad: 0, good: 1, info: 2 };
  return out.sort((a, b) => rank[a.tone] - rank[b.tone]);
}

export async function growthReport(db, site) {
  const keys = await getGrowthKeys();
  const settings = await getGrowthSettings(db, site);
  const isWeb = (site.kind || 'website') === 'website';
  const search = isWeb ? await searchSection(db, site, settings) : null;
  const index = isWeb ? await indexSection(db, site) : null;
  const checks = isWeb ? await checksSection(db, site) : null;
  const ai = await aiSection(db, site, keys, settings, search);
  const links = await linksSection(db, site);
  const bing = isWeb ? await db.prepare('SELECT bing_url FROM bing_site_links WHERE site_id = ?').get(site.id) : null;
  return {
    site: { id: site.id, name: site.name, domain: site.domain, kind: site.kind || 'website' },
    settings: {
      brand_terms: settings.brand_terms || '',
      competitors: settings.competitors || '',
      checks_at: settings.checks_at,
      links_at: settings.links_at,
      pairs_at: settings.pairs_at,
      last_error: settings.last_error,
    },
    sources: {
      gsc: !!search?.linked,
      bing: !!bing,
      pagespeed: !!keys.growth_pagespeed_key,
      ahrefs: !!keys.growth_ahrefs_key,
      engines: connectedEngines(keys).map((k) => ENGINES[k].label),
    },
    digest: buildDigest({ search, index, checks, ai, links }),
    search,
    index,
    checks,
    ai,
    links,
  };
}
