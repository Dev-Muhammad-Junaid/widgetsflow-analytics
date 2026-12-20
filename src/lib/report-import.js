import Anthropic from '@anthropic-ai/sdk';
import {
  saveReport,
  normalizeFindings,
  parseFindingsFromMarkdown,
  validateReportInput,
  MAX_BODY_BYTES,
} from './reports';

/**
 * Imports finished Claude Managed Agent runs as reports.
 *
 * Each entry maps one deployment to the product (by domain) its reports belong
 * to. To add an agent for another product, add a line here; if it lives in a
 * different Console workspace, give it its own `key_env` and set that secret.
 *
 * The key is a plain Claude API key created in that workspace (never the admin
 * key). On Cloudflare: `npx wrangler secret put ANTHROPIC_REPORTS_API_KEY`.
 */
export const REPORT_AGENTS = [
  {
    deployment_id: 'depl_013yd49kYoduv4p3j2DySdhz',
    name: 'widgetsflow-seo-weekly',
    workspace: 'Studio · Widgetsflow',
    site: 'widgetsflow.com',
    source: 'seo-agent',
    key_env: 'ANTHROPIC_REPORTS_API_KEY',
    report_file: /^seo-report-(\d{4}-\d{2}-\d{2})\.md$/i,
    findings_file: /^findings\.json$/i,
  },
];

export const MANAGED_AGENTS_BETA = 'managed-agents-2026-04-01';
const OPTS = { betas: [MANAGED_AGENTS_BETA] };
const RUNS_PER_AGENT = 5;

function defaultClient(agent, env) {
  const apiKey = env[agent.key_env];
  if (!apiKey) return null;
  return new Anthropic({ apiKey });
}

async function siteFor(db, domain) {
  const d = String(domain).toLowerCase().replace(/^www\./, '');
  return db
    .prepare(`SELECT id, domain FROM sites WHERE lower(domain) IN (?, ?) ORDER BY id LIMIT 1`)
    .get(d, `www.${d}`);
}

/** Done means terminated, or idle without waiting on an approval. */
export function runFinished(session) {
  if (!session) return false;
  if (session.status === 'terminated') return true;
  return session.status === 'idle' && session.stop_reason?.type !== 'requires_action';
}

function titleFrom(md, fallback) {
  const m = /^#\s+(.+?)\s*#*\s*$/m.exec(md || '');
  return (m ? m[1] : fallback).slice(0, 200);
}

function clipBody(md) {
  const bytes = new TextEncoder().encode(md);
  if (bytes.length <= MAX_BODY_BYTES) return md;
  const cut = new TextDecoder().decode(bytes.slice(0, MAX_BODY_BYTES - 200));
  return `${cut}\n\n_[Report cut at ${MAX_BODY_BYTES / 1024} KB on import.]_\n`;
}

/**
 * Import one session's report. Returns { status: 'imported'|'skipped', reason?, report? }.
 * Skips sessions already imported, still running, or without a Markdown report.
 */
export async function importSession(db, client, agent, site, sessionId) {
  const done = await db.prepare('SELECT id FROM reports WHERE site_id = ? AND external_ref = ?').get(site.id, sessionId);
  if (done) return { status: 'skipped', reason: 'already_imported', report_id: done.id };

  const session = await client.beta.sessions.retrieve(sessionId, OPTS);
  if (!runFinished(session)) return { status: 'skipped', reason: 'running' };

  let report = null;
  let findingsFile = null;
  for await (const f of client.beta.files.list({ scope_id: sessionId, ...OPTS })) {
    if (agent.report_file.test(f.filename) || (!report && /\.md$/i.test(f.filename))) {
      if (!report || agent.report_file.test(f.filename)) report = f;
    } else if (agent.findings_file?.test(f.filename)) {
      findingsFile = f;
    }
  }
  if (!report) return { status: 'skipped', reason: 'no_report_file' };

  const md = await (await client.beta.files.download(report.id, OPTS)).text();
  let findings = null;
  if (findingsFile) {
    try {
      findings = normalizeFindings(JSON.parse(await (await client.beta.files.download(findingsFile.id, OPTS)).text()));
    } catch (err) {
      console.error(`[reports] ${agent.name}: findings.json unreadable:`, err?.message || err);
    }
  }
  if (!findings || !findings.length) findings = parseFindingsFromMarkdown(md);

  const dateFromName = agent.report_file.exec(report.filename)?.[1];
  const date = dateFromName || String(session.created_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
  const cents = Number(session.usage?.list_cost?.amount ?? NaN);

  const { value, error } = validateReportInput(
    {
      source: agent.source,
      title: titleFrom(md, `${agent.name} ${date}`),
      date,
      markdown: clipBody(md),
      cost_usd: Number.isFinite(cents) ? cents / 100 : null,
      external_ref: sessionId,
      full: true,
    },
    { reservedOk: true }
  );
  if (error) return { status: 'skipped', reason: `invalid: ${error}` };
  value.findings = findings;
  const saved = await saveReport(db, site.id, value, { createdBy: `import:${agent.name}` });
  return { status: 'imported', report: saved, findings: findings.length };
}

/**
 * Pull finished runs of every configured deployment (or only those for one
 * site) and store their reports. Safe to run as often as wanted: imported
 * sessions are skipped.
 */
export async function importReports(db, { env = process.env, siteId = null, clientFor = defaultClient, agents = REPORT_AGENTS, budgetMs = 5 * 60 * 1000 } = {}) {
  const started = Date.now();
  const result = { imported: [], skipped: [], errors: [] };
  for (const agent of agents) {
    const site = await siteFor(db, agent.site);
    if (!site) {
      result.errors.push({ agent: agent.name, error: `no product with domain ${agent.site}` });
      continue;
    }
    if (siteId != null && String(site.id) !== String(siteId)) continue;
    const client = clientFor(agent, env);
    if (!client) {
      result.errors.push({ agent: agent.name, error: `${agent.key_env} is not set` });
      continue;
    }
    try {
      let n = 0;
      for await (const run of client.beta.deploymentRuns.list({ deployment_id: agent.deployment_id, ...OPTS })) {
        if (++n > RUNS_PER_AGENT || Date.now() - started > budgetMs) break;
        if (!run.session_id) {
          result.skipped.push({ agent: agent.name, run_id: run.id, reason: run.error?.type || 'no_session' });
          continue;
        }
        try {
          const r = await importSession(db, client, agent, site, run.session_id);
          const row = { agent: agent.name, session_id: run.session_id, ...(r.report ? { report_id: r.report.id, date: r.report.date, findings: r.findings } : {}), ...(r.reason ? { reason: r.reason } : {}) };
          (r.status === 'imported' ? result.imported : result.skipped).push(row);
        } catch (err) {
          result.errors.push({ agent: agent.name, session_id: run.session_id, error: err?.message || String(err) });
        }
      }
    } catch (err) {
      result.errors.push({ agent: agent.name, error: err?.message || String(err) });
    }
  }
  return result;
}

/** The configured agents for a product, for the Reports tab. No secrets. */
export async function agentsForSite(db, siteId, { env = process.env, agents = REPORT_AGENTS } = {}) {
  const out = [];
  for (const a of agents) {
    const site = await siteFor(db, a.site);
    if (site && String(site.id) === String(siteId)) {
      out.push({ name: a.name, workspace: a.workspace, source: a.source, key_set: Boolean(env[a.key_env]), key_env: a.key_env });
    }
  }
  return out;
}
