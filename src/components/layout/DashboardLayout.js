import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import ProtectedRoute from '../ProtectedRoute';
import { useAuth } from '@/contexts/AuthContext';
import { useDateRange } from '@/contexts/DateRangeContext';
import { useTheme } from '@/contexts/ThemeContext';
import { useSites } from '@/hooks/useSites';
import { APP_NAME } from '@/lib/brand';
import BrandMark from '@/components/ui/BrandMark';
import { SITE_KINDS, displayAddress } from '@/lib/site-kinds';
import { faviconHost } from '@/components/ui/ProductIcon';

// Products whose address is a store page: its favicon would be the store's.
const STORE_KINDS = ['extension', 'ios_app', 'android_app'];

export const PERIODS = [
  { value: '24h', label: '1D', long: 'Last 24 hours' },
  { value: '7d', label: '7D', long: 'Last 7 days' },
  { value: '30d', label: '30D', long: 'Last 30 days' },
  { value: '90d', label: '90D', long: 'Last 90 days' },
  { value: '12m', label: '12M', long: 'Last 12 months' },
];

// Product tabs, in the order they appear under the header.
// `kinds` limits a tab to those product kinds; no `kinds` means every kind.
const WEB = ['website'];
const TABS = [
  { key: 'overview', label: 'Overview', href: '' },
  { key: 'bookings', label: 'Bookings', href: '/bookings', kinds: ['cal_link'] },
  { key: 'store', label: 'Store', href: '/store', kinds: ['ios_app', 'android_app', 'extension'] },
  { key: 'aso', label: 'ASO', href: '/aso', noDates: true, kinds: ['ios_app', 'extension'] },
  // SEO, AEO and GEO. Fixed 28-day windows, so no date picker.
  { key: 'growth', label: 'Growth', href: '/growth', noDates: true },
  // Research and audit reports (SEO agent, Grok Bot, manual) and their fix list.
  { key: 'reports', label: 'Reports', href: '/reports', noDates: true },
  { key: 'conversions', label: 'Conversions', href: '/conversions', custom: true, kinds: WEB },
  { key: 'affiliates', label: 'Affiliates', href: '/affiliates', custom: true, kinds: WEB },
  { key: 'gsc', label: 'Search Console', href: '/gsc', kinds: WEB },
  // Cal.com's Google Analytics app and the Chrome Web Store both report to a GA4 property.
  { key: 'ga4', label: 'Google Analytics', href: '/ga4', kinds: ['website', 'cal_link', 'extension'] },
  { key: 'bing', label: 'Bing', href: '/bing', kinds: WEB },
  { key: 'settings', label: 'Settings', href: '/settings', noDates: true },
];

export function tabsForKind(kind) {
  const k = kind || 'website';
  return TABS.filter((t) => !t.kinds || t.kinds.includes(k));
}

function activeTab(pathname) {
  const rest = pathname.replace(/^\/analytics\/\[siteId\]/, '');
  if (!rest || rest === '/') return TABS[0];
  return TABS.find((t) => t.href && rest.startsWith(t.href)) || TABS[0];
}

export function rangeLabel(period, customRange) {
  if (customRange?.from && customRange?.to) return `${formatDay(customRange.from)} to ${formatDay(customRange.to)}`;
  return PERIODS.find((p) => p.value === period)?.long || 'Last 30 days';
}

