/**
 * Search growth analysis over Search Console rows. Pure functions, so they
 * can be tested without a database; growth-report.js loads the rows.
 *
 * The windows are fixed (28 days against the 28 before), not the date picker:
 * rankings and decay need a stable window to be comparable week to week, and
 * Search Console data lags two to three days.
 */

export const BUCKETS = ['1-3', '4-10', '11-20', '21-50', '51+'];

export function bucketFor(position) {
  const p = Number(position) || 0;
  if (p <= 0) return null;
  if (p <= 3.5) return '1-3';
  if (p <= 10.5) return '4-10';
  if (p <= 20.5) return '11-20';
  if (p <= 50.5) return '21-50';
  return '51+';
}

function lower(value) {
  return String(value || '').trim().toLowerCase();
}

/** Brand terms from a comma- or line-separated list. Terms under 3 letters would match too much. */
export function parseTerms(text) {
  const out = [];
  for (const raw of String(text || '').split(/[\n,]/)) {
    const term = lower(raw);
    if (term.length >= 3 && !out.includes(term)) out.push(term);
  }
  return out;
}

/** Brand terms to start with: the product name and the domain's name. */
export function defaultBrandTerms({ name, domain } = {}) {
  const terms = [];
  const add = (t) => {
    const v = lower(t);
    if (v.length >= 3 && !terms.includes(v)) terms.push(v);
  };
  add(name);
  add(String(name || '').replace(/\s+/g, ''));
  const host = lower(domain).replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  const parts = host.split('.');
  if (parts.length >= 2 && !/^(chromewebstore|apps|play|cal)$/.test(parts[0])) add(parts.slice(0, -1).join('.'));
  return terms;
}

/** Competitors as "Name" or "Name | domain.com", one per line or comma. */
export function parseCompetitors(text) {
  const out = [];
  for (const raw of String(text || '').split(/\n|,(?![^|]*\|)/)) {
    const line = raw.trim();
    if (!line) continue;
    const [name, domain] = line.split('|').map((s) => s.trim());
    if (!name) continue;
    const host = lower(domain || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0] || null;
    if (!out.some((c) => lower(c.name) === lower(name))) out.push({ name, domain: host });
  }
  return out;
}

export function isBranded(query, terms) {
  const q = lower(query);
  if (!q) return false;
  const squashed = q.replace(/[\s\-_.]+/g, '');
  return terms.some((t) => q.includes(t) || squashed.includes(t.replace(/[\s\-_.]+/g, '')));
}

/** Clicks and impressions split into branded and non-branded queries. */
export function brandSplit(rows, terms) {
  const out = {
    branded: { clicks: 0, impressions: 0, queries: 0 },
    nonBranded: { clicks: 0, impressions: 0, queries: 0 },
  };
  for (const r of rows) {
    const side = isBranded(r.query, terms) ? out.branded : out.nonBranded;
    side.clicks += r.clicks || 0;
    side.impressions += r.impressions || 0;
    side.queries += 1;
  }
  return out;
}

/**
 * Keywords per ranking band per week, like the "organic positions" charts in
 * Ahrefs and Semrush, but from your own Search Console data. A keyword's
 * position for a week is its impression-weighted average that week.
 * rows: { week, query, impressions, position } with one row per query per day.
 */
export function rankingDistribution(rows) {
  const byWeek = new Map();
  for (const r of rows) {
    if (!r.impressions) continue;
    let week = byWeek.get(r.week);
    if (!week) byWeek.set(r.week, (week = new Map()));
    const q = week.get(r.query) || { impressions: 0, weighted: 0 };
    q.impressions += r.impressions;
    q.weighted += (r.position || 0) * r.impressions;
    week.set(r.query, q);
  }
  return [...byWeek.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([week, queries]) => {
      const counts = Object.fromEntries(BUCKETS.map((b) => [b, 0]));
      for (const q of queries.values()) {
        const b = bucketFor(q.weighted / q.impressions);
        if (b) counts[b] += 1;
      }
      return { week, ...counts, total: queries.size };
    });
}

