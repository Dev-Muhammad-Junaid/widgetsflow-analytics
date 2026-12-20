import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createTestDb, seedUserAndSite, mockReqRes } from './helpers/db';

let client;
let authUser = null;

vi.mock('@/lib/db', () => ({ getDb: async () => client }));
vi.mock('@/lib/auth', () => ({ getAuthUser: () => authUser }));

const tokens = await import('@/lib/agent-tokens');
const reports = await import('@/lib/reports');
const md = await import('@/lib/markdown');
const imp = await import('@/lib/report-import');
const { default: agentIndex } = await import('@/pages/api/agent/index');
const { default: agentReports } = await import('@/pages/api/agent/reports/index');
const { default: agentReport } = await import('@/pages/api/agent/reports/[reportId]');
const { default: agentFindings } = await import('@/pages/api/agent/findings/index');
const { default: agentFinding } = await import('@/pages/api/agent/findings/[findingId]');
const { default: summaryHandler } = await import('@/pages/api/agent/summary');
const { default: siteReports } = await import('@/pages/api/sites/[id]/reports/index');
const { default: siteFinding } = await import('@/pages/api/sites/[id]/findings/[findingId]');
const { default: tokensHandler } = await import('@/pages/api/sites/[id]/agent-tokens/index');
const { CRON_ROUTES } = await import('../cron-routes.js');

const SAMPLE = fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/reports/seo-report-sample.md'), 'utf8');

async function call(handler, opts) {
  const { req, res } = mockReqRes(opts);
  await handler(req, res);
  return res;
}
const bearer = (token) => ({ authorization: `Bearer ${token}` });

describe('markdown parsing (untrusted reports)', () => {
  it('keeps HTML as text and drops unsafe links', () => {
    const blocks = md.parseMarkdown(SAMPLE);
    const json = JSON.stringify(blocks);
    expect(json).toContain("<script>alert('x')</script>");
    expect(json).not.toContain('javascript:');
    expect(blocks.find((b) => b.t === 'p' && md.inlineText(b.c).includes('click me'))).toBeTruthy();
    expect(md.safeHref('javascript:alert(1)')).toBeNull();
    expect(md.safeHref('data:text/html,x')).toBeNull();
    expect(md.safeHref('https://example.com')).toBe('https://example.com');
  });

  it('parses headings, tables, lists, inline marks and bare URLs', () => {
    const blocks = md.parseMarkdown(SAMPLE);
    expect(blocks[0]).toMatchObject({ t: 'h', level: 1 });
    const tables = blocks.filter((b) => b.t === 'table');
    expect(tables.length).toBe(4);
    expect(tables[1].rows[0].length).toBe(8);
    const list = blocks.find((b) => b.t === 'ul' && b.items.some((i) => i.sub.length));
    expect(list.items[1].sub.map(md.inlineText)).toEqual(['legacy_url_404: 2', 'title_too_long: 1']);
    const inline = md.parseInline('**bold** and *it* and `x<y>` see https://example.com/a. and snake_case_name');
    expect(inline.map((n) => n.t)).toEqual(['strong', 'text', 'em', 'text', 'code', 'text', 'link', 'text']);
    expect(inline[6].href).toBe('https://example.com/a');
    expect(md.inlineText(inline)).toContain('snake_case_name');
    expect(md.outline(blocks).map((h) => h.text)).toContain('6. All findings');
  });
});

describe('findings', () => {
  it('reads the SEO agent "All findings" tables', () => {
    const f = reports.parseFindingsFromMarkdown(SAMPLE);
    expect(f.length).toBe(4);
    expect(f[0]).toMatchObject({ check: 'decaying_page_low_ctr', url: 'https://example.com/blog/top-post/', severity: 'high', status: 'open', first_seen: '2026-12-15' });
    expect(f[0].key).toBe('decaying_page_low_ctr:https://example.com/blog/top-post/');
    expect(f[3]).toMatchObject({ check: 'title_too_long', severity: 'low', first_seen: '2026-12-08' });
  });

  it('normalizes the shapes bots write', () => {
    const f = reports.normalizeFindings({ findings: [{ id: 'x1', type: 'perf', page: '/a', priority: 'warning', recommendation: 'do it', status: 'resolved' }, { nothing: 1 }, { id: 'x1', detail: 'dup' }] });
    expect(f).toEqual([expect.objectContaining({ key: 'x1', check: 'perf', url: '/a', severity: 'medium', fix: 'do it', status: 'fixed' })]);
  });
});

