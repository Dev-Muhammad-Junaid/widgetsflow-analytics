import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import MetricStrip from '@/components/ui/MetricStrip';
import AnalyticsPanel from '@/components/ui/AnalyticsPanel';
import CombinedChart from '@/components/charts/CombinedChart';
import { getCountryName } from '@/lib/formatters';
import CountryFlag from '@/components/ui/CountryFlag';
import TechIcon from '@/components/ui/TechIcon';
import BrandMark from '@/components/ui/BrandMark';
import ChannelIcon from '@/components/ui/ChannelIcon';
import { useTheme } from '@/contexts/ThemeContext';
import { APP_NAME, pageTitle } from '@/lib/brand';

const periods = [
  { value: '24h', label: '1D', long: 'Last 24 hours' },
  { value: '7d', label: '7D', long: 'Last 7 days' },
  { value: '30d', label: '30D', long: 'Last 30 days' },
  { value: '90d', label: '90D', long: 'Last 90 days' },
  { value: '12m', label: '12M', long: 'Last 12 months' },
];

export default function PublicAnalytics() {
  const router = useRouter();
  const { slug } = router.query;
  const { theme, toggleTheme } = useTheme();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [period, setPeriod] = useState('30d');

  const fetchData = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({ period });
      const res = await fetch(`/api/shared/${slug}?${params}`);
      if (!res.ok) {
        if (res.status === 404) {
          setError('This analytics page is not available.');
        } else {
          setError('Failed to load analytics.');
        }
        return;
      }
      setData(await res.json());
      setError(null);
    } catch {
      setError('Failed to load analytics.');
    } finally {
      setLoading(false);
    }
  }, [slug, period]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  if (error) {
    return (
      <>
        <Head><title>{pageTitle('Analytics')}</title></Head>
        <div className="app-layout">
          <div className="app-content" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}>
            <div style={{ textAlign: 'center' }}>
              <h2 style={{ fontSize: 20, marginBottom: 8 }}>Not Found</h2>
              <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>{error}</p>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (loading || !data) {
    return (
      <>
        <Head><title>{pageTitle('Analytics')}</title></Head>
        <div className="app-layout">
          <div className="app-content">
            <div className="loading-inline"><div className="loading-spinner" /></div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <Head>
        <title>{data.site?.name || 'Analytics'} - Public Analytics</title>
      </Head>
      <div className="sp-app">
        <div className="sp-grain" aria-hidden="true" />
        <nav className="sp-nav" aria-label="Public dashboard">
          <div className="sp-nav-left">
            <span className="sp-nav-brand">
              <BrandMark size={18} />
              {data.site?.name || data.site?.domain}
            </span>
          </div>
          <div className="sp-nav-right">
            <span className="sp-nav-link" style={{ cursor: 'default' }}>Public dashboard</span>
            <button
              type="button"
              className="sp-nav-link"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to paper (light) theme' : 'Switch to dark theme'}
            >
              {theme === 'dark' ? 'Paper' : 'Dark'}
            </button>
          </div>
        </nav>
        <div className="sp-frame">
          <div className="sp-row sp-head">
            <div className="sp-head-text">
              <div className="sp-kicker">Public dashboard / {periods.find((p) => p.value === period)?.long}</div>
              <h1 className="sp-display">{data.site?.name || data.site?.domain}</h1>
              {data.site?.domain && (
                <div className="sp-head-sub sp-meta">
                  <img
                    src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(data.site.domain)}&sz=64`}
                    alt=""
                    onError={(e) => { e.currentTarget.style.display = 'none'; }}
                  />
                  <span>{data.site.domain}</span>
                </div>
              )}
            </div>
            <div className="sp-chips" role="group" aria-label="Date range">
              {periods.map((p) => (
                <button key={p.value} type="button" className="sp-chip" aria-pressed={period === p.value} onClick={() => setPeriod(p.value)}>
                  {p.label}
                </button>
              ))}
            </div>
            <span className="sp-dot is-left" style={{ top: 30 }} />
            <span className="sp-dot is-right" style={{ top: 30 }} />
          </div>
          <main className="sp-main">
          <MetricStrip metrics={[
            { label: 'Visitors', value: data.current.visitors, change: data.changes.visitors },
            { label: 'Pageviews', value: data.current.pageViews, change: data.changes.pageViews },
            { label: 'Bounce rate', value: data.current.bounceRate, change: data.changes.bounceRate, format: 'percent', lowerIsBetter: true },
            { label: 'Session time', value: data.current.avgDuration, change: data.changes.avgDuration, format: 'duration' },
          ]} />

          <div className="panel" style={{ marginBottom: 20 }}>
            <div className="chart-container">
              <CombinedChart trafficData={data.timeSeries} revenueData={[]} />
            </div>
          </div>

          <div className="grid-2">
            <AnalyticsPanel
              tabs={[{ key: 'sources', label: 'Channel' }]}
              data={{ sources: data.sources || [] }}
              valueKey="sessions"
              renderLabel={(row) => (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <ChannelIcon name={row.name} />
                  {row.name}
                </span>
              )}
              showPercentage
              defaultTab="sources"
            />

            <AnalyticsPanel
              tabs={[{ key: 'country', label: 'Country' }]}
              data={{ country: data.countries || [] }}
              renderLabel={(row) => (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <CountryFlag code={row.name} size="s" />
                  {getCountryName(row.name)}
                </span>
              )}
              showPercentage
              defaultTab="country"
            />
          </div>

          <div className="grid-2">
            <AnalyticsPanel
              tabs={[{ key: 'pages', label: 'Page' }]}
              data={{ pages: (data.pages || []).map(p => ({ ...p, count: p.views })) }}
              renderLabel={(row) => row.name || '/'}
              showPercentage
              barByTotal
              defaultTab="pages"
            />

            <AnalyticsPanel
              tabs={[
                { key: 'browser', label: 'Browser' },
                { key: 'os', label: 'OS' },
                { key: 'device', label: 'Device' },
              ]}
              data={{
                browser: data.browsers || [],
                os: data.os || [],
                device: data.devices || [],
              }}
              renderLabel={(row, meta) => (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <TechIcon type={meta.activeTab} name={row.name} />
                  {row.name}
                </span>
              )}
              showPercentage
              defaultTab="browser"
            />
          </div>

          </main>
          <div className="sp-row sp-hatch" aria-hidden="true" style={{ borderTop: '1px solid var(--rule)' }} />
          <div className="sp-foot sp-meta">
            <span>Read-only. Revenue and conversions are not shown.</span>
            <span className="sp-muted">
              Powered by{' '}
              <a href="https://github.com/Dev-Muhammad-Junaid/widgetsflow-analytics" target="_blank" rel="noopener noreferrer">
                {APP_NAME}
              </a>
            </span>
          </div>
        </div>
      </div>
    </>
  );
}
