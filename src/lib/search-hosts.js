/**
 * A Search Console domain property covers every subdomain, including the
 * sign-in service's (clerk.example.com). Those pages collect impressions for
 * queries that have nothing to do with the product, and on a small site they
 * can outnumber the real ones. Growth leaves them out when it reads the rows;
 * nothing stored changes, and the Search Console page still shows it all.
 */
const ACCOUNT_LABELS = new Set(['clerk', 'accounts', 'auth', 'login', 'sso']);

export function isAccountHostPage(page) {
  let host;
  try {
    host = new URL(page).hostname.toLowerCase();
  } catch {
    return false;
  }
  const labels = host.split('.');
  return labels.length > 2 && ACCOUNT_LABELS.has(labels[0]);
}

/** Queries that only ever showed an account page. pairs: { query, page }. */
export function accountOnlyQueries(pairs) {
  const own = new Set();
  const account = new Set();
  for (const r of pairs) (isAccountHostPage(r.page) ? account : own).add(r.query);
  return new Set([...account].filter((q) => !own.has(q)));
}

/**
 * Daily property totals without the account pages' share.
 * totals: [{ date, clicks, impressions, position }]; accountRows: the same per page.
 */
export function withoutAccountPages(totals, accountRows) {
  if (!accountRows.length) return totals;
  const byDate = new Map();
  for (const r of accountRows) {
    const d = byDate.get(r.date) || { clicks: 0, impressions: 0, weighted: 0 };
    d.clicks += r.clicks || 0;
    d.impressions += r.impressions || 0;
    d.weighted += (r.position || 0) * (r.impressions || 0);
    byDate.set(r.date, d);
  }
  return totals.map((t) => {
    const a = byDate.get(t.date);
    if (!a) return t;
    const impressions = Math.max(0, (t.impressions || 0) - a.impressions);
    const weighted = Math.max(0, (t.position || 0) * (t.impressions || 0) - a.weighted);
    return { ...t, clicks: Math.max(0, (t.clicks || 0) - a.clicks), impressions, position: impressions ? weighted / impressions : 0 };
  });
}