describe('reports store', () => {
  let siteId;
  beforeEach(async () => {
    client = createTestDb();
    ({ siteId } = await seedUserAndSite(client));
  });

  const base = (date, findings, extra = {}) => ({ source: 'seo-agent', title: `Audit ${date}`, report_date: date, body_md: `# Audit ${date}`, findings, full: true, ...extra });
  const F = (check, url, extra = {}) => ({ check, url, severity: 'medium', status: 'open', key: `${check}:${url}`, ...extra });

  it('tracks first_seen, week-over-week and closes what a full audit no longer lists', async () => {
    const r1 = await reports.saveReport(client, siteId, base('2026-12-08', [F('a', '/1'), F('b', '/2')]));
    const r2 = await reports.saveReport(client, siteId, base('2026-12-15', [F('a', '/1'), F('c', '/3')]));

    const list = await reports.listReports(client, siteId);
    expect(list.map((r) => [r.id, r.findings, r.new_findings, r.gone_findings])).toEqual([[r2.id, 2, 1, 1], [r1.id, 2, 2, 0]]);

    const detail = await reports.getReport(client, siteId, r2.id);
    expect(detail.week_over_week).toMatchObject({ previous: { id: r1.id, date: '2026-12-08' }, new: 1, gone: 1 });
    expect(detail.week_over_week.gone_findings[0].url).toBe('/2');
    expect(detail.findings.find((f) => f.url === '/3').is_new).toBe(true);
    expect(detail.findings.find((f) => f.url === '/1')).toMatchObject({ is_new: false, first_seen: '2026-12-08' });

    const fixList = await reports.listFindings(client, siteId);
    expect(fixList.counts).toEqual({ open: 2, fixed: 1, ignored: 0 });
    const closed = (await reports.listFindings(client, siteId, { status: 'fixed' })).findings[0];
    expect(closed).toMatchObject({ url: '/2', status_note: 'Not in the 2026-12-15 report' });
  });

  it('importing an older report never closes newer findings', async () => {
    await reports.saveReport(client, siteId, base('2026-12-15', [F('a', '/1'), F('c', '/3')]));
    await reports.saveReport(client, siteId, base('2026-12-08', [F('a', '/1')]));
    expect((await reports.listFindings(client, siteId)).counts).toEqual({ open: 2, fixed: 0, ignored: 0 });
  });

  it('reopens a finding marked fixed when a later report still sees it; ignored stays ignored', async () => {
    await reports.saveReport(client, siteId, base('2026-12-08', [F('a', '/1'), F('b', '/2')]));
    const { findings } = await reports.listFindings(client, siteId);
    const a = findings.find((f) => f.url === '/1');
    const b = findings.find((f) => f.url === '/2');
    await client.raw.prepare(`UPDATE findings SET status = 'fixed', status_at = '2026-12-10 09:00:00' WHERE id = ?`).run(a.id);
    await reports.setFindingStatus(client, siteId, b.id, { status: 'ignored', note: 'by design' });
    await reports.saveReport(client, siteId, base('2026-12-15', [F('a', '/1'), F('b', '/2')]));
    const after = (await reports.listFindings(client, siteId, { status: 'all' })).findings;
    expect(after.find((f) => f.id === a.id)).toMatchObject({ status: 'open', status_note: 'Still in the 2026-12-15 report' });
    expect(after.find((f) => f.id === b.id)).toMatchObject({ status: 'ignored', status_note: 'by design' });
  });

  it('validates input and limits size', () => {
    expect(reports.validateReportInput({ title: 'x', markdown: 'y' }).value).toMatchObject({ source: 'agent', title: 'x', body_md: 'y' });
    expect(reports.validateReportInput({ title: 'x', markdown: 'y', source: 'seo-agent' }).error).toMatch(/reserved/);
    expect(reports.validateReportInput({ title: 'x', markdown: 'y', source: 'Bad Source!' }).error).toMatch(/source/);
    expect(reports.validateReportInput({ title: 'x', markdown: 'y', date: '2026-02-30' }).error).toMatch(/date/);
    expect(reports.validateReportInput({ title: 'x', markdown: 'é'.repeat(reports.MAX_BODY_BYTES / 2 + 1) }).error).toMatch(/larger/);
    expect(reports.validateReportInput({ title: 'x', markdown: 'y', findings: new Array(reports.MAX_FINDINGS + 1).fill({ id: 1 }) }).error).toMatch(/at most/);
    expect(reports.validateReportInput({ title: '', markdown: 'y' }).error).toMatch(/title/);
  });
});