function formatDay(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/**
 * The Signal Press shell: nav, ruled sheet, product header and tabs.
 * `bare` renders only the nav and sheet so a page (the portfolio) can lay
 * out its own header rows.
 */
export default function DashboardLayout({ children, siteId, siteName, siteDomain, bare = false, flush = false, title, kicker, aside }) {
  const router = useRouter();
  const { sites } = useSites();
  const site = siteId ? sites.find((s) => String(s.id) === String(siteId)) : null;
  const name = siteName || site?.name || '';
  const domain = siteDomain || site?.domain || '';
  const tab = siteId ? activeTab(router.pathname) : null;

  return (
    <ProtectedRoute>
      <div className="sp-app">
        <div className="sp-grain" aria-hidden="true" />
        <Nav siteId={siteId} sites={sites} />
        <div className="sp-frame">
          {bare ? (
            children
          ) : (
            <>
              {siteId ? (
                <ProductHead siteId={siteId} name={name} domain={domain} kind={site?.kind} stores={site?.stores} tab={tab} />
              ) : (
                (title || kicker) && (
                  <div className="sp-row sp-head">
                    <div className="sp-head-text">
                      {kicker && <div className="sp-kicker">{kicker}</div>}
                      {title && <h1 className="sp-display">{title}</h1>}
                    </div>
                    {aside && <p className="sp-head-aside">{aside}</p>}
                    <span className="sp-dot is-left" style={{ top: 30 }} />
                    <span className="sp-dot is-right" style={{ top: 30 }} />
                  </div>
                )
              )}
              <main className={`sp-main${flush ? ' is-flush' : ''}`}>{children}</main>
            </>
          )}
          <div className="sp-row sp-hatch" aria-hidden="true" style={{ borderTop: '1px solid var(--rule)' }} />
          <div className="sp-foot sp-meta">
            <span>{APP_NAME}</span>
            <span className="sp-muted">Agent API: read-only tokens live in each product&apos;s settings</span>
          </div>
        </div>
      </div>
    </ProtectedRoute>
  );
}

function Nav({ siteId, sites }) {
  const router = useRouter();
  const { logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const path = router.pathname;

  const switchProduct = (e) => {
    const id = e.target.value;
    if (!id) return router.push('/sites');
    // Stay on the same tab when moving between products.
    const rest = router.pathname.startsWith('/analytics/[siteId]')
      ? router.pathname.replace('/analytics/[siteId]', '').replace(/\/\[affiliateId\]$/, '')
      : '';
    router.push(`/analytics/${id}${rest}`);
  };

  return (
    <nav className="sp-nav" aria-label="Main">
      <div className="sp-nav-left">
        <Link className="sp-nav-brand" href="/sites">
          <BrandMark size={18} />
          {APP_NAME}
        </Link>
        <Link className="sp-nav-link" href="/sites" aria-current={path === '/sites' ? 'page' : undefined}>
          Portfolio
        </Link>
        <Link className="sp-nav-link" href="/checkup" aria-current={path === '/checkup' ? 'page' : undefined}>
          Checkup
        </Link>
        {sites.length > 0 && (
          <label className="sp-switcher">
            <span className="visually-hidden">Product</span>
            <select value={siteId ? String(siteId) : ''} onChange={switchProduct} aria-label="Switch product">
              <option value="">All products</option>
              {[...sites].sort((a, b) => a.name.localeCompare(b.name)).map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="sp-nav-right">
        <ResyncAllSites />
        <Link className="sp-nav-link" href="/settings?tab=integrations" aria-current={path === '/settings' ? 'page' : undefined}>
          Integrations
        </Link>
        <button
          type="button"
          className="sp-nav-link"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to paper (light) theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? 'Paper' : 'Dark'}
        </button>
        <button type="button" className="sp-nav-cta" onClick={logout}>
          Sign out
        </button>
      </div>
    </nav>
  );
}

function ProductHead({ siteId, name, domain, kind, stores, tab }) {
  const { period, setPeriod, customRange, setCustomRange } = useDateRange();
  const showDates = !tab?.noDates;
  const allowCustom = tab?.key === 'overview' || tab?.custom;
  const [custom, setCustom] = useState(null);

  // Pages that only take a preset (Search Console, GA4, Bing) drop a custom range.
  useEffect(() => {
    if (!allowCustom && customRange) setCustomRange(null);
  }, [allowCustom, customRange, setCustomRange]);

  const kindLabel = SITE_KINDS[kind] || 'Website';
  const showRange = allowCustom ? rangeLabel(period, customRange) : rangeLabel(period, null);

  const openCustom = () => {
    if (custom) return setCustom(null);
    const to = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    setCustom(customRange || { from, to });
  };

  const applyCustom = (e) => {
    e.preventDefault();
    if (!custom?.from || !custom?.to || custom.from > custom.to) return;
    setCustomRange({ from: custom.from, to: custom.to });
    setCustom(null);
  };

  return (
    <>
      <div className="sp-row sp-head">
        <div className="sp-head-text">
          <div className="sp-kicker">
            {kindLabel} / {tab?.label || 'Overview'}
            {showDates ? ` / ${showRange}` : ''}
          </div>
          <h1 className="sp-display">{name || ' '}</h1>
          {domain && (
            <div className="sp-head-sub sp-meta" title={domain}>
              {faviconHost(domain) && !STORE_KINDS.includes(kind) && (
                <img
                  src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(faviconHost(domain))}&sz=64`}
                  alt=""
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
              )}
              <span>{displayAddress(domain, { kind, stores })}</span>
            </div>
          )}
        </div>
        {showDates && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
            <div className="sp-chips" role="group" aria-label="Date range">
              {PERIODS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  className="sp-chip"
                  aria-pressed={!customRange && period === p.value}
                  onClick={() => {
                    setCustomRange(null);
                    setCustom(null);
                    setPeriod(p.value);
                  }}
                >
                  {p.label}
                </button>
              ))}
              {allowCustom && (
                <button type="button" className="sp-chip" aria-pressed={!!customRange} aria-expanded={!!custom} onClick={openCustom}>
                  Custom &gt;
                </button>
              )}
            </div>
            {custom && (
              <form className="sp-range" onSubmit={applyCustom}>
                <label className="sp-meta">
                  From{' '}
                  <input type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
                </label>
                <label className="sp-meta">
                  To{' '}
                  <input type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
                </label>
                <button type="submit" className="sp-chip" aria-pressed="true">
                  Apply
                </button>
              </form>
            )}
          </div>
        )}
        <span className="sp-dot is-left" style={{ top: 30 }} />
        <span className="sp-dot is-right" style={{ top: 30 }} />
      </div>
      <nav className="sp-tabbar" aria-label="Product pages">
        {tabsForKind(kind).map((t) => (
          <Link
            key={t.key}
            className="sp-tab"
            href={`/analytics/${siteId}${t.href}`}
            aria-current={tab?.key === t.key ? 'page' : undefined}
          >
            {t.label}
          </Link>
        ))}
      </nav>
    </>
  );
}

function ResyncAllSites() {
  const [state, setState] = useState('');

  const run = async () => {
    setState('Starting…');
    // One provider at a time keeps the rate limiter's view of each platform simple.
    const routes = ['gsc', 'bing', 'ga4'];
    const started = [];
    const problems = [];
    for (const route of routes) {
      try {
        const res = await fetch(`/api/settings/integrations/${route}/sync-all`, { method: 'POST' });
        const body = await res.json().catch(() => ({}));
        if (res.ok && body.message) started.push(body.message);
        else if (!res.ok && body.error) problems.push(body.error);
      } catch {
        problems.push(`Could not reach the ${route} sync`);
      }
    }
    if (started.length) setState(started.join(' '));
    else if (problems.length) setState(problems[0]);
    else setState('Nothing to sync');
    setTimeout(() => setState(''), 8000);
  };

  return (
    <>
      {state && state !== 'Starting…' && (
        <span className="sp-nav-status" role="status">
          {state}
        </span>
      )}
      <button type="button" className="sp-nav-link" onClick={run} disabled={state === 'Starting…'}>
        {state === 'Starting…' ? 'Starting…' : 'Resync all'}
      </button>
    </>
  );
}
