#!/usr/bin/env node
/**
 * Smoke test a running Widgetsflow Analytics instance (wrangler dev or production).
 *
 *   node scripts/smoke.mjs https://analytics.example.com
 *   AGENT_TOKEN=tsa_… node scripts/smoke.mjs https://analytics.example.com
 *   AGENT_TOKEN=tsa_… SITE_ID=1 node scripts/smoke.mjs http://localhost:8787 --write
 *   GO_SLUG=mjunaid node scripts/smoke.mjs https://analytics.example.com
 *
 * Read-only by default: headers, auth and the agent API. --write also sends
 * pageviews and an event through /api/collect (session ids start with
 * "smoketest", which internal-traffic exclusion drops) and checks that they
 * come back through the agent API, channels and AI assistants included. Use
 * --write against wrangler dev, not production.
 */
import { readFileSync } from 'node:fs';

const base = (process.argv[2] || 'http://localhost:8787').replace(/\/$/, '');
const write = process.argv.includes('--write');
const token = process.env.AGENT_TOKEN || '';
const siteId = process.env.SITE_ID || '';
const results = [];

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ ok: true, name, detail: detail || '' });
  } catch (err) {
    results.push({ ok: false, name, detail: err.message });
  }
}

function expect(cond, message) {
  if (!cond) throw new Error(message);
}

const get = (path, headers = {}) => fetch(base + path, { headers, redirect: 'manual' });
const auth = { authorization: `Bearer ${token}` };

