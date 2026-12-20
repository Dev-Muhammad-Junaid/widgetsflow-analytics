/**
 * Reports: research and audit reports per product, and the fix list they feed.
 *
 * A report is Markdown kept as plain text (never trusted as HTML; the page
 * renders it with src/lib/markdown.js, which has no raw-HTML path). It may carry
 * structured findings. Findings live on per product in `findings`, keyed by a
 * stable finding_key, so the same issue seen in three weekly reports is one row
 * with a first_seen date and a status (open / fixed / ignored) that Junaid or a
 * bot can change. `report_findings` records which findings each report listed,
 * which is how week-over-week (new and gone since the previous report from the
 * same source) is worked out.
 *
 * Who writes reports:
 *  - 'seo-agent': imported from Claude Managed Agent runs (src/lib/report-import.js)
 *  - any other source slug ('grok-bot', 'manual', ...): POSTed with a write token
 *    or from the dashboard.
 */

export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_FINDINGS = 1000;
export const MAX_TITLE = 200;
export const MAX_TEXT = 4000;
export const MAX_URL = 2000;
export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
export const STATUSES = ['open', 'fixed', 'ignored'];
/** Sources only the importer writes; tokens and the dashboard can't post as them. */
export const RESERVED_SOURCES = ['seo-agent'];

const SOURCE_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const today = () => new Date().toISOString().slice(0, 10);
const clip = (v, n) => (v == null ? null : String(v).slice(0, n));
const byteLength = (s) => new TextEncoder().encode(s).length;

function validDate(v) {
  if (!DATE_RE.test(String(v || ''))) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function normalizeSeverity(v) {
  const s = String(v || '').trim().toLowerCase();
  if (SEVERITIES.includes(s)) return s;
  if (s === 'warning' || s === 'warn' || s === 'moderate') return 'medium';
  if (s === 'error' || s === 'major') return 'high';
  if (s === 'minor' || s === 'notice') return 'low';
  return 'medium';
}

/** Reported status → what it means for the fix list. 'new' and anything unknown are open. */
export function normalizeReportedStatus(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'fixed' || s === 'resolved' || s === 'done') return 'fixed';
  if (s === 'ignored' || s === 'ignore' || s === 'wontfix' || s === "won't fix") return 'ignored';
  return 'open';
}

/** Stable identity for a finding: an explicit id, else check + URL, else the detail text. */
export function findingKey(f) {
  if (f.id != null && String(f.id).trim()) return String(f.id).trim().slice(0, 300);
  const check = String(f.check || '').trim();
  const url = String(f.url || '').trim();
  if (check || url) return `${check}:${url}`.slice(0, 300);
  return `text:${String(f.detail || f.fix || '').trim().slice(0, 200)}`;
}

/** Accept the shapes agents tend to write: an array, or { findings: [...] }. */
export function normalizeFindings(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.findings) ? raw.findings : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const f = {
      id: item.id ?? item.key ?? null,
      check: clip(item.check ?? item.check_name ?? item.type ?? item.category ?? item.rule ?? null, 120),
      url: clip(item.url ?? item.page ?? null, MAX_URL),
      severity: normalizeSeverity(item.severity ?? item.priority),
      detail: clip(item.detail ?? item.description ?? item.issue ?? item.title ?? item.what ?? null, MAX_TEXT),
      fix: clip(item.fix ?? item.recommendation ?? item.action ?? null, MAX_TEXT),
      status: normalizeReportedStatus(item.status),
      first_seen: validDate(item.first_seen) ? item.first_seen : null,
    };
    if (!f.check && !f.url && !f.detail && !f.fix) continue;
    f.key = findingKey(f);
    if (seen.has(f.key)) continue;
    seen.add(f.key);
    out.push(f);
  }
  return out;
}

/**
 * Pull findings out of a Markdown report whose findings are tables under
 * "### <check> (N)" headings with URL and Severity columns (the SEO agent's
 * "All findings" section). Used when a run wrote no findings.json.
 */
