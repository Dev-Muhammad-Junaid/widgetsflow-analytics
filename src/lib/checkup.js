/**
 * Checkup: one page that says what to review across every product.
 *
 *  - Google updates: each recent ranking update, when to review it (after the
 *    14 days that follow it plus Search Console's lag), how each product moved,
 *    what to do about it, and the decision you recorded.
 *  - Needs attention: sources that went quiet (source-health.js), each
 *    product's bad news (from its Growth summary), connection errors and
 *    background jobs that stopped running.
 *  - Setup gaps: what each product is still missing (sources, competitors,
 *    buyer prompts, listings), so nothing stays half set up.
 *  - Routine: a short weekly and monthly checklist you tick off.
 *
 * The heavy part is cached per user in checkup_snapshots (rebuilt by the daily
 * Growth run, or on demand); reviews and the routine are read live.
 */
import { growthReport } from './growth-report';
import { connectionsOverview } from './connections';
import { getGrowthKeys, connectedEngines } from './ai-visibility';
import { asoReport } from './aso';
import { sourceHealth } from './source-health';

export const FOLLOW_UP_DAYS = 17; // the 14-day "after" window plus about 3 days of Search Console lag
export const SNAPSHOT_HOURS = 6;
export const UPDATE_LOOKBACK_DAYS = 120;
const WEEKLY_JOB_HOURS = 8 * 24; // a weekly step that is a day late
const MIN_LISTINGS = { website: 3, extension: 2, ios_app: 2, android_app: 2 };
const MIN_PROMPTS = 3;