/** Aggregate one window of rows ({key, clicks, impressions, position}) by key. */
export function aggregate(rows, key = 'page') {
  const map = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!k) continue;
    const a = map.get(k) || { [key]: k, clicks: 0, impressions: 0, weighted: 0 };
    a.clicks += r.clicks || 0;
    a.impressions += r.impressions || 0;
    a.weighted += (r.position || 0) * (r.impressions || 0);
    map.set(k, a);
  }
  for (const a of map.values()) {
    a.position = a.impressions ? a.weighted / a.impressions : null;
    delete a.weighted;
  }
  return map;
}

/**
 * Pages losing or gaining search traffic, 28 days against the 28 before.
 * A page decays when it had real traffic and lost at least 30% of clicks, or
 * (for pages without clicks yet) 40% of impressions.
 */
export function pageChanges(current, previous, { minClicks = 3, minImpressions = 100 } = {}) {
  const pages = new Set([...current.keys(), ...previous.keys()]);
  const decaying = [];
  const growing = [];
  for (const page of pages) {
    const c = current.get(page) || { clicks: 0, impressions: 0, position: null };
    const p = previous.get(page) || { clicks: 0, impressions: 0, position: null };
    const row = {
      page,
      clicks: c.clicks,
      prev_clicks: p.clicks,
      impressions: c.impressions,
      prev_impressions: p.impressions,
      position: c.position,
      prev_position: p.position,
      click_change: c.clicks - p.clicks,
      impression_change_pct: p.impressions ? Math.round(((c.impressions - p.impressions) / p.impressions) * 100) : null,
    };
    const clickDrop = p.clicks >= minClicks && c.clicks <= p.clicks * 0.7;
    const imprDrop = p.impressions >= minImpressions && c.impressions <= p.impressions * 0.6;
    const clickGain = c.clicks >= minClicks && c.clicks >= Math.max(1, p.clicks) * 1.3 && c.clicks - p.clicks >= 2;
    const imprGain = c.impressions >= minImpressions && c.impressions >= Math.max(1, p.impressions) * 1.5;
    if (clickDrop || (p.clicks < minClicks && imprDrop)) decaying.push(row);
    else if (clickGain || (c.clicks < minClicks && imprGain)) growing.push(row);
  }
  decaying.sort((a, b) => b.prev_clicks - b.clicks - (a.prev_clicks - a.clicks) || b.prev_impressions - b.impressions - (a.prev_impressions - a.impressions));
  growing.sort((a, b) => b.click_change - a.click_change || b.impressions - b.prev_impressions - (a.impressions - a.prev_impressions));
  return { decaying, growing };
}

/**
 * Keyword cannibalization: queries where two or more of your pages each take
 * a real share of the impressions, so Google keeps switching between them.
 * pairs: { query, page, clicks, impressions, position } over one window.
 */
export function cannibalization(pairs, { minImpressions = 20, minShare = 0.1 } = {}) {
  const byQuery = new Map();
  for (const r of pairs) {
    const list = byQuery.get(r.query) || [];
    list.push(r);
    byQuery.set(r.query, list);
  }
  const out = [];
  for (const [query, rows] of byQuery) {
    const total = rows.reduce((s, r) => s + (r.impressions || 0), 0);
    if (total < minImpressions) continue;
    const competing = rows
      .filter((r) => (r.impressions || 0) / total >= minShare && r.impressions >= 5)
      .sort((a, b) => b.impressions - a.impressions);
    if (competing.length < 2) continue;
    out.push({
      query,
      impressions: total,
      clicks: rows.reduce((s, r) => s + (r.clicks || 0), 0),
      pages: competing.map((r) => ({
        page: r.page,
        impressions: r.impressions,
        clicks: r.clicks,
        position: r.position,
        share: Math.round((r.impressions / total) * 100),
      })),
    });
  }
  return out.sort((a, b) => b.impressions - a.impressions);
}

/**
 * Pages with the most impressions from keywords in positions 4–20: the
 * cheapest rankings to improve, since the page already ranks near the top.
 */