export function parseFindingsFromMarkdown(md) {
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  let check = null;
  let header = null;
  const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  for (const line of lines) {
    const h = /^#{3,4}\s+(.+?)\s*(?:\(\d+\))?\s*$/.exec(line);
    if (h) {
      check = h[1].trim();
      header = null;
      continue;
    }
    if (/^#{1,2}\s/.test(line)) {
      check = null;
      header = null;
      continue;
    }
    if (!check || !line.trim().startsWith('|')) {
      if (!line.trim()) header = header && header.done ? null : header;
      continue;
    }
    const row = cells(line);
    if (row.every((c) => /^:?-{2,}:?$/.test(c))) {
      if (header) header.done = true;
      continue;
    }
    if (!header) {
      const names = row.map((c) => c.toLowerCase());
      if (names.includes('url') && names.includes('severity')) header = { names, done: false };
      continue;
    }
    if (!header.done) continue;
    const get = (name) => {
      const i = header.names.indexOf(name);
      return i >= 0 && row[i] != null && row[i] !== '-' ? row[i] : null;
    };
    out.push({
      check,
      url: get('url'),
      severity: get('severity'),
      status: get('status'),
      first_seen: get('first seen'),
      detail: get('detail'),
      fix: get('fix'),
    });
  }
  return normalizeFindings(out);
}

/**
 * Validate a report posted by a bot or the dashboard. Returns { value } or { error }.
 * `reservedOk` lets the importer write reserved sources.
 */
