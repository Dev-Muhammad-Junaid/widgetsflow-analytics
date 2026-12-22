import { getDb } from '@/lib/db';
import { withAuth } from '@/lib/withAuth';
import { parseDateRange, verifySiteOwnership, withSessionQuality, bounceRateOf } from '@/lib/analytics';
import {
  buildSessionFilters,
  buildPageViewFilters,
  hasSessionFilters,
  hasNonDateSessionFilters,
  conversionInternalClause,
  fillDailySeries,
} from '@/lib/session-filters';
import { channelSql, aiAssistantSql } from '@/lib/channels';

export default withAuth(async function handler(req, res) {
  try {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { siteId } = req.query;
  const site = await verifySiteOwnership(siteId, req.user.userId);
  if (!site) return res.status(404).json({ error: 'Site not found' });

  const db = await getDb();
  const range = parseDateRange(req.query);
  const dateEnd = range.to + ' 23:59:59';

  // Previous period for comparison
  const fromDate = new Date(range.from);
  const toDate = new Date(range.to);
  const daysDiff = Math.ceil((toDate - fromDate) / (1000 * 60 * 60 * 24));
  const prevFrom = new Date(fromDate);
  prevFrom.setDate(prevFrom.getDate() - daysDiff);
  const prevRange = {
    from: prevFrom.toISOString().slice(0, 10),
    to: new Date(fromDate.getTime() - 86400000).toISOString().slice(0, 10),
  };

  const sf = buildSessionFilters(req.query, '', { siteId });
  const sfAliased = buildSessionFilters(req.query, 's', { siteId });
  // Keep the full-period chart visible when drilling into a single day
  const sfChartAliased = buildSessionFilters(req.query, 's', { excludeDate: true, siteId });
  const pvf = buildPageViewFilters(req.query);
  const useSessionFilters = hasSessionFilters(req.query, siteId);
  const useChartSessionFilters = hasNonDateSessionFilters(req.query, siteId) || !!req.query.page;
  const usePageFilter = !!req.query.page;

  const sfWhere = sf.clauses.length > 0 ? ' AND ' + sf.clauses.join(' AND ') : '';
  const sfAliasedWhere = sfAliased.clauses.length > 0 ? ' AND ' + sfAliased.clauses.join(' AND ') : '';
  const sfChartAliasedWhere = sfChartAliased.clauses.length > 0 ? ' AND ' + sfChartAliased.clauses.join(' AND ') : '';
  const pvfWhere = pvf.clauses.length > 0 ? ' AND ' + pvf.clauses.join(' AND ') : '';

  // Current period totals — when filters are active, compute from sessions table
  let current, previous;
  if (useSessionFilters || usePageFilter) {
    // Build from sessions + page_views with filters
    const sessionJoinPv = usePageFilter
      ? `INNER JOIN page_views pv ON pv.site_id = s.site_id AND pv.session_id = s.id`
      : '';
    const pvFilterClause = usePageFilter ? ` AND pv.pathname = ?` : '';
    const pvParams = usePageFilter ? [req.query.page] : [];

    current = await db
      .prepare(
        `SELECT
          COUNT(DISTINCT s.visitor_id) as total_visitors,
          COUNT(DISTINCT s.id) as total_sessions,
          COALESCE(SUM(s.page_count), 0) as total_page_views,
          COALESCE(SUM(s.is_bounce), 0) as total_bounces,
          COALESCE(AVG(s.duration), 0) as avg_duration
         FROM sessions s
         ${sessionJoinPv}
         WHERE s.site_id = ? AND datetime(s.started_at) BETWEEN ? AND ?${sfAliasedWhere}${pvFilterClause}`
      )
      .get(siteId, range.from, dateEnd, ...sfAliased.params, ...pvParams);

    previous = await db
      .prepare(
        `SELECT
          COUNT(DISTINCT s.visitor_id) as total_visitors,
          COUNT(DISTINCT s.id) as total_sessions,
          COALESCE(SUM(s.page_count), 0) as total_page_views,
          COALESCE(SUM(s.is_bounce), 0) as total_bounces,
          COALESCE(AVG(s.duration), 0) as avg_duration
         FROM sessions s
         ${sessionJoinPv}
         WHERE s.site_id = ? AND datetime(s.started_at) BETWEEN ? AND ?${sfAliasedWhere}${pvFilterClause}`
      )
      .get(siteId, prevRange.from, prevRange.to + ' 23:59:59', ...sfAliased.params, ...pvParams);
  } else {
    current = await db
      .prepare(
        `SELECT
          COALESCE(SUM(visitors), 0) as total_visitors,
          COALESCE(SUM(sessions), 0) as total_sessions,
          COALESCE(SUM(page_views), 0) as total_page_views,
          COALESCE(SUM(bounces), 0) as total_bounces,
          COALESCE(AVG(avg_duration), 0) as avg_duration
         FROM daily_stats
         WHERE site_id = ? AND date BETWEEN ? AND ?`
      )
      .get(siteId, range.from, range.to);

    previous = await db
      .prepare(
        `SELECT
          COALESCE(SUM(visitors), 0) as total_visitors,
          COALESCE(SUM(sessions), 0) as total_sessions,
          COALESCE(SUM(page_views), 0) as total_page_views,
          COALESCE(SUM(bounces), 0) as total_bounces,
          COALESCE(AVG(avg_duration), 0) as avg_duration
         FROM daily_stats
         WHERE site_id = ? AND date BETWEEN ? AND ?`
      )
      .get(siteId, prevRange.from, prevRange.to);

    current = await withSessionQuality(db, siteId, current, range);
    previous = await withSessionQuality(db, siteId, previous, prevRange);
  }

  const bounceRate = bounceRateOf(current);
  const prevBounceRate = bounceRateOf(previous);

  // Time series — keep full period when only a day is selected; still apply other filters
  let timeSeries;
  if (useChartSessionFilters) {
    const sessionJoinPv = usePageFilter
      ? `INNER JOIN page_views pv ON pv.site_id = s.site_id AND pv.session_id = s.id`
      : '';
    const pvFilterClause = usePageFilter ? ` AND pv.pathname = ?` : '';
    const pvParams = usePageFilter ? [req.query.page] : [];

    if (req.query.period === '24h') {
      timeSeries = await db
        .prepare(
          `SELECT strftime('%Y-%m-%d %H:00', s.started_at) as date,
                  COUNT(DISTINCT s.id) as sessions,
                  COUNT(DISTINCT s.visitor_id) as visitors,
                  COALESCE(SUM(s.page_count), 0) as page_views
           FROM sessions s
           ${sessionJoinPv}
           WHERE s.site_id = ? AND s.started_at >= datetime('now', '-24 hours')${sfChartAliasedWhere}${pvFilterClause}
           GROUP BY date ORDER BY date ASC`
        )
        .all(siteId, ...sfChartAliased.params, ...pvParams);
    } else {
      timeSeries = await db
        .prepare(
          `SELECT date(s.started_at) as date,
                  COUNT(DISTINCT s.visitor_id) as visitors,
                  COUNT(DISTINCT s.id) as sessions,
                  COALESCE(SUM(s.page_count), 0) as page_views
           FROM sessions s
           ${sessionJoinPv}
           WHERE s.site_id = ? AND datetime(s.started_at) BETWEEN ? AND ?${sfChartAliasedWhere}${pvFilterClause}
           GROUP BY date ORDER BY date ASC`
        )
        .all(siteId, range.from, dateEnd, ...sfChartAliased.params, ...pvParams);
    }
  } else {
    if (req.query.period === '24h') {
      timeSeries = await db
        .prepare(
          `SELECT strftime('%Y-%m-%d %H:00', timestamp) as date,
                  COUNT(*) as page_views,
                  COUNT(DISTINCT visitor_id) as visitors
           FROM page_views
           WHERE site_id = ? AND timestamp >= datetime('now', '-24 hours')
           GROUP BY date ORDER BY date ASC`
        )
        .all(siteId);
    } else {
      timeSeries = await db
        .prepare(
          `SELECT date, visitors, sessions, page_views
           FROM daily_stats
           WHERE site_id = ? AND date BETWEEN ? AND ?
           ORDER BY date ASC`
        )
        .all(siteId, range.from, range.to);
    }
  }

  if (req.query.period !== '24h') {
    timeSeries = fillDailySeries(timeSeries, range.from, range.to);
  }

  // Helper: apply session filters to a sessions-based query
  const sessQ = async (baseWhere, baseParams, select, groupOrder) => {
    return await db
      .prepare(`${select} FROM sessions WHERE ${baseWhere}${sfWhere} ${groupOrder}`)
      .all(...baseParams, ...sf.params);
  };

  // --- Sources ---
  const sources = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ?`,
    [siteId, range.from, dateEnd],
    `SELECT COALESCE(utm_source, referrer_domain, 'Direct') as name,
      COUNT(*) as sessions,
      COUNT(DISTINCT visitor_id) as visitors,
      ROUND(AVG(is_bounce) * 100, 1) as bounce_rate`,
    `GROUP BY name ORDER BY sessions DESC LIMIT 20`
  );

  // --- Channel groups + AI assistants (AEO/GEO) ---
  const channels = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ?`,
    [siteId, range.from, dateEnd],
    `SELECT ${channelSql()} as name,
      COUNT(*) as sessions,
      COUNT(DISTINCT visitor_id) as visitors,
      ROUND(AVG(is_bounce) * 100, 1) as bounce_rate`,
    `GROUP BY name ORDER BY sessions DESC`
  );
  const aiAssistants = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ? AND ${aiAssistantSql()} IS NOT NULL`,
    [siteId, range.from, dateEnd],
    `SELECT ${aiAssistantSql()} as name,
      COUNT(*) as sessions,
      COUNT(DISTINCT visitor_id) as visitors,
      ROUND(AVG(is_bounce) * 100, 1) as bounce_rate`,
    `GROUP BY name ORDER BY sessions DESC`
  );

  // --- Pages (from page_views, needs session join for filters) ---
  let pages, entryPages, exitPages;

  if (useSessionFilters) {
    pages = await db
      .prepare(
        `SELECT pv.pathname as name, COUNT(*) as views,
          COUNT(DISTINCT pv.visitor_id) as visitors
         FROM page_views pv
         INNER JOIN sessions s ON s.site_id = pv.site_id AND s.id = pv.session_id
         WHERE pv.site_id = ? AND datetime(pv.timestamp) BETWEEN ? AND ?${sfAliasedWhere}${pvfWhere}
         GROUP BY pv.pathname ORDER BY views DESC LIMIT 20`
      )
      .all(siteId, range.from, dateEnd, ...sfAliased.params, ...pvf.params);
  } else {
    pages = await db
      .prepare(
        `SELECT pathname as name, COUNT(*) as views,
          COUNT(DISTINCT visitor_id) as visitors
         FROM page_views
         WHERE site_id = ? AND datetime(timestamp) BETWEEN ? AND ?${pvfWhere}
         GROUP BY pathname ORDER BY views DESC LIMIT 20`
      )
      .all(siteId, range.from, dateEnd, ...pvf.params);
  }

  entryPages = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ?`,
    [siteId, range.from, dateEnd],
    `SELECT entry_page as name, COUNT(*) as sessions,
      ROUND(AVG(is_bounce) * 100, 1) as bounce_rate`,
    `GROUP BY entry_page ORDER BY sessions DESC LIMIT 10`
  );

  exitPages = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ?`,
    [siteId, range.from, dateEnd],
    `SELECT exit_page as name, COUNT(*) as sessions`,
    `GROUP BY exit_page ORDER BY sessions DESC LIMIT 10`
  );

  // --- Geography ---
  const countries = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ? AND country IS NOT NULL AND country != ''`,
    [siteId, range.from, dateEnd],
    `SELECT country as name, COUNT(*) as count`,
    `GROUP BY country ORDER BY count DESC LIMIT 20`
  );

  const cities = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ? AND city IS NOT NULL AND city != ''`,
    [siteId, range.from, dateEnd],
    `SELECT city as name, COUNT(*) as count`,
    `GROUP BY city ORDER BY count DESC LIMIT 20`
  );

  const ips = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ? AND ip IS NOT NULL AND ip != ''`,
    [siteId, range.from, dateEnd],
    `SELECT ip as name, MAX(country) as country, MAX(city) as city, MAX(region) as region,
            MAX(isp) as isp, MAX(asn) as asn, MAX(timezone) as timezone, COUNT(*) as count`,
    `GROUP BY ip ORDER BY MAX(started_at) DESC LIMIT 30`
  );

  // --- Tech ---
  const browsers = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ? AND browser IS NOT NULL AND browser != ''`,
    [siteId, range.from, dateEnd],
    `SELECT browser as name, COUNT(*) as count`,
    `GROUP BY browser ORDER BY count DESC LIMIT 10`
  );

  const os = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ? AND os IS NOT NULL AND os != ''`,
    [siteId, range.from, dateEnd],
    `SELECT os as name, COUNT(*) as count`,
    `GROUP BY os ORDER BY count DESC LIMIT 10`
  );

  const devices = await sessQ(
    `site_id = ? AND datetime(started_at) BETWEEN ? AND ? AND device_type IS NOT NULL AND device_type != ''`,
    [siteId, range.from, dateEnd],
    `SELECT device_type as name, COUNT(*) as count`,
    `GROUP BY device_type ORDER BY count DESC LIMIT 10`
  );

  // --- Conversions (apply session filters via join) ---
  let convTotals, convBySource, convTimeSeries;
  // With only the internal exclusion on, keep payments that match no session: they are still sales.
  const onlyInternal = !hasSessionFilters({ ...req.query, exclude_internal: '0' }, siteId);
  const convJoin = onlyInternal ? 'LEFT' : 'INNER';
  const convWhere = onlyInternal ? conversionInternalClause(req.query, siteId) : sfAliasedWhere;
  const convParams = onlyInternal ? [] : sfAliased.params;

  if (useSessionFilters) {
    convTotals = await db
      .prepare(
        `SELECT
          COUNT(*) as total_conversions,
          COALESCE(SUM(c.amount), 0) as total_revenue,
          COALESCE(AVG(c.amount), 0) as avg_value
         FROM conversions c
         ${convJoin} JOIN sessions s ON s.site_id = c.site_id AND s.id = c.session_id
         WHERE c.site_id = ? AND c.status = 'completed'
         AND datetime(c.created_at) BETWEEN ? AND ?${convWhere}`
      )
      .get(siteId, range.from, dateEnd, ...convParams);

    convBySource = await db
      .prepare(
        `SELECT COALESCE(s.utm_source, s.referrer_domain, c.utm_source, c.referrer_domain, 'Direct') as name,
          COUNT(*) as conversions,
          SUM(c.amount) as revenue
         FROM conversions c
         ${convJoin} JOIN sessions s ON s.site_id = c.site_id AND s.id = c.session_id
         WHERE c.site_id = ? AND c.status = 'completed'
         AND datetime(c.created_at) BETWEEN ? AND ?${convWhere}
         GROUP BY name ORDER BY revenue DESC LIMIT 10`
      )
      .all(siteId, range.from, dateEnd, ...convParams);

    convTimeSeries = await db
      .prepare(
        `SELECT date(c.created_at) as date,
          COUNT(*) as conversions,
          SUM(c.amount) as revenue
         FROM conversions c
         ${convJoin} JOIN sessions s ON s.site_id = c.site_id AND s.id = c.session_id
         WHERE c.site_id = ? AND c.status = 'completed'
         AND datetime(c.created_at) BETWEEN ? AND ?${convWhere}
         GROUP BY date ORDER BY date ASC`
      )
      .all(siteId, range.from, dateEnd, ...convParams);
  } else {
    convTotals = await db
      .prepare(
        `SELECT
          COUNT(*) as total_conversions,
          COALESCE(SUM(amount), 0) as total_revenue,
          COALESCE(AVG(amount), 0) as avg_value
         FROM conversions
         WHERE site_id = ? AND status = 'completed'
         AND datetime(created_at) BETWEEN ? AND ?`
      )
      .get(siteId, range.from, dateEnd);

    convBySource = await db
      .prepare(
        `SELECT COALESCE(utm_source, referrer_domain, 'Direct') as name,
          COUNT(*) as conversions,
          SUM(amount) as revenue
         FROM conversions
         WHERE site_id = ? AND status = 'completed'
         AND datetime(created_at) BETWEEN ? AND ?
         GROUP BY name ORDER BY revenue DESC LIMIT 10`
      )
      .all(siteId, range.from, dateEnd);

    convTimeSeries = await db
      .prepare(
        `SELECT date(created_at) as date,
          COUNT(*) as conversions,
          SUM(amount) as revenue
         FROM conversions
         WHERE site_id = ? AND status = 'completed'
         AND datetime(created_at) BETWEEN ? AND ?
         GROUP BY date ORDER BY date ASC`
      )
      .all(siteId, range.from, dateEnd);
  }

  const convRate =
    current.total_sessions > 0
      ? ((convTotals.total_conversions / current.total_sessions) * 100).toFixed(2)
      : 0;

  // --- Affiliates ---
  const affiliateBreakdown = await db
    .prepare(
      `SELECT a.name, a.slug,
        COALESCE(v.visits, 0) as visits,
        COALESCE(c.conversions, 0) as conversions,
        COALESCE(c.revenue, 0) as revenue
       FROM affiliates a
       LEFT JOIN (
         SELECT affiliate_id, COUNT(*) as visits
         FROM affiliate_visits
         WHERE site_id = ? AND datetime(landed_at) BETWEEN ? AND ?
         GROUP BY affiliate_id
       ) v ON v.affiliate_id = a.id
       LEFT JOIN (
         SELECT affiliate_id, COUNT(*) as conversions, SUM(amount) as revenue
         FROM conversions
         WHERE site_id = ? AND status = 'completed'
           AND datetime(created_at) BETWEEN ? AND ?
         GROUP BY affiliate_id
       ) c ON c.affiliate_id = a.id
       WHERE a.site_id = ?
       ORDER BY COALESCE(c.revenue, 0) DESC, COALESCE(v.visits, 0) DESC
       LIMIT 10`
    )
    .all(siteId, range.from, dateEnd, siteId, range.from, dateEnd, siteId);

  function pctChange(curr, prev) {
    if (prev === 0) return curr > 0 ? 100 : 0;
    return (((curr - prev) / prev) * 100).toFixed(1);
  }

  res.status(200).json({
    site,
    current: {
      visitors: current.total_visitors,
      sessions: current.total_sessions,
      pageViews: current.total_page_views,
      bounceRate: parseFloat(bounceRate),
      avgDuration: Math.round(current.avg_duration),
    },
    changes: {
      visitors: parseFloat(pctChange(current.total_visitors, previous.total_visitors)),
      sessions: parseFloat(pctChange(current.total_sessions, previous.total_sessions)),
      pageViews: parseFloat(pctChange(current.total_page_views, previous.total_page_views)),
      bounceRate: parseFloat(pctChange(bounceRate, prevBounceRate)),
      avgDuration: parseFloat(pctChange(current.avg_duration, previous.avg_duration)),
    },
    timeSeries,
    sources,
    channels,
    aiAssistants,
    pages,
    entryPages,
    exitPages,
    countries,
    cities,
    ips,
    browsers,
    os,
    devices,
    conversions: {
      totals: {
        conversions: convTotals.total_conversions,
        revenue: convTotals.total_revenue,
        avgValue: Math.round(convTotals.avg_value),
        conversionRate: parseFloat(convRate),
      },
      bySource: convBySource,
      timeSeries: convTimeSeries,
    },
    affiliates: affiliateBreakdown,
  });
  } catch (err) {
    console.error('Overview API error:', err);
    return res.status(500).json({ error: 'Failed to load analytics' });
  }
});