export function strikingPages(pairs, { limit = 10 } = {}) {
  const byPage = new Map();
  for (const r of pairs) {
    if (!(r.position >= 3.5 && r.position <= 20.5) || !r.impressions) continue;
    const p = byPage.get(r.page) || { page: r.page, impressions: 0, clicks: 0, queries: [] };
    p.impressions += r.impressions;
    p.clicks += r.clicks || 0;
    p.queries.push({ query: r.query, impressions: r.impressions, position: r.position });
    byPage.set(r.page, p);
  }
  return [...byPage.values()]
    .map((p) => ({ ...p, keywords: p.queries.length, queries: p.queries.sort((a, b) => b.impressions - a.impressions).slice(0, 4) }))
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, limit);
}

// ───── Google ranking updates ─────

export function classifyUpdate(title, service = '') {
  const t = lower(title);
  if (!/ranking/i.test(service) && service) return 'incident';
  if (t.includes('core')) return 'core';
  if (t.includes('spam')) return 'spam';
  if (t.includes('helpful')) return 'helpful';
  if (t.includes('review')) return 'reviews';
  if (t.includes('discover')) return 'discover';
  return 'other';
}

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function windowStats(rows) {
  const days = rows.length;
  const clicks = rows.reduce((s, r) => s + (r.clicks || 0), 0);
  const impressions = rows.reduce((s, r) => s + (r.impressions || 0), 0);
  const weighted = rows.reduce((s, r) => s + (r.position || 0) * (r.impressions || 0), 0);
  return {
    days,
    clicks_per_day: days ? clicks / days : 0,
    impressions_per_day: days ? impressions / days : 0,
    position: impressions ? weighted / impressions : null,
  };
}

const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);

/**
 * How a site moved across a Google update: daily averages for the 14 days
 * before it began against the 14 days after it finished (or, while it is
 * still rolling out, the days since it began). Needs a week of data on each
 * side; otherwise null.
 * totals: [{ date, clicks, impressions, position }] sorted by date.
 */
export function updateImpact(totals, update, { windowDays = 14 } = {}) {
  if (!totals.length || !update?.begins_at) return null;
  const begin = update.begins_at.slice(0, 10);
  const end = update.ends_at ? update.ends_at.slice(0, 10) : null;
  const latest = totals[totals.length - 1].date;
  const before = totals.filter((r) => r.date >= addDays(begin, -windowDays) && r.date < begin);
  const afterFrom = end ? addDays(end, 1) : begin;
  const after = totals.filter((r) => r.date >= afterFrom && r.date <= addDays(afterFrom, windowDays - 1));
  if (before.length < 7 || after.length < 7) {
    return { status: end && latest < addDays(end, 7) ? 'waiting' : 'no_data', rolling: !end };
  }
  const b = windowStats(before);
  const a = windowStats(after);
  return {
    status: 'ok',
    rolling: !end,
    before: b,
    after: a,
    clicks_pct: pct(a.clicks_per_day, b.clicks_per_day),
    impressions_pct: pct(a.impressions_per_day, b.impressions_per_day),
    position_change: a.position != null && b.position != null ? Math.round((a.position - b.position) * 10) / 10 : null,
    partial: after.length < windowDays,
  };
}

/**
 * A short verdict a person can act on. Clicks count only when there were at
 * least two a day before, and impressions when either side had 100 a day: below
 * that a few searches swing the percentage. No verdict without either. When
 * the two move in opposite directions by 20% or more, the update is "mixed".
 */
const MIN_IMPRESSIONS_PER_DAY = 100;

export function impactVerdict(impact) {
  if (!impact || impact.status !== 'ok') return null;
  const signals = [];
  if (impact.clicks_pct != null && impact.before.clicks_per_day >= 2) signals.push(impact.clicks_pct);
  const busiest = Math.max(impact.before.impressions_per_day ?? Infinity, impact.after?.impressions_per_day ?? 0);
  if (impact.impressions_pct != null && busiest >= MIN_IMPRESSIONS_PER_DAY) signals.push(impact.impressions_pct);
  if (!signals.length) return null;
  const down = Math.min(...signals) <= -20;
  const up = Math.max(...signals) >= 20;
  if (down && up) return 'mixed';
  if (down) return 'hit';
  if (up) return 'gain';
  return 'steady';
}