export function validateReportInput(body, { defaultSource = 'agent', reservedOk = false, partial = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Send a JSON object' };
  const v = {};

  if (!partial || body.source !== undefined) {
    const source = String(body.source ?? defaultSource).trim().toLowerCase();
    if (!SOURCE_RE.test(source)) return { error: 'source must be 1-40 characters: a-z, 0-9 and -' };
    if (!reservedOk && RESERVED_SOURCES.includes(source)) return { error: `source "${source}" is reserved for imports` };
    v.source = source;
  }

  if (!partial || body.title !== undefined) {
    const title = String(body.title ?? '').trim();
    if (!title) return { error: 'title is required' };
    if (title.length > MAX_TITLE) return { error: `title is longer than ${MAX_TITLE} characters` };
    v.title = title;
  }

  if (!partial || body.date !== undefined) {
    const date = body.date == null || body.date === '' ? today() : String(body.date);
    if (!validDate(date)) return { error: 'date must be YYYY-MM-DD' };
    v.report_date = date;
  }

  const md = body.markdown ?? body.body_md ?? body.body;
  if (!partial || md !== undefined) {
    if (typeof md !== 'string' || !md.trim()) return { error: 'markdown is required (the report body as Markdown text)' };
    if (byteLength(md) > MAX_BODY_BYTES) return { error: `markdown is larger than ${MAX_BODY_BYTES / 1024} KB` };
    v.body_md = md.replace(/\u0000/g, '');
  }

  if (body.findings !== undefined) {
    const list = Array.isArray(body.findings) ? body.findings : body.findings?.findings;
    if (!Array.isArray(list)) return { error: 'findings must be an array' };
    if (list.length > MAX_FINDINGS) return { error: `at most ${MAX_FINDINGS} findings per report` };
    v.findings = normalizeFindings(list);
  }

  if (body.cost_usd !== undefined && body.cost_usd !== null) {
    const c = Number(body.cost_usd);
    if (!Number.isFinite(c) || c < 0 || c > 100000) return { error: 'cost_usd must be a number of dollars' };
    v.cost_usd = Math.round(c * 10000) / 10000;
  }

  if (body.external_ref !== undefined && body.external_ref !== null) {
    const ref = String(body.external_ref).trim();
    if (!ref || ref.length > 200) return { error: 'external_ref must be 1-200 characters' };
    v.external_ref = ref;
  }

  if (body.full !== undefined) v.full = Boolean(body.full);
  return { value: v };
}

/**
 * Save a report (insert, or update the one with the same external_ref / id) and
 * fold its findings into the fix list. Returns the stored report summary.
 *
 * `full: true` means the report is a complete audit for its source: open
 * findings from that source that it no longer lists are marked fixed (only when
 * this is that source's newest report, so importing an old run can't close
 * anything).
 */
export async function saveReport(db, siteId, input, { createdBy = null, id = null } = {}) {
  let existing = null;
  if (id != null) {
    existing = await db.prepare('SELECT * FROM reports WHERE id = ? AND site_id = ?').get(id, siteId);
    if (!existing) return null;
  } else if (input.external_ref) {
    existing = await db.prepare('SELECT * FROM reports WHERE site_id = ? AND external_ref = ?').get(siteId, input.external_ref);
  }

  let reportId;
  if (existing) {
    const next = { ...existing, ...Object.fromEntries(Object.entries(input).filter(([k]) => ['source', 'title', 'report_date', 'body_md', 'cost_usd', 'external_ref'].includes(k))) };
    await db
      .prepare(
        `UPDATE reports SET source = ?, title = ?, report_date = ?, body_md = ?, cost_usd = ?, external_ref = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(next.source, next.title, next.report_date, next.body_md, next.cost_usd ?? null, next.external_ref ?? null, existing.id);
    reportId = existing.id;
  } else {
    const r = await db
      .prepare(
        `INSERT INTO reports (site_id, source, title, report_date, body_md, cost_usd, external_ref, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(siteId, input.source, input.title, input.report_date, input.body_md, input.cost_usd ?? null, input.external_ref ?? null, createdBy);
    reportId = Number(r.lastInsertRowid);
  }

  const report = await db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId);
  if (input.findings) await ingestFindings(db, siteId, report, input.findings, { full: Boolean(input.full) });
  return summarize(report);
}

async function ingestFindings(db, siteId, report, findings, { full }) {
  const date = report.report_date;
  await db.prepare('DELETE FROM report_findings WHERE report_id = ?').run(report.id);
  const newest = await db
    .prepare(
      `SELECT id FROM reports WHERE site_id = ? AND source = ?
       ORDER BY report_date DESC, id DESC LIMIT 1`
    )
    .get(siteId, report.source);
  const isNewest = newest?.id === report.id;

  for (const f of findings) {
    let row = await db.prepare('SELECT * FROM findings WHERE site_id = ? AND finding_key = ?').get(siteId, f.key);
    if (!row) {
      const status = f.status === 'open' ? 'open' : f.status;
      const r = await db
        .prepare(
          `INSERT INTO findings (site_id, finding_key, source, check_name, url, severity, detail, fix, status, status_by, status_at, first_seen, last_seen, last_report_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          siteId, f.key, report.source, f.check, f.url, f.severity, f.detail, f.fix, status,
          status === 'open' ? null : `report:${report.id}`, status === 'open' ? null : date,
          f.first_seen && f.first_seen < date ? f.first_seen : date, date, report.id
        );
      row = { id: Number(r.lastInsertRowid) };
    } else if (date >= row.last_seen) {
      // Newer (or same-day) sighting: refresh the text, and work out the status.
      let status = row.status;
      let note = row.status_note;
      let by = row.status_by;
      let at = row.status_at;
      if (f.status === 'fixed' || f.status === 'ignored') {
        if (status !== f.status) [status, note, by, at] = [f.status, null, `report:${report.id}`, date];
      } else if (status === 'fixed' && (!row.status_at || date > String(row.status_at).slice(0, 10))) {
        // Marked fixed, but a later report still sees it.
        [status, note, by, at] = ['open', `Still in the ${date} report`, `report:${report.id}`, date];
      }
      const firstSeen = f.first_seen && f.first_seen < row.first_seen ? f.first_seen : row.first_seen;
      await db
        .prepare(
          `UPDATE findings SET check_name = ?, url = ?, severity = ?, detail = ?, fix = ?, status = ?, status_note = ?, status_by = ?, status_at = ?,
             first_seen = ?, last_seen = ?, last_report_id = ? WHERE id = ?`
        )
        .run(f.check ?? row.check_name, f.url ?? row.url, f.severity, f.detail ?? row.detail, f.fix ?? row.fix, status, note, by, at, firstSeen, date, report.id, row.id);
    } else if (f.first_seen && f.first_seen < row.first_seen) {
      await db.prepare('UPDATE findings SET first_seen = ? WHERE id = ?').run(f.first_seen, row.id);
    }
    await db
      .prepare('INSERT OR REPLACE INTO report_findings (report_id, finding_id, severity, reported_status) VALUES (?, ?, ?, ?)')
      .run(report.id, row.id, f.severity, f.status);
  }

  if (full && isNewest) {
    await db
      .prepare(
        `UPDATE findings SET status = 'fixed', status_note = ?, status_by = ?, status_at = ?
         WHERE site_id = ? AND source = ? AND status = 'open' AND last_seen < ?
           AND id NOT IN (SELECT finding_id FROM report_findings WHERE report_id = ?)`
      )
      .run(`Not in the ${date} report`, `report:${report.id}`, date, siteId, report.source, date, report.id);
  }
}

function summarize(r) {
  if (!r) return null;
  return {
    id: r.id,
    source: r.source,
    title: r.title,
    date: r.report_date,
    cost_usd: r.cost_usd,
    external_ref: r.external_ref,
    created_by: r.created_by,
    created_at: r.created_at,
    updated_at: r.updated_at,
    size_bytes: r.body_md != null ? byteLength(r.body_md) : r.size_bytes ?? null,
  };
}

/** The previous report from the same source that listed findings. */
async function previousWithFindings(db, report) {
  return db
    .prepare(
      `SELECT r.id, r.report_date FROM reports r
       WHERE r.site_id = ? AND r.source = ? AND (r.report_date < ? OR (r.report_date = ? AND r.id < ?))
         AND EXISTS (SELECT 1 FROM report_findings rf WHERE rf.report_id = r.id)
       ORDER BY r.report_date DESC, r.id DESC LIMIT 1`
    )
    .get(report.site_id, report.source, report.report_date, report.report_date, report.id);
}

/** New and gone findings in a report against the previous one from its source. */
export async function weekOverWeek(db, report) {
  const ids = (await db.prepare('SELECT finding_id FROM report_findings WHERE report_id = ?').all(report.id)).map((r) => r.finding_id);
  if (!ids.length) return null;
  const prev = await previousWithFindings(db, report);
  const prevIds = prev ? (await db.prepare('SELECT finding_id FROM report_findings WHERE report_id = ?').all(prev.id)).map((r) => r.finding_id) : [];
  const now = new Set(ids);
  const before = new Set(prevIds);
  return {
    previous: prev ? { id: prev.id, date: prev.report_date } : null,
    total: ids.length,
    new_ids: prev ? ids.filter((i) => !before.has(i)) : ids,
    gone_ids: prevIds.filter((i) => !now.has(i)),
  };
}

const FINDING_COLS = `id, finding_key, source, check_name, url, severity, detail, fix, status, status_note, status_by, status_at, first_seen, last_seen, last_report_id`;
const SEVERITY_ORDER = `CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END`;

/** Reports for a product, newest first, with finding counts and week-over-week numbers. */
export async function listReports(db, siteId, { limit = 50, source = null } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const rows = await db
    .prepare(
      `SELECT r.id, r.site_id, r.source, r.title, r.report_date, r.cost_usd, r.external_ref, r.created_by, r.created_at, r.updated_at,
              length(r.body_md) AS size_bytes,
              (SELECT COUNT(*) FROM report_findings rf WHERE rf.report_id = r.id) AS findings
       FROM reports r WHERE r.site_id = ? ${source ? 'AND r.source = ?' : ''}
       ORDER BY r.report_date DESC, r.id DESC LIMIT ?`
    )
    .all(...(source ? [siteId, source, lim] : [siteId, lim]));
  const out = [];
  for (const r of rows) {
    const wow = r.findings ? await weekOverWeek(db, r) : null;
    out.push({
      ...summarize(r),
      findings: r.findings,
      new_findings: wow ? wow.new_ids.length : null,
      gone_findings: wow ? wow.gone_ids.length : null,
      previous_report_id: wow?.previous?.id ?? null,
    });
  }
  return out;
}

/** One report with its Markdown, its findings (with their current status) and week-over-week. */
export async function getReport(db, siteId, reportId) {
  const r = await db.prepare('SELECT * FROM reports WHERE id = ? AND site_id = ?').get(reportId, siteId);
  if (!r) return null;
  const findings = await db
    .prepare(
      `SELECT f.id, f.finding_key, f.source, f.check_name, f.url, rf.severity, f.detail, f.fix, f.status, f.status_note, f.status_by, f.status_at,
              f.first_seen, f.last_seen, rf.reported_status
       FROM report_findings rf JOIN findings f ON f.id = rf.finding_id
       WHERE rf.report_id = ?
       ORDER BY CASE rf.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, f.check_name, f.url`
    )
    .all(r.id);
  const wow = await weekOverWeek(db, r);
  let gone = [];
  if (wow?.gone_ids.length) {
    const marks = wow.gone_ids.map(() => '?').join(',');
    gone = await db.prepare(`SELECT ${FINDING_COLS} FROM findings WHERE id IN (${marks}) ORDER BY ${SEVERITY_ORDER}, check_name, url`).all(...wow.gone_ids);
  }
  const newIds = new Set(wow?.new_ids || []);
  return {
    ...summarize(r),
    markdown: r.body_md,
    findings: findings.map((f) => ({ ...f, is_new: newIds.has(f.id) })),
    week_over_week: wow && {
      previous: wow.previous,
      new: wow.new_ids.length,
      gone: wow.gone_ids.length,
      gone_findings: gone,
    },
  };
}

/** The fix list: findings across every report for a product. Default: open, most severe first. */
export async function listFindings(db, siteId, { status = 'open', severity = null, source = null, limit = 200 } = {}) {
  const where = ['site_id = ?'];
  const params = [siteId];
  if (status && status !== 'all') {
    if (!STATUSES.includes(status)) throw Object.assign(new Error('status must be open, fixed, ignored or all'), { status: 400 });
    where.push('status = ?');
    params.push(status);
  }
  if (severity) {
    if (!SEVERITIES.includes(severity)) throw Object.assign(new Error(`severity must be one of ${SEVERITIES.join(', ')}`), { status: 400 });
    where.push('severity = ?');
    params.push(severity);
  }
  if (source) {
    where.push('source = ?');
    params.push(source);
  }
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const rows = await db
    .prepare(`SELECT ${FINDING_COLS} FROM findings WHERE ${where.join(' AND ')} ORDER BY ${SEVERITY_ORDER}, first_seen, check_name, url LIMIT ?`)
    .all(...params, lim);
  const counts = await db.prepare('SELECT status, COUNT(*) AS n FROM findings WHERE site_id = ? GROUP BY status').all(siteId);
  return {
    counts: Object.fromEntries(STATUSES.map((s) => [s, counts.find((c) => c.status === s)?.n || 0])),
    findings: rows,
  };
}

/** Mark a finding open, fixed or ignored, with an optional note. */
export async function setFindingStatus(db, siteId, findingId, { status, note = null, by = null }) {
  if (!STATUSES.includes(status)) throw Object.assign(new Error('status must be open, fixed or ignored'), { status: 400 });
  const row = await db.prepare('SELECT id FROM findings WHERE id = ? AND site_id = ?').get(findingId, siteId);
  if (!row) return null;
  await db
    .prepare(`UPDATE findings SET status = ?, status_note = ?, status_by = ?, status_at = datetime('now') WHERE id = ?`)
    .run(status, note == null ? null : String(note).slice(0, 1000), by ? String(by).slice(0, 120) : null, row.id);
  return db.prepare(`SELECT ${FINDING_COLS} FROM findings WHERE id = ?`).get(row.id);
}

export async function deleteReport(db, siteId, reportId) {
  const r = await db.prepare('DELETE FROM reports WHERE id = ? AND site_id = ?').run(reportId, siteId);
  if (!r.changes) return false;
  // Findings no report lists any more go too.
  await db
    .prepare('DELETE FROM findings WHERE site_id = ? AND id NOT IN (SELECT finding_id FROM report_findings)')
    .run(siteId);
  return true;
}
