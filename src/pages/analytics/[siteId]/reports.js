import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { pageTitle } from '@/lib/brand';
import DashboardLayout from '@/components/layout/DashboardLayout';
import Markdown from '@/components/reports/Markdown';
import { useSites } from '@/hooks/useSites';

const SOURCE_LABELS = { 'seo-agent': 'SEO agent', 'grok-bot': 'Grok Bot', manual: 'Manual', agent: 'Agent' };
const sourceLabel = (s) => SOURCE_LABELS[s] || s;
const day = (iso) =>
  iso ? new Date(String(iso).length <= 10 ? `${iso}T00:00:00Z` : String(iso).replace(' ', 'T') + 'Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—';
const money = (n) => (n == null ? null : `$${Number(n).toFixed(2)}`);
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
const STATUS_VIEWS = [
  { key: 'open', label: 'Open' },
  { key: 'fixed', label: 'Fixed' },
  { key: 'ignored', label: 'Ignored' },
  { key: 'all', label: 'All' },
];

function shortUrl(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    return (u.pathname + u.search) || '/';
  } catch {
    return url;
  }
}

async function send(url, method, body) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'Something went wrong');
  return json;
}

export default function ReportsPage() {
  const router = useRouter();
  const { siteId } = router.query;
  const { sites } = useSites();
  const site = sites?.find((s) => String(s.id) === String(siteId));
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const view = router.query.view === 'fixes' ? 'fixes' : router.query.view === 'add' ? 'add' : 'reports';
  const go = (v, extra = {}) => router.replace({ pathname: router.pathname, query: { siteId, ...(v === 'reports' ? {} : { view: v }), ...extra } }, undefined, { shallow: true });

  const load = useCallback(async () => {
    if (!siteId) return;
    const res = await fetch(`/api/sites/${siteId}/reports`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setError(body.error || 'Could not load reports');
    setError('');
    setData(body);
  }, [siteId]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (label, fn, done) => {
    setBusy(label);
    setError('');
    setNote('');
    try {
      const r = await fn();
      if (done) setNote(typeof done === 'function' ? done(r) : done);
      await load();
      return r;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy('');
    }
  };

  const latest = data?.reports?.[0];
  const counts = data?.fix_list?.counts;
  const agents = data?.agents || [];

  return (
    <>
      <Head><title>{pageTitle('Reports', site?.name)}</title></Head>
      <DashboardLayout siteId={siteId} siteName={site?.name} siteDomain={site?.domain} flush>
        {(error || note) && (
          <div style={{ padding: '16px 24px 0' }}>
            {error && <div className="sp-notice is-error" role="alert">{error}</div>}
            {note && <div className="sp-notice" role="status">{note}</div>}
          </div>
        )}
        {!data && !error && <div className="loading-inline"><div className="loading-spinner" /></div>}
        {data && (
          <>
            <div className="sp-stats" style={{ borderBottom: '1px solid var(--rule)' }}>
              <Stat label="Latest report" value={latest ? day(latest.date) : '—'} note={latest ? `${sourceLabel(latest.source)} · ${data.reports.length} report${data.reports.length === 1 ? '' : 's'}` : 'None yet'} small />
              <Stat label="Open fixes" value={counts?.open ?? 0} note={`${counts?.fixed ?? 0} fixed · ${counts?.ignored ?? 0} ignored`} />
              <Stat label="New in latest" value={latest?.previous_report_id ? latest.new_findings : '—'} note={latest?.previous_report_id ? 'vs the previous report' : latest?.findings ? 'first report with findings' : 'no findings'} />
              <Stat label="Gone since previous" value={latest?.previous_report_id ? latest.gone_findings : '—'} note={latest?.previous_report_id ? 'no longer reported' : 'needs a second report'} />
            </div>

            <div className="sp-section rp-toolbar">
              <nav className="sp-chips" aria-label="Report views">
                <button type="button" className="sp-chip" aria-pressed={view === 'reports'} onClick={() => go('reports')}>Reports</button>
                <button type="button" className="sp-chip" aria-pressed={view === 'fixes'} onClick={() => go('fixes')}>Fix list{counts?.open ? ` · ${counts.open}` : ''}</button>
                <button type="button" className="sp-chip" aria-pressed={view === 'add'} onClick={() => go('add')}>+ Add report</button>
              </nav>
              {agents.length > 0 && (
                <div className="sp-row-actions">
                  <span className="sp-meta sp-muted">
                    {agents.map((a) => a.name).join(', ')}
                    {agents.some((a) => !a.key_set) && ' · API key not set'}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={Boolean(busy) || agents.every((a) => !a.key_set)}
                    title={agents.every((a) => !a.key_set) ? `Set ${agents[0].key_env} as a Worker secret first` : 'Pull finished agent runs now'}
                    onClick={() =>
                      act('import', () => send(`/api/sites/${siteId}/reports`, 'POST', { action: 'import' }), (r) =>
                        r.errors?.length ? `Import: ${r.errors.map((e) => e.error).join('; ')}` : r.imported.length ? `Imported ${r.imported.length} report${r.imported.length === 1 ? '' : 's'}.` : 'No new finished runs.'
                      )
                    }
                  >
                    {busy === 'import' ? 'Importing…' : 'Import now'}
                  </button>
                </div>
              )}
            </div>

            {view === 'reports' && <Reports data={data} siteId={siteId} selected={router.query.report} pick={(id) => go('reports', { report: id })} act={act} busy={busy} />}
            {view === 'fixes' && <FixList siteId={siteId} fixList={data.fix_list} act={act} busy={busy} />}
            {view === 'add' && <AddReport siteId={siteId} act={act} busy={busy} done={(id) => go('reports', { report: id })} />}
          </>
        )}
      </DashboardLayout>
    </>
  );
}

function Stat({ label, value, note, small }) {
  return (
    <div className="sp-stat">
      <span className="sp-meta sp-muted">{label}</span>
      <b style={small ? { fontSize: 'clamp(28px, 2.8vw, 40px)' } : undefined}>{value}</b>
      {note && <span className="sp-meta sp-muted">{note}</span>}
    </div>
  );
}

function Severity({ value }) {
  return <span className={`sp-pill rp-sev is-${value}`}>{value}</span>;
}

function Reports({ data, siteId, selected, pick, act, busy }) {
  const list = data.reports;
  const id = selected && list.some((r) => String(r.id) === String(selected)) ? selected : list[0]?.id;
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!id) return;
    let live = true;
    setLoading(true);
    fetch(`/api/sites/${siteId}/reports/${id}`)
      .then((r) => r.json())
      .then((b) => live && setReport(b.report || null))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [id, siteId, data]);

  if (!list.length) {
    return (
      <section className="sp-section" style={{ borderTop: '1px solid var(--rule)' }}>
        <h2 className="sp-h2">No reports yet</h2>
        <p className="sp-muted" style={{ maxWidth: 640 }}>
          Reports arrive three ways: finished Claude Managed Agent runs are imported every morning (the SEO agent runs Mondays), bots post them with a write token
          (<code>POST /api/agent/reports</code>), or you paste one under <b>+ Add report</b>.
        </p>
      </section>
    );
  }

  return (
    <div className="rp-layout">
      <nav className="rp-list" aria-label="Reports by date">
        {list.map((r) => (
          <button key={r.id} type="button" className="rp-item" aria-current={String(r.id) === String(id) ? 'true' : undefined} onClick={() => pick(r.id)}>
            <span className="rp-item-top">
              <span className="sp-meta">{day(r.date)}</span>
              <span className={`sp-pill rp-src is-${r.source}`}>{sourceLabel(r.source)}</span>
            </span>
            <span className="rp-item-title">{r.title}</span>
            <span className="sp-meta sp-muted">
              {r.findings ? `${r.findings} findings` : 'No findings'}
              {r.previous_report_id && r.new_findings ? <> · <span className="sp-down">+{r.new_findings} new</span></> : null}
              {r.gone_findings ? <> · <span className="sp-up">−{r.gone_findings} gone</span></> : null}
            </span>
          </button>
        ))}
      </nav>
      <article className="rp-doc" aria-busy={loading}>
        {!report && loading && <div className="loading-inline"><div className="loading-spinner" /></div>}
        {report && (
          <>
            <header className="rp-doc-head">
              <div className="sp-kicker">{sourceLabel(report.source)} · {day(report.date)}</div>
              <h1 className="sp-display rp-title">{report.title}</h1>
              <p className="sp-meta sp-muted" style={{ margin: 0 }}>
                {[report.findings.length ? `${report.findings.length} findings` : null, money(report.cost_usd) && `cost ${money(report.cost_usd)}`, `${Math.max(1, Math.round((report.size_bytes || 0) / 1024))} KB`, report.created_by?.startsWith('import:') ? `imported from ${report.created_by.slice(7)}` : null]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </header>
            {report.week_over_week && <WeekOverWeek report={report} />}
            <Markdown source={report.markdown} skipFirstH1 />
            {report.source === 'manual' && (
              <p style={{ marginTop: 32 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={Boolean(busy)}
                  onClick={() => confirm('Delete this report?') && act('delete', () => send(`/api/sites/${siteId}/reports/${report.id}`, 'DELETE'), 'Report deleted.')}
                >
                  Delete report
                </button>
              </p>
            )}
          </>
        )}
      </article>
    </div>
  );
}

function WeekOverWeek({ report }) {
  const w = report.week_over_week;
  const fresh = report.findings.filter((f) => f.is_new);
  const [open, setOpen] = useState(false);
  return (
    <section className="rp-wow" aria-label="Week over week">
      <div className="rp-wow-row">
        <div><span className="sp-meta sp-muted">Compared with</span><b>{w.previous ? day(w.previous.date) : '—'}</b>{!w.previous && <span className="sp-meta sp-muted">first report with findings</span>}</div>
        <div><span className="sp-meta sp-muted">New</span><b className={w.previous && w.new ? 'sp-down' : ''}>{w.previous ? w.new : '—'}</b></div>
        <div><span className="sp-meta sp-muted">Gone</span><b className={w.gone ? 'sp-up' : ''}>{w.previous ? w.gone : '—'}</b></div>
        <div><span className="sp-meta sp-muted">Still open</span><b>{report.findings.filter((f) => f.status === 'open').length}</b></div>
      </div>
      {w.previous && (fresh.length > 0 || w.gone_findings.length > 0) && (
        <button type="button" className="sp-link sp-meta rp-wow-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? 'Hide' : 'Show'} what changed
        </button>
      )}
      {open && (
        <div className="rp-wow-lists">
          {w.previous && fresh.length > 0 && (
            <div>
              <div className="sp-meta sp-muted">New this report</div>
              <ul>{fresh.slice(0, 50).map((f) => <li key={f.id}><Severity value={f.severity} /> {f.check_name} <span className="sp-muted">{shortUrl(f.url)}</span></li>)}</ul>
            </div>
          )}
          {w.gone_findings.length > 0 && (
            <div>
              <div className="sp-meta sp-muted">Gone since {day(w.previous?.date)}</div>
              <ul>{w.gone_findings.slice(0, 50).map((f) => <li key={f.id}><Severity value={f.severity} /> {f.check_name} <span className="sp-muted">{shortUrl(f.url)}</span></li>)}</ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function FixList({ siteId, fixList, act, busy }) {
  const [status, setStatus] = useState('open');
  const [severity, setSeverity] = useState('');
  const [openRow, setOpenRow] = useState(null);
  const rows = useMemo(
    () => fixList.findings.filter((f) => (status === 'all' || f.status === status) && (!severity || f.severity === severity)),
    [fixList, status, severity]
  );
  const groups = useMemo(() => {
    const m = new Map();
    for (const f of rows) {
      const k = f.check_name || 'Other';
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(f);
    }
    return [...m.entries()];
  }, [rows]);

  const mark = (f, next) =>
    act(`f${f.id}`, () => send(`/api/sites/${siteId}/findings/${f.id}`, 'PATCH', { status: next }), `Marked ${f.check_name || 'finding'} ${next}.`);

  return (
    <section className="sp-section" style={{ borderTop: '1px solid var(--rule)' }}>
      <div className="sp-section-head">
        <div>
          <div className="sp-kicker">Across every report</div>
          <h2 className="sp-h2">Fix list</h2>
        </div>
        <p className="sp-meta sp-muted" style={{ margin: 0, maxWidth: 440 }}>
          One row per issue, however many reports listed it. A full audit that no longer finds an issue closes it; one you marked fixed reopens if a later report still sees it.
        </p>
      </div>
      <div className="rp-filters">
        <div className="sp-chips" role="group" aria-label="Status">
          {STATUS_VIEWS.map((s) => (
            <button key={s.key} type="button" className="sp-chip" aria-pressed={status === s.key} onClick={() => setStatus(s.key)}>
              {s.label}{s.key !== 'all' ? ` · ${fixList.counts[s.key]}` : ''}
            </button>
          ))}
        </div>
        <div className="sp-chips" role="group" aria-label="Severity">
          <button type="button" className="sp-chip" aria-pressed={!severity} onClick={() => setSeverity('')}>Any severity</button>
          {SEVERITIES.filter((s) => fixList.findings.some((f) => f.severity === s)).map((s) => (
            <button key={s} type="button" className="sp-chip" aria-pressed={severity === s} onClick={() => setSeverity(s)}>{s}</button>
          ))}
        </div>
      </div>
      {!rows.length && <p className="sp-muted">Nothing here.</p>}
      {groups.map(([check, items]) => (
        <div key={check} className="rp-group">
          <h3 className="sp-meta rp-group-head">{check} <span className="sp-muted">({items.length})</span></h3>
          <div className="sp-table-wrap">
            <table className="sp-table rp-fix-table">
              <thead>
                <tr className="sp-meta">
                  <th style={{ width: 90 }}>Severity</th>
                  <th>Page / issue</th>
                  <th style={{ width: 120 }}>First seen</th>
                  <th style={{ width: 210 }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {items.map((f) => (
                  <tr key={f.id}>
                    <td><Severity value={f.severity} /></td>
                    <td>
                      <button type="button" className="rp-fix-toggle" aria-expanded={openRow === f.id} onClick={() => setOpenRow(openRow === f.id ? null : f.id)}>
                        <span className="sp-url" title={f.url || ''}>{f.url ? shortUrl(f.url) : f.detail?.slice(0, 90) || f.finding_key}</span>
                      </button>
                      {openRow === f.id && (
                        <div className="rp-fix-detail">
                          {f.url && <p className="sp-meta"><a href={/^https?:\/\//i.test(f.url) ? f.url : undefined} target="_blank" rel="noopener noreferrer nofollow">{f.url}</a></p>}
                          {f.detail && <p><b>What is wrong.</b> {f.detail}</p>}
                          {f.fix && <p><b>Fix.</b> {f.fix}</p>}
                          <p className="sp-meta sp-muted">Last seen {day(f.last_seen)} · {f.source}{f.status_note ? ` · ${f.status_note}` : ''}{f.status_by ? ` (${f.status_by})` : ''}</p>
                        </div>
                      )}
                    </td>
                    <td className="sp-meta">{day(f.first_seen)}</td>
                    <td>
                      <div className="sp-chips rp-status" role="group" aria-label="Set status">
                        {['open', 'fixed', 'ignored'].map((s) => (
                          <button key={s} type="button" className="sp-chip" aria-pressed={f.status === s} disabled={Boolean(busy)} onClick={() => f.status !== s && mark(f, s)}>
                            {s}
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </section>
  );
}

function AddReport({ siteId, act, busy, done }) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [markdown, setMarkdown] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    const r = await act('add', () => send(`/api/sites/${siteId}/reports`, 'POST', { action: 'add', title, date, markdown }), 'Report saved.');
    if (r?.report) done(r.report.id);
  };
  return (
    <section className="sp-section" style={{ borderTop: '1px solid var(--rule)' }}>
      <div className="sp-section-head">
        <div>
          <div className="sp-kicker">Manual</div>
          <h2 className="sp-h2">Add a report</h2>
        </div>
        <p className="sp-meta sp-muted" style={{ margin: 0, maxWidth: 440 }}>Paste Markdown. It is stored as text and shown without any HTML it contains.</p>
      </div>
      <form onSubmit={submit} style={{ display: 'grid', gap: 14, maxWidth: 860 }}>
        <div className="sp-field-row">
          <div className="form-group" style={{ flex: 1 }}>
            <label htmlFor="rp-title">Title</label>
            <input id="rp-title" type="text" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Listing review: December" />
          </div>
          <div className="form-group">
            <label htmlFor="rp-date">Date</label>
            <input id="rp-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        <div className="form-group">
          <label htmlFor="rp-md">Report (Markdown)</label>
          <textarea id="rp-md" required rows={16} value={markdown} onChange={(e) => setMarkdown(e.target.value)} style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }} />
        </div>
        <div>
          <button type="submit" className="btn btn-primary" disabled={Boolean(busy)}>{busy === 'add' ? 'Saving…' : 'Save report'}</button>
        </div>
      </form>
    </section>
  );
}