describe('agent reports API', () => {
  let siteId, userId, readToken, writeToken, otherToken;
  beforeEach(async () => {
    client = createTestDb();
    authUser = null;
    ({ siteId, userId } = await seedUserAndSite(client, { domain: 'distract.app' }));
    readToken = (await tokens.createAgentToken({ siteId, userId, name: 'reader' })).token;
    writeToken = (await tokens.createAgentToken({ siteId, userId, name: 'grok-bot', write: true })).token;
    const other = await seedUserAndSite(client, { domain: 'other.app' });
    otherToken = (await tokens.createAgentToken({ siteId: other.siteId, userId: other.userId, name: 'x', write: true })).token;
  });

  const post = (token, body) => call(agentReports, { method: 'POST', headers: bearer(token), body });

  it('read-only tokens can read but not write; existing tokens default to read', async () => {
    expect(client.raw.prepare('SELECT scopes FROM agent_tokens WHERE name = ?').get('reader').scopes).toBe('read');
    const res = await post(readToken, { title: 'x', markdown: 'y' });
    expect(res.statusCode).toBe(403);
    expect(res.headers['www-authenticate']).toMatch(/insufficient_scope/);
    expect((await call(agentReports, { headers: bearer(readToken) })).statusCode).toBe(200);
    // Old read-only endpoints still refuse every other method, even for a write token.
    expect((await call(summaryHandler, { method: 'POST', headers: bearer(writeToken) })).statusCode).toBe(405);
    expect((await call(agentReports, { method: 'DELETE', headers: bearer(writeToken) })).statusCode).toBe(405);
    const idx = await call(agentIndex, { headers: bearer(writeToken) });
    expect(idx.body).toMatchObject({ read_only: false, scopes: ['read', 'write'] });
    expect(idx.body.endpoints['/api/agent/reports']).toBeTruthy();
    expect((await call(agentIndex, { headers: bearer(readToken) })).body.read_only).toBe(true);
  });

  it('a write token saves, lists, reads and updates reports for its own product only', async () => {
    const created = await post(writeToken, {
      source: 'grok-bot',
      title: 'Distract: listing check',
      date: '2026-12-18',
      markdown: '# Listing\n\n<img src=x onerror=alert(1)>',
      external_ref: 'grok-run-1',
      findings: [{ id: 'subtitle', detail: 'Subtitle repeats the title', severity: 'high', fix: 'Use "Block distracting sites"' }],
      cost_usd: 0.12,
    });
    expect(created.statusCode).toBe(201);
    const id = created.body.report.id;
    expect(client.raw.prepare('SELECT body_md, created_by FROM reports WHERE id = ?').get(id)).toMatchObject({
      body_md: '# Listing\n\n<img src=x onerror=alert(1)>',
      created_by: expect.stringMatching(/^token:\d+:grok-bot$/),
    });

    // Same external_ref updates instead of duplicating.
    const again = await post(writeToken, { source: 'grok-bot', title: 'Distract: listing check v2', markdown: 'v2', external_ref: 'grok-run-1' });
    expect(again.statusCode).toBe(200);
    expect(again.body.report.id).toBe(id);

    const list = await call(agentReports, { headers: bearer(readToken) });
    expect(list.body.reports).toEqual([expect.objectContaining({ id, title: 'Distract: listing check v2', source: 'grok-bot', findings: 1 })]);

    const one = await call(agentReport, { query: { reportId: String(id) }, headers: bearer(readToken) });
    expect(one.body.report).toMatchObject({ markdown: 'v2', findings: [expect.objectContaining({ finding_key: 'subtitle', severity: 'high' })] });

    const patched = await call(agentReport, { method: 'PATCH', query: { reportId: String(id) }, headers: bearer(writeToken), body: { title: 'Renamed' } });
    expect(patched.body.report).toMatchObject({ title: 'Renamed', source: 'grok-bot' });

    // Another product's token sees nothing and can't change it.
    expect((await call(agentReport, { query: { reportId: String(id) }, headers: bearer(otherToken) })).statusCode).toBe(404);
    expect((await call(agentReport, { method: 'PATCH', query: { reportId: String(id) }, headers: bearer(otherToken), body: { title: 'x' } })).statusCode).toBe(404);
    expect((await call(agentReports, { headers: bearer(otherToken) })).body.reports).toEqual([]);
  });

  it('refuses reserved sources, bad bodies and imported-report edits', async () => {
    expect((await post(writeToken, { source: 'seo-agent', title: 'x', markdown: 'y' })).statusCode).toBe(400);
    expect((await post(writeToken, { title: 'x' })).statusCode).toBe(400);
    const r = await reports.saveReport(client, siteId, { source: 'seo-agent', title: 'Imported', report_date: '2026-12-15', body_md: 'x', external_ref: 'sesn_1' });
    expect((await call(agentReport, { method: 'PATCH', query: { reportId: String(r.id) }, headers: bearer(writeToken), body: { title: 'x' } })).statusCode).toBe(403);
    expect((await post(writeToken, { source: 'grok-bot', title: 'x', markdown: 'y', external_ref: 'sesn_1' })).statusCode).toBe(409);
  });

  it('lists open findings and lets a write token mark them', async () => {
    await reports.saveReport(client, siteId, reports.validateReportInput({ source: 'seo-agent', title: 'Audit', date: '2026-12-15', markdown: SAMPLE, findings: reports.parseFindingsFromMarkdown(SAMPLE) }, { reservedOk: true }).value);
    const open = await call(agentFindings, { headers: bearer(readToken) });
    expect(open.body.counts).toEqual({ open: 4, fixed: 0, ignored: 0 });
    expect(open.body.findings[0].severity).toBe('high');
    const target = open.body.findings[1];

    expect((await call(agentFinding, { method: 'PATCH', query: { findingId: String(target.id) }, headers: bearer(readToken), body: { status: 'fixed' } })).statusCode).toBe(403);
    expect((await call(agentFinding, { method: 'PATCH', query: { findingId: String(target.id) }, headers: bearer(otherToken), body: { status: 'fixed' } })).statusCode).toBe(404);
    expect((await call(agentFinding, { method: 'PATCH', query: { findingId: String(target.id) }, headers: bearer(writeToken), body: { status: 'done' } })).statusCode).toBe(400);
    const ok = await call(agentFinding, { method: 'PATCH', query: { findingId: String(target.id) }, headers: bearer(writeToken), body: { status: 'fixed', note: 'PR #12' } });
    expect(ok.body.finding).toMatchObject({ status: 'fixed', status_note: 'PR #12', status_by: expect.stringMatching(/^token:/) });

    const detail = await call(agentFinding, { query: { findingId: String(target.id) }, headers: bearer(readToken) });
    expect(detail.body.reports.length).toBe(1);
    expect((await call(agentFindings, { query: { status: 'fixed' }, headers: bearer(readToken) })).body.findings.length).toBe(1);
    expect((await call(agentFindings, { query: { status: 'bogus' }, headers: bearer(readToken) })).statusCode).toBe(400);
  });

  it('dashboard: tokens can be created with write access, findings marked, reports pasted', async () => {
    authUser = { userId };
    const created = await call(tokensHandler, { method: 'POST', query: { id: String(siteId) }, body: { name: 'bot', write: true } });
    expect(created.body.record.scopes).toBe('read,write');
    const plain = await call(tokensHandler, { method: 'POST', query: { id: String(siteId) }, body: { name: 'r', write: 'yes' } });
    expect(plain.body.record.scopes).toBe('read');

    const added = await call(siteReports, { method: 'POST', query: { id: String(siteId) }, body: { action: 'add', title: 'Notes', markdown: 'hello', source: 'seo-agent', findings: [{ id: 'n1', detail: 'x' }] } });
    expect(added.statusCode).toBe(201);
    expect(added.body.report.source).toBe('manual');
    const page = await call(siteReports, { query: { id: String(siteId) } });
    expect(page.body.reports.length).toBe(1);
    expect(page.body.fix_list.counts.open).toBe(1);
    const fid = page.body.fix_list.findings[0].id;
    const marked = await call(siteFinding, { method: 'PATCH', query: { id: String(siteId), findingId: String(fid) }, body: { status: 'ignored' } });
    expect(marked.body.finding.status).toBe('ignored');

    authUser = { userId: 99999 };
    expect((await call(siteReports, { query: { id: String(siteId) } })).statusCode).toBe(404);
  });
});