await check('dashboard sends noindex', async () => {
  const res = await get('/login');
  const tag = res.headers.get('x-robots-tag') || '';
  expect(tag.includes('noindex'), `x-robots-tag is "${tag}"`);
  return tag;
});
await check('tracking script is served', async () => {
  const res = await get('/t.js');
  expect(res.status === 200, `HTTP ${res.status}`);
});
await check('collect answers CORS preflight', async () => {
  const res = await fetch(base + '/api/collect', { method: 'OPTIONS', headers: { origin: 'https://example.com' } });
  expect(res.status === 200, `HTTP ${res.status}`);
});
// Every hostname that serves the tracker for one of our products. One missing hostname means that product records nothing.
const { groups } = JSON.parse(readFileSync(new URL('../tracker-hosts.json', import.meta.url), 'utf8'));
const host = new URL(base).hostname;
for (const other of groups.filter((g) => g.includes(host)).flat().filter((h) => h !== host)) {
  await check(`tracker answers on ${other}`, async () => {
    const js = await fetch(`https://${other}/t.js`).catch((err) => { throw new Error(err.cause?.code || err.message); });
    expect(js.status === 200, `t.js HTTP ${js.status}`);
    const pre = await fetch(`https://${other}/api/collect`, { method: 'OPTIONS', headers: { origin: 'https://example.com' } });
    expect(pre.status === 200, `collect HTTP ${pre.status}`);
  });
}
await check('agent API refuses a missing token', async () => {
  const res = await get('/api/agent/summary');
  expect(res.status === 401, `HTTP ${res.status}`);
});
await check('agent API refuses a wrong token', async () => {
  const res = await get('/api/agent/summary', { authorization: 'Bearer tsa_not_a_real_token' });
  expect(res.status === 401, `HTTP ${res.status}`);
});
await check('agent API is read-only', async () => {
  const res = await fetch(base + '/api/agent/summary', { method: 'POST', headers: { authorization: 'Bearer tsa_x' } });
  expect(res.status === 405 || res.status === 401, `HTTP ${res.status}`);
});
await check('dashboard data needs a login', async () => {
  const res = await get('/api/analytics/1/overview?period=7d');
  expect(res.status === 401, `HTTP ${res.status}`);
});
// The booking short link sits behind "Book a call" buttons: a broken route loses bookings.
await check('booking short link route answers', async () => {
  const res = await fetch(`${base}/go/smoke-no-such-link`, { method: 'HEAD', redirect: 'manual' });
  expect(res.status === 404, `HTTP ${res.status}`);
});
if (process.env.GO_SLUG) {
  await check(`/go/${process.env.GO_SLUG} redirects to the booking page`, async () => {
    // HEAD is redirected without being counted as a click.
    const res = await fetch(`${base}/go/${process.env.GO_SLUG}`, { method: 'HEAD', redirect: 'manual' });
    const to = res.headers.get('location') || '';
    expect(res.status === 302 && /^https:\/\//.test(to), `HTTP ${res.status} → ${to || 'nowhere'}`);
    return to;
  });
}
// Every route cron-routes.js schedules. A route whose module fails to load answers 500, not 401.
for (const cron of ['gsc-sync', 'stripe-sync', 'bing-sync', 'ga4-sync', 'apps-sync']) {
  await check(`cron ${cron} needs the secret`, async () => {
    const res = await fetch(`${base}/api/cron/${cron}`, { method: 'POST' });
    expect(res.status === 401, `HTTP ${res.status}`);
  });
}

if (token) {
  let site;
  await check('agent index', async () => {
    const res = await get('/api/agent', auth);
    expect(res.status === 200, `HTTP ${res.status}`);
    const body = await res.json();
    site = body.site;
    const linked = Object.entries(body.sources).filter(([, v]) => v === true || v?.linked).map(([k]) => k);
    const cooling = (body.limits || []).filter((l) => l.cooldown_until).map((l) => l.provider);
    return `site ${site.id} ${site.domain}; linked: ${linked.join(', ')}${cooling.length ? `; cooling down: ${cooling.join(', ')}` : ''}`;
  });
  await check('agent summary', async () => {
    const res = await get('/api/agent/summary?days=7', auth);
    expect(res.status === 200, `HTTP ${res.status}`);
    const t = (await res.json()).traffic;
    expect(t && t.totals && Array.isArray(t.channels), 'missing traffic.totals or channels');
    return `${t.totals.sessions} sessions, ${t.ai_assistants.sessions} from AI assistants`;
  });
  await check('agent summary with filters and dates', async () => {
    const to = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 13 * 86400000).toISOString().slice(0, 10);
    const res = await get(`/api/agent/summary?from=${from}&to=${to}&channel_group=AI%20assistants`, auth);
    expect(res.status === 200, `HTTP ${res.status}`);
    const body = await res.json();
    expect(body.days === 14, `days ${body.days}`);
    return `${body.traffic.totals.sessions} AI-assistant sessions in 14 days`;
  });
  for (const path of ['/api/agent/search?days=28', '/api/agent/ga4?days=28']) {
    await check(`agent ${path.split('?')[0]}`, async () => {
      const res = await get(path, auth);
      expect(res.status === 200, `HTTP ${res.status}`);
      const body = await res.json();
      const parts = ['google', 'bing', 'ga4'].filter((k) => body[k]).map((k) => `${k}: ${body[k].linked ? 'linked' : 'not linked'}`);
      return parts.join(', ');
    });
  }
  await check('token for another site is refused', async () => {
    const res = await get('/api/agent/summary?site=999999', auth);
    expect(res.status === 403, `HTTP ${res.status}`);
  });

  if (write) {
    const sid = siteId || site?.id;
    const run = `smoketest-${Date.now().toString(36)}`;
    const send = (body) =>
      fetch(base + '/api/collect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ site_id: Number(sid), screen_width: 1280, ...body }) });
    await check('collect: pageview from ChatGPT', async () => {
      const res = await send({ type: 'pageview', visitor_id: `${run}-v`, session_id: `${run}-a`, pathname: '/smoke', referrer: 'https://chatgpt.com/' });
      expect(res.status === 200, `HTTP ${res.status}`);
    });
    await check('collect: pageview with utm_source=perplexity', async () => {
      const res = await send({ type: 'pageview', visitor_id: `${run}-w`, session_id: `${run}-b`, pathname: '/smoke', utm_source: 'perplexity' });
      expect(res.status === 200, `HTTP ${res.status}`);
    });
    await check('collect: event', async () => {
      const res = await send({ type: 'event', visitor_id: `${run}-v`, session_id: `${run}-a`, pathname: '/smoke', event_name: 'smoke_event' });
      expect(res.status === 200, `HTTP ${res.status}`);
    });
    await check('written visits come back through the agent API', async () => {
      const res = await get('/api/agent/summary?days=1&exclude_internal=0&channel_group=AI%20assistants&page=%2Fsmoke', auth);
      const t = (await res.json()).traffic;
      const names = t.ai_assistants.by_assistant.map((a) => a.assistant);
      expect(t.totals.sessions >= 2, `${t.totals.sessions} sessions`);
      expect(names.includes('ChatGPT') && names.includes('Perplexity'), `assistants: ${names.join(', ')}`);
      expect(t.events.some((e) => e.name === 'smoke_event'), 'event missing');
      return `${t.totals.sessions} sessions: ${names.join(', ')}`;
    });
    await check('internal-traffic exclusion drops smoke sessions', async () => {
      const res = await get('/api/agent/summary?days=1&exclude_internal=1&page=%2Fsmoke', auth);
      const t = (await res.json()).traffic;
      expect(t.totals.sessions === 0, `${t.totals.sessions} sessions still counted`);
    });
  }
}

const width = Math.max(...results.map((r) => r.name.length));
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(width)}  ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed against ${base}${token ? '' : ' (no AGENT_TOKEN: agent checks skipped)'}`);
process.exit(failed ? 1 : 0);
