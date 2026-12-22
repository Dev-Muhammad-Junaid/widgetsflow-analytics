import { useEffect, useState } from 'react';
import { useDateRange } from '@/contexts/DateRangeContext';

const share = (n, of) => (of ? `${Math.round((n / of) * 1000) / 10}%` : '');

/** Visitors per step, from first visit to payment, one row per channel. */
export default function ProductFunnel({ siteId }) {
  const { getParams } = useDateRange();
  const [state, setState] = useState({ key: null, data: null });
  const params = new URLSearchParams(getParams()).toString();
  const key = `${siteId}?${params}`;

  useEffect(() => {
    if (!siteId) return undefined;
    let cancelled = false;
    fetch(`/api/analytics/${siteId}/funnel?${params}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((data) => { if (!cancelled) setState({ key, data }); });
    return () => { cancelled = true; };
  }, [siteId, params, key]);

  const { data } = state;
  if (state.key !== key) return <div className="loading-inline"><div className="loading-spinner" /></div>;
  if (!data?.available || !data.total.visited) {
    return (
      <div className="empty-state" style={{ padding: '40px 20px' }}>
        <h3>{data ? 'No visitors in this date range' : 'Could not load the steps'}</h3>
      </div>
    );
  }

  const row = (r, name, strong) => (
    <tr key={name}>
      <td style={strong ? { fontWeight: 600 } : undefined}>{name}</td>
      {data.steps.map((s) => (
        <td key={s.key} className="cell-right" style={strong ? { fontWeight: 600 } : undefined}>
          {r[s.key]}
          {s.key !== 'visited' && r[s.key] > 0 && r.visited >= data.min_visitors ? <span style={{ opacity: 0.6 }}> {share(r[s.key], r.visited)}</span> : null}
        </td>
      ))}
    </tr>
  );

  return (
    <div>
      <div style={{ overflowX: 'auto' }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Channel</th>
              {data.steps.map((s) => <th key={s.key} style={{ textAlign: 'right' }}>{s.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => row(r, r.channel))}
            {row(data.total, 'All channels', true)}
          </tbody>
        </table>
      </div>
      <div style={{ padding: '12px 20px', fontSize: 13, opacity: 0.8 }}>
        {!data.enough
          ? <p>Fewer than {data.min_visitors} visitors: too few to compare channels or trust a percentage.</p>
          : <p>Percentages are shown for channels with at least {data.min_visitors} visitors.</p>}
        {data.uploads_since
          ? <p>Uploads, results and sign-ups are recorded from {data.uploads_since}. Earlier visits show none.</p>
          : <p>No visitor has uploaded their own file since recording began. Bundled samples are not counted.</p>}
        {data.unmatched_paid > 0 && <p>{data.unmatched_paid} payment{data.unmatched_paid === 1 ? '' : 's'} could not be matched to a visit in this range.</p>}
      </div>
    </div>
  );
}