describe('Managed Agent import', () => {
  let siteId;
  beforeEach(async () => {
    client = createTestDb();
    ({ siteId } = await seedUserAndSite(client, { domain: 'widgetsflow.com' }));
  });

  function fakeClient({ runs, sessions, files }) {
    const calls = { download: [] };
    const iter = (arr) => ({ async *[Symbol.asyncIterator]() { yield* arr; } });
    return {
      calls,
      beta: {
        deploymentRuns: { list: (p) => { expect(p.betas).toEqual([imp.MANAGED_AGENTS_BETA]); return iter(runs); } },
        sessions: { retrieve: async (id) => sessions[id] },
        files: {
          list: (p) => iter(files[p.scope_id] || []),
          download: async (id) => { calls.download.push(id); return { text: async () => files.content[id] }; },
        },
      },
    };
  }

  const AGENT = imp.REPORT_AGENTS[0];

  it('imports finished runs once, with findings, cost and date; skips running ones', async () => {
    const fake = fakeClient({
      runs: [{ id: 'run_2', session_id: 'sesn_running' }, { id: 'run_1', session_id: 'sesn_done' }, { id: 'run_0', session_id: null, error: { type: 'budget_exceeded' } }],
      sessions: {
        sesn_running: { id: 'sesn_running', status: 'running' },
        sesn_done: { id: 'sesn_done', status: 'idle', stop_reason: { type: 'end_turn' }, created_at: '2026-12-15T04:00:02Z', usage: { list_cost: { amount: '187', currency: 'USD' } } },
      },
      files: {
        sesn_done: [{ id: 'file_md', filename: 'seo-report-2026-12-15.md' }, { id: 'file_json', filename: 'findings.json' }],
        content: { file_md: SAMPLE, file_json: 'not json' },
      },
    });
    const env = { ANTHROPIC_REPORTS_API_KEY: 'test-key' };
    const out = await imp.importReports(client, { env, clientFor: () => fake });
    expect(out.errors).toEqual([]);
    expect(out.imported).toEqual([expect.objectContaining({ session_id: 'sesn_done', date: '2026-12-15', findings: 4 })]);
    expect(out.skipped.map((s) => s.reason).sort()).toEqual(['budget_exceeded', 'running']);
    const row = client.raw.prepare('SELECT * FROM reports').get();
    expect(row).toMatchObject({ site_id: siteId, source: 'seo-agent', title: 'example.com SEO audit: 2026-12-15', report_date: '2026-12-15', cost_usd: 1.87, external_ref: 'sesn_done', created_by: 'import:widgetsflow-seo-weekly' });

    const again = await imp.importReports(client, { env, clientFor: () => fake });
    expect(again.imported).toEqual([]);
    expect(again.skipped.find((s) => s.session_id === 'sesn_done').reason).toBe('already_imported');
    expect(fake.calls.download.filter((d) => d === 'file_md').length).toBe(1);
  });

  it('prefers findings.json when the run wrote one', async () => {
    const fake = fakeClient({
      runs: [{ id: 'run_1', session_id: 's1' }],
      sessions: { s1: { status: 'terminated', created_at: '2026-12-22T04:00:00Z' } },
      files: { s1: [{ id: 'md', filename: 'seo-report-2026-12-22.md' }, { id: 'js', filename: 'findings.json' }], content: { md: '# Audit', js: JSON.stringify({ findings: [{ check: 'x', url: '/a', severity: 'high' }] }) } },
    });
    const out = await imp.importReports(client, { env: { ANTHROPIC_REPORTS_API_KEY: 'k' }, clientFor: () => fake });
    expect(out.imported[0].findings).toBe(1);
  });

  it('reports a missing key or product instead of failing', async () => {
    const out = await imp.importReports(client, { env: {} });
    expect(out.errors).toEqual([{ agent: AGENT.name, error: 'ANTHROPIC_REPORTS_API_KEY is not set' }]);
    expect(await imp.agentsForSite(client, siteId, { env: {} })).toEqual([expect.objectContaining({ name: AGENT.name, key_set: false })]);
    client = createTestDb();
    const none = await imp.importReports(client, { env: { ANTHROPIC_REPORTS_API_KEY: 'k' }, clientFor: () => { throw new Error('should not be called'); } });
    expect(none.errors[0].error).toMatch(/no product/);
  });

  it('runs daily after the Growth sync', () => {
    expect(CRON_ROUTES['45 5 * * *']).toContain('/api/cron/reports-import');
  });
});
