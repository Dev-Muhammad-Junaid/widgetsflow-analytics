/**
 * From first visit to payment, per channel, for a product that converts files:
 * visited → uploaded their own file → got rows → signed up → clicked upgrade →
 * paid. Counts are visitors who did each step, not a strict sequence, so
 * someone who signs up before uploading still counts in both.
 *
 * Channel is the visitor's first one in the date range. Only sites that send
 * these events have the funnel.
 */
import { buildSessionFilters, conversionInternalClause } from './session-filters';
import { channelSql } from './channels';

export const FUNNEL_STEPS = [
  { key: 'visited', label: 'Visited' },
  { key: 'uploaded', label: 'Uploaded a file' },
  { key: 'got_rows', label: 'Got rows' },
  { key: 'signed_up', label: 'Signed up' },
  { key: 'upgrade', label: 'Clicked upgrade' },
  { key: 'paid', label: 'Paid' },
];

/** Below this many visitors, one person moves a rate by a point or more. */
export const MIN_VISITORS_TO_COMPARE = 100;

const EVENT_STEP = {
  file_uploaded: 'uploaded',
  convert_success: 'got_rows',
  signup_completed: 'signed_up',
  upgrade_starter: 'upgrade',
  upgrade_pro: 'upgrade',
};

export async function hasProductFunnel(db, siteId) {
  return !!(await db.prepare("SELECT 1 AS ok FROM events WHERE site_id = ? AND name IN ('file_uploaded', 'convert_success') LIMIT 1").get(siteId));
}

export async function productFunnel(db, siteId, range, query = {}) {
  if (!(await hasProductFunnel(db, siteId))) return { available: false };
  const end = `${range.to} 23:59:59`;
  const { clauses, params } = buildSessionFilters(query, 's', { siteId });
  const where = clauses.length ? ` AND ${clauses.join(' AND ')}` : '';

  const visits = await db
    .prepare(
      `SELECT s.visitor_id, ${channelSql('s')} AS channel FROM sessions s
       WHERE s.site_id = ? AND s.started_at >= ? AND s.started_at <= ?${where} ORDER BY s.started_at`
    )
    .all(siteId, range.from, end, ...params);
  const channelOf = new Map();
  for (const v of visits) if (!channelOf.has(v.visitor_id)) channelOf.set(v.visitor_id, v.channel);

  // A bundled sample is not the visitor's own file. Rows from before the source was recorded are left out.
  const events = await db
    .prepare(
      `SELECT DISTINCT visitor_id, name FROM events
       WHERE site_id = ? AND timestamp >= ? AND timestamp <= ?
         AND (name IN ('file_uploaded', 'signup_completed', 'upgrade_starter', 'upgrade_pro')
              OR (name = 'convert_success' AND props LIKE '%"source":"upload"%'))`
    )
    .all(siteId, range.from, end);
  const paid = await db
    .prepare(
      `SELECT c.visitor_id FROM conversions c LEFT JOIN sessions s ON s.site_id = c.site_id AND s.id = c.session_id
       WHERE c.site_id = ? AND c.status = 'completed' AND c.created_at >= ? AND c.created_at <= ?${conversionInternalClause(query, siteId)}`
    )
    .all(siteId, range.from, end);

  const did = Object.fromEntries(FUNNEL_STEPS.map((s) => [s.key, new Set()]));
  for (const id of channelOf.keys()) did.visited.add(id);
  for (const e of events) if (channelOf.has(e.visitor_id)) did[EVENT_STEP[e.name]].add(e.visitor_id);
  for (const p of paid) if (channelOf.has(p.visitor_id)) did.paid.add(p.visitor_id);

  const empty = () => Object.fromEntries(FUNNEL_STEPS.map((s) => [s.key, 0]));
  const total = empty();
  const rows = new Map();
  for (const { key } of FUNNEL_STEPS) {
    for (const id of did[key]) {
      const channel = channelOf.get(id);
      if (!rows.has(channel)) rows.set(channel, { channel, ...empty() });
      rows.get(channel)[key] += 1;
      total[key] += 1;
    }
  }
  const since = await db.prepare("SELECT MIN(timestamp) AS at FROM events WHERE site_id = ? AND name = 'file_uploaded'").get(siteId);
  return {
    available: true,
    steps: FUNNEL_STEPS,
    rows: [...rows.values()].sort((a, b) => b.visited - a.visited),
    total,
    // Payments with no matching visit in the range: real sales the table cannot place.
    unmatched_paid: paid.filter((p) => !channelOf.has(p.visitor_id)).length,
    uploads_since: since?.at ? String(since.at).slice(0, 10) : null,
    enough: total.visited >= MIN_VISITORS_TO_COMPARE,
    min_visitors: MIN_VISITORS_TO_COMPARE,
  };
}
