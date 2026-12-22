/**
 * Data sources that went quiet or collapsed without reporting an error.
 * Checkup shows these: a connection can say "synced" while the numbers behind
 * it have stopped meaning anything.
 */
const DAY = 86400000;
const BASELINE_DAYS = 28;
/** Visits that should have arrived by now before silence counts as a fault. */
const EXPECTED_VISITS = 10;
const BING_DAYS = 45;
const BING_MIN_PEAK = 10;

const parseUtc = (s) => Date.parse(`${String(s).replace(' ', 'T')}${/Z|[+-]\d\d:\d\d$/.test(String(s)) ? '' : 'Z'}`);
const niceDate = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * Whether a tracker has stopped: at the pace before the last visit, at least
 * ten more should have arrived since. A quiet site waits longer than a busy one.
 */
export function silence({ first, last, visits }, now = new Date()) {
  if (!last || !visits) return null;
  const lastMs = parseUtc(last);
  const span = Math.min(BASELINE_DAYS, Math.max(1, (lastMs - parseUtc(first)) / DAY));
  const perDay = visits / span;
  const days = (now.getTime() - lastMs) / DAY;
  if (days < 1 || perDay * days < EXPECTED_VISITS) return null;
  return { since: niceDate(lastMs), days: Math.floor(days), per_day: Math.round(perDay * 10) / 10 };
}

/** Bing's index count against its recent peak. rows: [{ date, in_index }], newest first. */
export function indexCollapse(rows) {
  if (rows.length < 7) return null;
  const peak = Math.max(...rows.map((r) => r.in_index || 0));
  if (peak < BING_MIN_PEAK) return null;
  // Three days in a row, so one bad reading does not raise it.
  if (!rows.slice(0, 3).every((r) => (r.in_index || 0) <= peak / 2)) return null;
  return { peak, now: rows[0].in_index || 0 };
}

/** Engines whose latest answer to every active prompt was an error. */
export function failingEngines(ai) {
  const label = new Map((ai?.engines || []).map((e) => [e.key, e.label]));
  const by = new Map();
  for (const p of (ai?.prompts || []).filter((x) => x.active)) {
    for (const a of p.answers || []) {
      const e = by.get(a.engine) || { ok: 0, error: null };
      if (a.error) e.error = a.error;
      else e.ok += 1;
      by.set(a.engine, e);
    }
  }
  return [...by].filter(([, e]) => !e.ok && e.error).map(([key, e]) => ({ label: label.get(key) || key, error: e.error }));
}

/** Problems for one website, as Checkup attention items: { section, text, href }. */
export async function sourceHealth(db, site, report, now = new Date()) {
  const out = [];
  if ((site.kind || 'website') === 'website') {
    const last = await db.prepare('SELECT MAX(started_at) AS at FROM sessions WHERE site_id = ?').get(site.id);
    if (last?.at) {
      const base = await db
        .prepare(`SELECT MIN(started_at) AS first, COUNT(*) AS visits FROM sessions WHERE site_id = ? AND started_at >= datetime(?, '-${BASELINE_DAYS} days')`)
        .get(site.id, last.at);
      const s = silence({ first: base?.first, last: last.at, visits: base?.visits }, now);
      if (s) {
        out.push({
          section: 'tracking',
          text: `No visits recorded since ${s.since} (about ${s.per_day} a day before that). Check that the tracking script still loads on the site.`,
          href: `/analytics/${site.id}/settings`,
        });
      }
    }
    const bing = await db.prepare('SELECT date, in_index FROM bing_crawl WHERE site_id = ? AND date >= ? ORDER BY date DESC').all(site.id, new Date(now.getTime() - BING_DAYS * DAY).toISOString().slice(0, 10));
    const drop = indexCollapse(bing);
    if (drop) {
      out.push({
        section: 'bing',
        text: `Bing has ${drop.now} of your pages in its index, down from ${drop.peak} within ${BING_DAYS} days. Inspect a few dropped URLs in Bing Webmaster Tools.`,
        href: `/analytics/${site.id}/bing`,
      });
    }
  }
  for (const e of failingEngines(report?.ai)) {
    out.push({ section: 'ai', text: `${e.label} answers are all failing: ${String(e.error).slice(0, 120)}`, href: `/analytics/${site.id}/growth?view=ai` });
  }
  return out;
}
