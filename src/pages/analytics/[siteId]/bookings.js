import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import Link from 'next/link';
import { pageTitle } from '@/lib/brand';
import DashboardLayout from '@/components/layout/DashboardLayout';
import MetricStrip from '@/components/ui/MetricStrip';
import ChannelIcon from '@/components/ui/ChannelIcon';
import { useDateRange } from '@/contexts/DateRangeContext';
import { useSites } from '@/hooks/useSites';

const STATUS = {
  booked: { label: 'Booked', cls: 'sp-status-ok' },
  pending: { label: 'Awaiting confirmation', cls: 'sp-status-wait' },
  rescheduled: { label: 'Moved', cls: 'sp-status-wait' },
  cancelled: { label: 'Cancelled', cls: 'sp-status-bad' },
  rejected: { label: 'Declined', cls: 'sp-status-bad' },
};

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function BookingsPage() {
  const router = useRouter();
  const { siteId } = router.query;
  const { period, customRange } = useDateRange();
  const { sites } = useSites();
  const site = sites?.find((s) => String(s.id) === String(siteId));
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!siteId) return;
    const qs = new URLSearchParams(customRange || { period }).toString();
    const res = await fetch(`/api/analytics/${siteId}/bookings?${qs}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(body.error || 'Could not load bookings');
      return;
    }
    setError('');
    setData(body);
  }, [siteId, period, customRange]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <Head><title>{pageTitle('Bookings', site?.name)}</title></Head>
      <DashboardLayout siteId={siteId} siteName={site?.name} siteDomain={site?.domain}>
        {error && <div className="sp-notice is-error" role="alert">{error}</div>}
        {!data && !error && <div className="loading-inline"><div className="loading-spinner" /></div>}
        {data && !data.link && (
          <div className="panel" style={{ padding: 48, textAlign: 'center' }}>
            <h2 className="sp-h2" style={{ margin: '0 0 8px' }}>No booking link yet</h2>
            <p style={{ margin: '0 0 24px', color: 'var(--text-muted)' }}>
              Create the short link and connect the Cal.com webhook in this product’s settings.
            </p>
            <Link href={`/analytics/${siteId}/settings`} className="btn btn-primary">Open settings</Link>
          </div>
        )}
        {data && data.link && <Report data={data} siteId={siteId} />}
      </DashboardLayout>
    </>
  );
}

function Report({ data, siteId }) {
  const t = data.totals;
  return (
    <>
      <MetricStrip
        metrics={[
          { label: 'Link clicks', value: t.clicks },
          { label: 'Bookings', value: t.bookings },
          { label: 'Still on', value: t.standing },
          { label: 'Cancelled', value: t.cancelled, lowerIsBetter: true },
          { label: 'Traced to a visit', value: t.credited },
          { label: 'Click to booking', value: t.bookingRate == null ? 0 : Math.round(t.bookingRate * 1000) / 10, format: 'percent' },
        ]}
      />

      {!data.link.lastEventAt && (
        <div className="sp-notice" role="status" style={{ margin: '16px 0' }}>
          Clicks are counted already. Bookings appear once the Cal.com webhook is connected:{' '}
          <Link href={`/analytics/${siteId}/settings`}>see settings</Link>.
        </div>
      )}

      <div className="grid-2" style={{ marginTop: 20 }}>
        <div className="panel">
          <div className="panel-header"><div className="panel-tabs"><span className="panel-tab active">By channel</span></div></div>
          <div className="sp-table-wrap">
            <table className="journey-table">
              <thead>
                <tr><th>Channel</th><th className="is-num" style={{ textAlign: 'right' }}>Clicks</th><th className="is-num" style={{ textAlign: 'right' }}>Bookings</th></tr>
              </thead>
              <tbody>
                {data.channels.length === 0 && (
                  <tr><td colSpan={3} className="sp-muted">No clicks in this period.</td></tr>
                )}
                {data.channels.map((c) => (
                  <tr key={c.channel}>
                    <td><span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><ChannelIcon channel={c.channel} />{c.channel}</span></td>
                    <td className="is-num" style={{ textAlign: 'right' }}>{c.clicks.toLocaleString('en-US')}</td>
                    <td className="is-num" style={{ textAlign: 'right' }}>{c.bookings.toLocaleString('en-US')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header"><div className="panel-tabs"><span className="panel-tab active">Recent bookings</span></div></div>
          <div className="sp-table-wrap">
            <table className="journey-table">
              <thead>
                <tr><th>Meeting</th><th>Status</th><th>Came from</th></tr>
              </thead>
              <tbody>
                {data.recent.length === 0 && (
                  <tr><td colSpan={3} className="sp-muted">No bookings in this period.</td></tr>
                )}
                {data.recent.map((b) => {
                  const s = STATUS[b.status] || { label: b.status, cls: '' };
                  return (
                    <tr key={b.uid}>
                      <td>
                        <div>{fmtTime(b.startTime)}</div>
                        <div className="sp-muted" style={{ fontSize: 12 }}>
                          {b.eventType || b.title || 'Meeting'}
                          {b.attendeeDomain ? ` · ${b.attendeeDomain}` : ''}
                        </div>
                      </td>
                      <td><span className={`sp-meta ${s.cls}`}>{s.label}</span></td>
                      <td>
                        {b.channel || <span className="sp-muted">Direct to Cal.com</span>}
                        {b.utmCampaign && (
                          <div style={{ fontSize: 12, overflowWrap: 'anywhere' }}>Campaign: {b.utmCampaign}</div>
                        )}
                        {b.utmContent && (
                          <div style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{b.channel === 'Paid' ? 'Ad' : 'Link'}: {b.utmContent}</div>
                        )}
                        {b.via && (
                          <div className="sp-muted" style={{ fontSize: 12 }}>via {b.via.site}{b.via.entryPage ? ` · ${b.via.entryPage}` : ''}</div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
