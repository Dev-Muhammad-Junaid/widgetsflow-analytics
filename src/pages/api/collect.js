import { getDb } from '@/lib/db';
import { networkFromRequest, clientIp } from '@/lib/request-network';
import { isTestCopy } from '@/lib/test-copies';
const UAParser = require('ua-parser-js');

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '4kb',
    },
  },
};

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).end();
  }

  try {
    const data = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;

    if (!data.site_id || !data.visitor_id || !data.session_id || !data.type) {
      return res.status(400).end();
    }

    if (data.type !== 'pageview' && data.type !== 'event') {
      return res.status(400).end();
    }

    const db = await getDb();

    const site = await db.prepare('SELECT id, domain FROM sites WHERE id = ?').get(data.site_id);
    if (!site) {
      return res.status(404).end();
    }

    // Answered as usual, so a test run sees nothing odd, but not recorded.
    if (isTestCopy(data.hostname, site.domain)) {
      return res.status(200).end();
    }

    const ua = new UAParser(req.headers['user-agent']);
    const browser = ua.getBrowser();
    const os = ua.getOS();
    const device = ua.getDevice();

    const network = networkFromRequest(req);
    const country = network.country;
    const city = network.city;
    const continent = network.continent;
    const ip = clientIp(req);

    let referrerDomain = null;
    if (data.referrer) {
      try {
        referrerDomain = new URL(data.referrer).hostname;
      } catch {
        // invalid referrer URL
      }
    }

    const deviceType =
      device.type ||
      (data.screen_width < 768
        ? 'mobile'
        : data.screen_width < 1024
          ? 'tablet'
          : 'desktop');

    const existingSession = await db
      .prepare('SELECT id, page_count FROM sessions WHERE id = ?')
      .get(data.session_id);

    if (!existingSession) {
      await db.prepare(
        `INSERT INTO sessions (
          id, site_id, visitor_id, entry_page, exit_page,
          referrer, referrer_domain, utm_source, utm_medium, utm_campaign,
          utm_term, utm_content, country, city, continent, region, timezone, ip, isp, asn,
          browser, browser_version, os, os_version, device_type,
          screen_width, screen_height
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        data.session_id,
        data.site_id,
        data.visitor_id,
        data.pathname,
        data.pathname,
        data.referrer || null,
        referrerDomain,
        data.utm_source || null,
        data.utm_medium || null,
        data.utm_campaign || null,
        data.utm_term || null,
        data.utm_content || null,
        country,
        city,
        continent,
        network.region,
        network.timezone,
        ip,
        network.isp,
        network.asn,
        browser.name || null,
        browser.version || null,
        os.name || null,
        os.version || null,
        deviceType,
        data.screen_width || null,
        data.screen_height || null
      );
    } else if (data.type === 'pageview') {
      await db.prepare(
        `UPDATE sessions SET
          exit_page = ?,
          last_activity = datetime('now'),
          page_count = page_count + 1,
          is_bounce = 0,
          duration = CAST((julianday('now') - julianday(started_at)) * 86400 AS INTEGER),
          ip = COALESCE(?, ip),
          isp = COALESCE(?, isp),
          asn = COALESCE(?, asn),
          region = COALESCE(?, region),
          timezone = COALESCE(?, timezone)
        WHERE id = ?`
      ).run(data.pathname, ip, network.isp, network.asn, network.region, network.timezone, data.session_id);
    } else {
      // Events keep the session alive but must not touch page_count or the
      // bounce flag — otherwise adding event tracking would silently distort
      // pageview counts and bounce rate.
      await db.prepare(
        `UPDATE sessions SET
          last_activity = datetime('now'),
          duration = CAST((julianday('now') - julianday(started_at)) * 86400 AS INTEGER),
          ip = COALESCE(?, ip),
          isp = COALESCE(?, isp),
          asn = COALESCE(?, asn),
          region = COALESCE(?, region),
          timezone = COALESCE(?, timezone)
        WHERE id = ?`
      ).run(ip, network.isp, network.asn, network.region, network.timezone, data.session_id);
    }

    if (data.ref) {
      const affiliate = await db
        .prepare('SELECT id FROM affiliates WHERE site_id = ? AND slug = ?')
        .get(data.site_id, data.ref);
      if (affiliate) {
        const alreadyTracked = await db
          .prepare('SELECT id FROM affiliate_visits WHERE affiliate_id = ? AND visitor_id = ? AND session_id = ?')
          .get(affiliate.id, data.visitor_id, data.session_id);
        if (!alreadyTracked) {
          await db.prepare(
            `INSERT INTO affiliate_visits (affiliate_id, site_id, visitor_id, session_id, landing_page)
             VALUES (?, ?, ?, ?, ?)`
          ).run(affiliate.id, data.site_id, data.visitor_id, data.session_id, data.pathname);
        }
      }
    }

    if (data.type === 'pageview') {
      let querystring = null;
      try {
        querystring = new URL(data.url).search || null;
      } catch {
        // invalid URL
      }

      await db.prepare(
        `INSERT INTO page_views (site_id, session_id, visitor_id, pathname, hostname, querystring, referrer)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        data.site_id,
        data.session_id,
        data.visitor_id,
        data.pathname,
        data.hostname || null,
        querystring,
        data.referrer || null
      );

      const today = new Date().toISOString().slice(0, 10);
      await db.prepare(
        `INSERT INTO daily_stats (site_id, date, page_views, sessions, visitors)
         VALUES (?, ?, 1, 0, 0)
         ON CONFLICT(site_id, date) DO UPDATE SET page_views = page_views + 1`
      ).run(data.site_id, today);

      if (!existingSession) {
        const visitorToday = await db
          .prepare(
            `SELECT 1 FROM sessions
             WHERE site_id = ? AND visitor_id = ? AND date(started_at) = ? AND id != ?
             LIMIT 1`
          )
          .get(data.site_id, data.visitor_id, today, data.session_id);

        await db.prepare(
          `UPDATE daily_stats SET
            sessions = sessions + 1,
            visitors = visitors + CASE WHEN ? THEN 0 ELSE 1 END
           WHERE site_id = ? AND date = ?`
        ).run(visitorToday ? 1 : 0, data.site_id, today);
      }
    }

    if (data.type === 'event') {
      const name =
        typeof data.event_name === 'string' ? data.event_name.trim().slice(0, 64) : '';
      if (!name) {
        return res.status(400).end();
      }

      let props = null;
      if (typeof data.event_props === 'string' && data.event_props.length <= 1024) {
        try {
          JSON.parse(data.event_props);
          props = data.event_props;
        } catch {
          // malformed props are dropped; the event itself is still recorded
        }
      }

      await db.prepare(
        `INSERT INTO events (site_id, session_id, visitor_id, name, pathname, props)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        data.site_id,
        data.session_id,
        data.visitor_id,
        name,
        data.pathname || null,
        props
      );
    }

    res.status(200).end();
  } catch (err) {
    console.error('Collection error:', err);
    res.status(500).end();
  }
}
