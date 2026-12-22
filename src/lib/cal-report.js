import { classifyChannel } from './channels';

/**
 * Clicks and bookings for a Cal.com link product over a date range.
 * A rescheduled booking replaces the one it moved, so only bookings that are
 * not a reschedule count as new; their current status says if they still stand.
 */
export async function calReport(db, siteId, range, { limit = 50 } = {}) {
  const end = `${range.to} 23:59:59`;

  const clicks = await db
    .prepare(
      `SELECT referrer_domain, utm_source, utm_medium, COUNT(*) AS n
       FROM sessions WHERE site_id = ? AND started_at BETWEEN ? AND ?
       GROUP BY referrer_domain, utm_source, utm_medium`
    )
    .all(siteId, range.from, end);

  const bookings = await db
    .prepare(
      `SELECT b.uid, b.event_type, b.title, b.status, b.start_time, b.end_time, b.attendee_domain,
              b.rescheduled_from, b.session_id, b.utm_source, b.utm_medium, b.utm_campaign,
              b.referrer_domain, b.created_at,
              s.utm_content, s.site_id AS via_site_id, src.name AS via_site_name, s.entry_page AS via_entry_page
       FROM cal_bookings b
       LEFT JOIN sessions s ON s.id = b.session_id
       LEFT JOIN sites src ON src.id = s.site_id
       WHERE b.site_id = ? AND b.created_at BETWEEN ? AND ?
       ORDER BY b.created_at DESC`
    )
    .all(siteId, range.from, end);

  const byChannel = new Map();
  const bump = (name, key, n = 1) => {
    if (!byChannel.has(name)) byChannel.set(name, { channel: name, clicks: 0, bookings: 0 });
    byChannel.get(name)[key] += n;
  };

  let totalClicks = 0;
  for (const row of clicks) {
    totalClicks += row.n;
    bump(classifyChannel(row), 'clicks', row.n);
  }

  const newBookings = bookings.filter((b) => !b.rescheduled_from);
  // credited: traced to any visit. fromLink: to a short-link click, the only
  // ones the click-to-booking rate can compare with clicks.
  let credited = 0;
  let fromLink = 0;
  for (const b of newBookings) {
    if (b.session_id) credited += 1;
    if (b.session_id && b.via_site_id === siteId) fromLink += 1;
    bump(b.session_id ? classifyChannel(b) : 'Not tracked', 'bookings');
  }

  const standing = newBookings.filter((b) => b.status === 'booked' || b.status === 'pending' || b.status === 'rescheduled').length;
  const cancelled = newBookings.filter((b) => b.status === 'cancelled' || b.status === 'rejected').length;

  return {
    totals: {
      clicks: totalClicks,
      bookings: newBookings.length,
      standing,
      cancelled,
      credited,
      fromLink,
      fromSites: credited - fromLink,
      bookingRate: totalClicks ? fromLink / totalClicks : null,
    },
    channels: [...byChannel.values()].sort((a, b) => b.bookings - a.bookings || b.clicks - a.clicks),
    recent: bookings.slice(0, limit).map((b) => ({
      uid: b.uid,
      eventType: b.event_type,
      title: b.title,
      status: b.status,
      startTime: b.start_time,
      attendeeDomain: b.attendee_domain,
      channel: b.session_id ? classifyChannel(b) : null,
      utmSource: b.utm_source,
      utmCampaign: b.utm_campaign,
      // Which ad or link in the campaign, as tagged on the visit's landing URL.
      utmContent: b.utm_content,
      // Which of the owner's products the booking came through, if not the short link.
      via: b.session_id && b.via_site_id != null && b.via_site_id !== siteId ? { site: b.via_site_name, entryPage: b.via_entry_page } : null,
      rescheduled: Boolean(b.rescheduled_from),
      createdAt: b.created_at,
    })),
  };
}

/** Bookings for the agent API: the last `days` days ending at `now`, or null for other kinds. */
export async function agentBookings(db, site, { days = 28, limit = 10, now } = {}) {
  if (site?.kind !== 'cal_link') return null;
  const end = now ? new Date(now) : new Date();
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  const range = { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
  const link = await db.prepare('SELECT slug, last_event_at, last_error FROM cal_links WHERE site_id = ?').get(site.id);
  const report = await calReport(db, site.id, range, { limit });
  return {
    range,
    connected: Boolean(link?.last_event_at),
    short_link: link ? `/go/${link.slug}` : null,
    totals: {
      link_clicks: report.totals.clicks,
      bookings: report.totals.bookings,
      still_on: report.totals.standing,
      cancelled: report.totals.cancelled,
      traced_to_a_visit: report.totals.credited,
      from_link_click: report.totals.fromLink,
      from_your_sites: report.totals.fromSites,
      click_to_booking_rate: report.totals.bookingRate,
    },
    channels: report.channels,
    recent: report.recent.map((b) => ({
      start_time: b.startTime,
      event_type: b.eventType,
      status: b.status,
      channel: b.channel,
      utm_source: b.utmSource,
      utm_campaign: b.utmCampaign,
      utm_content: b.utmContent,
      attendee_domain: b.attendeeDomain,
      booked_at: b.createdAt,
    })),
  };
}
