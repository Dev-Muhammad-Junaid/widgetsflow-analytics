/**
 * Widgetsflow Analytics tracker for browser extensions (Chrome and Safari, Manifest V3).
 *
 * Extensions may not load code from the web, so copy this file into your
 * extension and import it:
 *
 *   import { createTracker } from './extension-tracker.js';
 *   const ts = createTracker({ siteId: 7, endpoint: 'https://analytics.example.com' });
 *   ts.pageview('/popup');                    // a screen of the extension opened
 *   ts.track('block_added', { site: 'x' });  // something happened
 *
 * Works in the popup, options page and background service worker. Chrome or
 * Safari is read from the browser's user agent, so one product shows both.
 * The visitor id is kept in extension storage ("storage" permission); a
 * session ends after 30 minutes without a hit. Nothing personal is sent.
 * Failures are silent: analytics never breaks the extension.
 */
const SESSION_MS = 30 * 60 * 1000;

function ext() {
  return globalThis.browser?.storage ? globalThis.browser : globalThis.chrome;
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 11);
}

async function read(key) {
  const store = ext()?.storage?.local;
  if (!store) return null;
  const got = await store.get(key);
  return got?.[key] ?? null;
}

async function write(values) {
  const store = ext()?.storage?.local;
  if (store) await store.set(values);
}

export function createTracker({ siteId, endpoint }) {
  const url = `${String(endpoint).replace(/\/$/, '')}/api/collect`;
  let memory = null; // used when storage is unavailable

  async function ids() {
    const now = Date.now();
    let vid = await read('ts_vid');
    let session = await read('ts_session');
    if (!vid && !ext()?.storage?.local) ({ vid, session } = memory || {});
    if (!vid) vid = uid();
    if (!session || now - session.at > SESSION_MS) session = { id: uid(), at: now };
    else session = { ...session, at: now };
    memory = { vid, session };
    await write({ ts_vid: vid, ts_session: session });
    return { vid, sid: session.id };
  }

  async function send(data) {
    try {
      const { vid, sid } = await ids();
      const pathname = data.pathname || '/';
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          site_id: siteId,
          visitor_id: vid,
          session_id: sid,
          hostname: 'extension',
          pathname,
          url: `https://extension${pathname}`,
          referrer: '',
          screen_width: globalThis.screen?.width || 0,
          screen_height: globalThis.screen?.height || 0,
          ...data,
        }),
      });
    } catch {
      // Offline, blocked, or the dashboard is down: the extension carries on.
    }
  }

  return {
    /** A screen of the extension was opened, like '/popup' or '/options'. */
    pageview(pathname = '/') {
      return send({ type: 'pageview', pathname });
    },
    /** A named action, with optional properties (kept under 1 KB). */
    track(name, props) {
      const event_name = String(name || '').trim().slice(0, 64);
      if (!event_name) return Promise.resolve();
      let event_props;
      if (props && typeof props === 'object') {
        try {
          const encoded = JSON.stringify(props);
          if (encoded.length <= 1024) event_props = encoded;
        } catch {
          // Unserialisable properties are dropped, the event still counts.
        }
      }
      return send({ type: 'event', event_name, ...(event_props ? { event_props } : {}) });
    },
  };
}