export function addDays(iso, n) {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const todayIso = (now = new Date()) => now.toISOString().slice(0, 10);

/** ISO week id, e.g. 2026-W51. */
export function isoWeek(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export const monthId = (now = new Date()) => now.toISOString().slice(0, 7);

function hoursSince(stamp, now = new Date()) {
  if (!stamp) return Infinity;
  const t = Date.parse(String(stamp).replace(' ', 'T') + (String(stamp).includes('Z') || String(stamp).includes('+') ? '' : 'Z'));
  return Number.isNaN(t) ? Infinity : (now.getTime() - t) / 3600000;
}

/** A key that survives the numbers in a sentence changing from day to day. */
export function textKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[0-9.,%+−-]+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

// ───── Google updates ─────

/** Where an update is in its life: rolling out, settling (wait), or ready to review. */
export function updateStage(update, today = todayIso()) {
  const begin = String(update.begins_at).slice(0, 10);
  if (!update.ends_at) return { stage: 'rolling', began: begin, review_on: null };
  const ended = String(update.ends_at).slice(0, 10);
  const review_on = addDays(ended, FOLLOW_UP_DAYS);
  return { stage: today < review_on ? 'settling' : 'ready', began: begin, ended, review_on };
}

const VERDICT_RANK = { hit: 0, mixed: 1, gain: 2, steady: 3 };

/** The verdict that most needs a decision across products: a hit beats a gain. */
export function worstVerdict(verdicts) {
  const known = verdicts.filter((v) => v in VERDICT_RANK);
  if (!known.length) return null;
  return known.sort((a, b) => VERDICT_RANK[a] - VERDICT_RANK[b])[0];
}

/** What to do about an update, in a sentence or two. */
export function updateAdvice(kind, verdict, stage) {
  if (stage === 'rolling') return 'Rolling out now. Hold off on big site changes until it ends, so you can tell what caused any movement.';
  if (stage === 'settling') return 'Finished. Wait for two weeks of Search Console data after it before judging; the review date is set for that.';
  if (!verdict) return 'Too little search data to judge. No action needed.';
  if (verdict === 'hit') {
    if (kind === 'spam')
      return 'Lost search traffic after a spam update. Look for thin or mass-produced pages, bought or swapped links and expired content, and remove or improve them.';
    if (kind === 'core')
      return 'Lost search traffic. In Search, compare the pages that dropped with what now ranks for their queries, and make the most useful pages better. Recovery usually shows at the next core update, not within days.';
    return 'Lost search traffic. Check which pages and queries dropped in Search before changing anything.';
  }
  if (verdict === 'gain') return 'Gained search traffic. Write down what changed in the weeks before, and keep doing it.';
  if (verdict === 'mixed')
    return 'Clicks and impressions moved in opposite directions. Check the titles and descriptions of your top pages, and which queries appeared or disappeared.';
  return 'No real change. No action needed.';
}

/**
 * One row per recent update, with each website product's result.
 * reports: [{ site, report }] where report.search.updates carries impact and verdict.
 */
export function buildUpdates(updates, reports, today = todayIso()) {
  const since = addDays(today, -UPDATE_LOOKBACK_DAYS);
  return updates
    .filter((u) => u.kind !== 'incident' && (!u.ends_at || String(u.ends_at).slice(0, 10) >= since))
    .sort((a, b) => String(b.begins_at).localeCompare(String(a.begins_at)))
    .map((u) => {
      const st = updateStage(u, today);
      const products = [];
      for (const { site, report } of reports) {
        const s = report?.search;
        if (!s?.linked) continue;
        const own = s.empty ? null : (s.updates || []).find((x) => x.id === u.id);
        const impact = own?.impact || null;
        products.push({
          id: site.id,
          name: site.name,
          verdict: st.stage === 'ready' ? own?.verdict || null : null,
          clicks_pct: impact?.status === 'ok' ? impact.clicks_pct : null,
          impressions_pct: impact?.status === 'ok' ? impact.impressions_pct : null,
          position_change: impact?.status === 'ok' ? impact.position_change : null,
          clicks_per_day: impact?.status === 'ok' ? Math.round(impact.before.clicks_per_day * 10) / 10 : null,
        });
      }
      const verdict = worstVerdict(products.map((p) => p.verdict));
      return {
        key: `update:${u.id}`,
        id: u.id,
        title: u.title,
        kind: u.kind,
        url: u.url,
        ...st,
        verdict,
        advice: updateAdvice(u.kind, verdict, st.stage),
        products,
      };
    });
}

// ───── needs attention ─────

/**
 * Bad news from each product, plus sources that report errors and weekly jobs
 * that stopped running. Update hits are left out: the updates list covers them.
 */
export function buildAttention({ reports, connections, updateTitles = [], now = new Date() }) {
  const out = [];
  const add = (site, section, text, href) =>
    out.push({ key: `attn:${site.id}:${section}:${textKey(text)}`, product_id: site.id, product: site.name, section, text, href });

  for (const { site, report, error, health = [] } of reports) {
    for (const h of health) add(site, h.section, h.text, h.href);
    const base = `/analytics/${site.id}/growth`;
    if (error) {
      add(site, 'growth', `Growth data could not be read: ${error}`, base);
      continue;
    }
    for (const d of report.digest.filter((x) => x.tone === 'bad')) {
      if (updateTitles.some((t) => d.text.startsWith(`${t}:`))) continue;
      const view = d.section === 'index' || d.section === 'checks' ? 'site' : d.section;
      add(site, d.section, d.text, `${base}?view=${view}`);
    }
    if (report.settings.last_error) add(site, 'links', `Last links run: ${report.settings.last_error}`, `${base}?view=links`);
    const aso = reports.find((r) => r.site.id === site.id)?.aso;
    if (aso?.target) {
      const href = `/analytics/${site.id}/aso`;
      for (const al of aso.alerts || []) add(site, 'aso', al.text, href);
      const fixes = (aso.analysis?.issues || []).filter((i) => ['spaces', 'repeat', 'twice', 'empty'].includes(i.kind));
      if (fixes.length) add(site, 'aso', `App Store listing: ${fixes.length} thing${fixes.length === 1 ? '' : 's'} to fix in the keyword field (${fixes.map((f) => f.kind === 'repeat' ? 'words repeated from the title' : f.kind === 'twice' ? 'repeated words' : f.kind === 'spaces' ? 'spaces after commas' : 'empty').join(', ')}).`, href);
      if (aso.listing_error) add(site, 'aso', `App Store listing could not be read: ${aso.listing_error}`, href);
    }
    if (site.kind === 'website') {
      const jobs = [
        ['checks_at', 'Site checks', 'site'],
        ['links_at', 'Links and Domain Rating', 'links'],
      ];
      if (report.sources.gsc) jobs.push(['pairs_at', 'Search query pages', 'search']);
      for (const [col, label, view] of jobs) {
        // A job that never ran is shown in the jobs table; here only one that stopped.
        const h = hoursSince(report.settings[col], now);
        if (report.settings[col] && h > WEEKLY_JOB_HOURS) add(site, 'jobs', `${label} last ran ${Math.floor(h / 24)} days ago (weekly).`, `${base}?view=${view}`);
      }
    }
  }

  for (const p of connections?.products || []) {
    const site = { id: p.id, name: p.name };
    const errs = [
      ['Search Console', p.gsc, `/analytics/${p.id}/gsc`],
      ['Google Analytics', p.ga4, `/analytics/${p.id}/ga4`],
      ['Bing', p.bing, `/analytics/${p.id}/bing`],
      ...(p.stores || []).map((s) => [s.store_label, s, `/analytics/${p.id}/store`]),
    ];
    for (const [label, src, href] of errs) {
      if (src?.linked && src.error) add(site, 'sources', `${label} sync failed: ${String(src.error).slice(0, 160)}`, href);
    }
  }
  return out;
}

// ───── setup gaps ─────

/** What a product is still missing, as a checklist. Cal.com links only need their connection. */
export function buildSetup({ reports, connections }) {
  const missingBy = new Map();
  for (const m of connections?.missing || []) {
    if (!missingBy.has(m.product_id)) missingBy.set(m.product_id, []);
    missingBy.get(m.product_id).push(m);
  }
  const out = [];
  for (const { site, report } of reports) {
    if (!report) continue;
    const kind = site.kind || 'website';
    const items = [];
    const base = `/analytics/${site.id}/growth`;
    for (const m of missingBy.get(site.id) || []) {
      items.push({
        key: `setup:${site.id}:source:${textKey(m.source)}`,
        label: m.source === 'Tracking snippet' ? 'Install the tracking snippet' : `Connect ${m.source}`,
        href: m.href,
      });
    }
    if (kind !== 'cal_link') {
      if (!String(report.settings.competitors || '').trim())
        items.push({ key: `setup:${site.id}:competitors`, label: 'Add 3–5 competitors', detail: 'Used to see who AI answers name instead of you.', href: `${base}?view=setup` });
      const prompts = (report.ai?.prompts || []).filter((p) => p.active).length;
      if (prompts < MIN_PROMPTS)
        items.push({ key: `setup:${site.id}:prompts`, label: `Add buyer prompts (${prompts} of ${MIN_PROMPTS})`, detail: 'Questions a buyer would ask an AI assistant.', href: `${base}?view=ai` });
      const aso = reports.find((r) => r.site.id === site.id)?.aso;
      if (aso?.target && (aso.summary?.tracked || 0) < 5)
        items.push({ key: `setup:${site.id}:aso`, label: `Track App Store keywords (${aso.summary?.tracked || 0} of 10–20)`, detail: 'Search terms to rank for in the App Store.', href: `/analytics/${site.id}/aso` });
      const listings = report.links?.listings || [];
      const live = listings.filter((l) => l.status === 'live').length;
      const need = MIN_LISTINGS[kind] || 2;
      if (live < need)
        items.push({
          key: `setup:${site.id}:listings`,
          label: `List it in more places (${live} of ${need} live)`,
          detail: listings.length > live ? `${listings.length - live} submitted or to do.` : 'Directories, stores and profiles that link to it.',
          href: `${base}?view=links`,
        });
    }
    if (items.length) out.push({ product_id: site.id, product: site.name, kind, items });
  }
  return out;
}

/** Account-wide gaps: data sources every product would use. */
export function buildPortfolioGaps(keys) {
  const out = [];
  const engines = connectedEngines(keys);
  if (!keys.growth_ahrefs_key) out.push({ key: 'setup:all:ahrefs', label: 'Add the free Ahrefs key for Domain Rating', href: '/settings?tab=integrations' });
  if (!keys.growth_pagespeed_key) out.push({ key: 'setup:all:pagespeed', label: 'Add a PageSpeed key for page speed checks', href: '/settings?tab=integrations' });
  if (engines.length < 2) out.push({ key: 'setup:all:engines', label: `Connect a second AI engine (${engines.length} connected)`, href: '/settings?tab=integrations' });
  return out;
}

// ───── routine ─────

export const ROUTINE = [
  { id: 'attention', every: 'week', label: 'Clear or snooze everything under Needs attention' },
  { id: 'updates', every: 'week', label: 'Record a decision for each Google update that is ready to review' },
  { id: 'ai', every: 'week', label: 'Read the AI answers: who gets named instead of you, and which sites they cite' },
  { id: 'listings', every: 'month', label: 'Submit each live product to one new directory or listing' },
  { id: 'decay', every: 'month', label: 'Refresh one page that is losing search traffic' },
  { id: 'authority', every: 'month', label: 'Check Domain Rating and new referring domains' },
];

export function routineFor(now = new Date()) {
  const week = isoWeek(now);
  const month = monthId(now);
  return ROUTINE.map((r) => ({ ...r, period: r.every === 'week' ? week : month, key: `routine:${r.id}:${r.every === 'week' ? week : month}` }));
}

// ───── background jobs ─────

function jobsSummary(reports, updatesFetchedAt, now = new Date()) {
  const web = reports.filter((r) => r.report && r.site.kind === 'website');
  const oldest = (col) => {
    let worst = null;
    for (const r of web) {
      const v = r.report.settings[col];
      if (!v) return null;
      if (!worst || v < worst) worst = v;
    }
    return worst;
  };
  const lastAnswer = reports
    .flatMap((r) => (r.report?.ai?.prompts || []).flatMap((p) => p.answers.map((a) => a.date)))
    .sort()
    .pop() || null;
  const hasPrompts = reports.some((r) => (r.report?.ai?.prompts || []).some((p) => p.active));
  return [
    { key: 'google', label: 'Google ranking updates feed', cadence: 'Daily', last_at: updatesFetchedAt, late: hoursSince(updatesFetchedAt, now) > 48 },
    { key: 'checks', label: 'Site checks (robots.txt, sitemap, llms.txt, speed)', cadence: 'Weekly', last_at: oldest('checks_at'), late: hoursSince(oldest('checks_at'), now) > WEEKLY_JOB_HOURS },
    { key: 'links', label: 'Links and Domain Rating', cadence: 'Weekly', last_at: oldest('links_at'), late: hoursSince(oldest('links_at'), now) > WEEKLY_JOB_HOURS },
    {
      key: 'ai',
      label: 'AI answers',
      cadence: 'Weekly per prompt',
      last_at: lastAnswer,
      late: hasPrompts && hoursSince(lastAnswer, now) > WEEKLY_JOB_HOURS,
      note: hasPrompts ? null : 'No buyer prompts yet',
    },
  ];
}

// ───── build, cache, read ─────

export async function buildCheckup(db, userId, { now = new Date() } = {}) {
  const sites = await db.prepare('SELECT id, user_id, name, domain, kind FROM sites WHERE user_id = ? ORDER BY name').all(userId);
  const reports = [];
  for (const site of sites) {
    const s = { ...site, kind: site.kind || 'website' };
    try {
      const entry = { site: s, report: await growthReport(db, s) };
      entry.health = await sourceHealth(db, s, entry.report, now).catch(() => []);
      if (s.kind === 'ios_app' || s.kind === 'extension') entry.aso = await asoReport(db, s).catch(() => null);
      reports.push(entry);
    } catch (err) {
      reports.push({ site: s, report: null, error: String(err?.message || err).slice(0, 160) });
    }
  }
  const connections = await connectionsOverview(db, userId);
  const updates = await db.prepare("SELECT * FROM search_updates WHERE kind != 'incident' ORDER BY begins_at DESC LIMIT 40").all();
  const fetched = await db.prepare('SELECT MAX(updated_at) AS at FROM search_updates').get();
  const keys = await getGrowthKeys();
  const today = todayIso(now);
  const updateRows = buildUpdates(updates, reports.filter((r) => r.report), today);
  return {
    built_at: now.toISOString(),
    updates: updateRows,
    attention: buildAttention({ reports, connections, updateTitles: updates.map((u) => u.title), now }),
    setup: buildSetup({ reports, connections }),
    portfolio_gaps: buildPortfolioGaps(keys),
    jobs: jobsSummary(reports, fetched?.at || null, now),
  };
}

export async function storeCheckup(db, userId, data) {
  await db
    .prepare(
      `INSERT INTO checkup_snapshots (user_id, data, built_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, built_at = excluded.built_at`
    )
    .run(userId, JSON.stringify(data));
}

/** Hide what was marked done or is snoozed; attach the note (the decision) to updates. */
export function applyReviews(data, reviews, now = new Date()) {
  const byKey = new Map(reviews.map((r) => [r.item_key, r]));
  const today = todayIso(now);
  const hidden = (key) => {
    const r = byKey.get(key);
    if (!r || r.status === 'open') return false;
    return !r.snooze_until || r.snooze_until > today;
  };
  const review = (key) => {
    const r = byKey.get(key);
    return r ? { status: r.status, note: r.note || '', reviewed_at: r.reviewed_at, snooze_until: r.snooze_until } : null;
  };
  const attention = data.attention.filter((a) => !hidden(a.key));
  const setup = data.setup
    .map((p) => ({ ...p, items: p.items.filter((i) => !hidden(i.key)) }))
    .filter((p) => p.items.length);
  const portfolio_gaps = data.portfolio_gaps.filter((g) => !hidden(g.key));
  const updates = data.updates.map((u) => ({ ...u, review: review(u.key) }));
  const routine = routineFor(now).map((r) => ({ ...r, done: byKey.get(r.key)?.status === 'done', reviewed_at: byKey.get(r.key)?.reviewed_at || null }));
  const to_review = updates.filter((u) => u.stage === 'ready' && !u.review).length;
  return {
    ...data,
    attention,
    setup,
    portfolio_gaps,
    updates,
    routine,
    counts: {
      attention: attention.length,
      updates_to_review: to_review,
      setup: setup.reduce((n, p) => n + p.items.length, 0) + portfolio_gaps.length,
      routine_left: routine.filter((r) => !r.done).length,
    },
    snoozed: data.attention.length - attention.length,
  };
}

export async function getCheckup(db, userId, { refresh = false, now = new Date() } = {}) {
  let data = null;
  if (!refresh) {
    const row = await db.prepare('SELECT data, built_at FROM checkup_snapshots WHERE user_id = ?').get(userId);
    if (row && hoursSince(row.built_at, now) < SNAPSHOT_HOURS) {
      try {
        data = JSON.parse(row.data);
      } catch {
        data = null;
      }
    }
  }
  if (!data) {
    data = await buildCheckup(db, userId, { now });
    await storeCheckup(db, userId, data);
  }
  const reviews = await db.prepare('SELECT item_key, status, note, snooze_until, reviewed_at FROM checkup_reviews WHERE user_id = ?').all(userId);
  return applyReviews(data, reviews, now);
}

const STATUSES = ['done', 'snoozed', 'open'];

/** Mark an item done (optionally with the decision as a note), snooze it for some days, or reopen it. */
export async function saveReview(db, userId, { key, status, note = '', days = null }, now = new Date()) {
  const k = String(key || '').slice(0, 200);
  if (!/^(update|attn|setup|routine):/.test(k)) throw new Error('Unknown item');
  if (!STATUSES.includes(status)) throw new Error('Unknown status');
  let until = null;
  if (status === 'snoozed') until = addDays(todayIso(now), Math.min(Math.max(Number(days) || 7, 1), 180));
  // A dismissed attention item comes back after 30 days if it is still true.
  if (status === 'done' && k.startsWith('attn:')) until = addDays(todayIso(now), 30);
  await db
    .prepare(
      `INSERT INTO checkup_reviews (user_id, item_key, status, note, snooze_until, reviewed_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, item_key) DO UPDATE SET status = excluded.status, note = excluded.note,
         snooze_until = excluded.snooze_until, reviewed_at = excluded.reviewed_at`
    )
    .run(userId, k, status, String(note || '').slice(0, 1000) || null, until);
}
