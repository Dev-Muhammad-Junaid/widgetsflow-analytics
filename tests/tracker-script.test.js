import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Runs the real public/t.js against a minimal page, so what a site sends is checked, not assumed.
const source = readFileSync(new URL('../public/t.js', import.meta.url), 'utf8');

function store() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

function load(address, { strip = false, referrer = '' } = {}) {
  const sent = [];
  const location = new URL(address);
  const attrs = { 'data-site': '7', ...(strip ? { 'data-strip-query': '' } : {}) };
  const document = {
    currentScript: {
      src: 'https://stats.example/t.js',
      getAttribute: (k) => attrs[k] ?? null,
      hasAttribute: (k) => k in attrs,
    },
    referrer,
    cookie: '',
    addEventListener: () => {},
  };
  const go = (state, title, url) => { location.href = new URL(url, location.href).href; };
  const history = { pushState: go, replaceState: go };
  const window = { addEventListener: () => {} };
  const navigator = { sendBeacon: (url, body) => sent.push({ endpoint: url, ...JSON.parse(body) }) };
  const now = (fn) => fn();
  new Function('window', 'document', 'location', 'history', 'navigator', 'screen', 'localStorage', 'sessionStorage', 'setTimeout', source)(
    window, document, location, history, navigator, { width: 1440, height: 900 }, store(), store(), now
  );
  return { sent, history, window };
}

describe('public/t.js', () => {
  it('sends the full address and referrer by default', () => {
    const { sent } = load('https://shop.example/find?q=red+shoes#top', { referrer: 'https://shop.example/cart?id=9' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      endpoint: 'https://stats.example/api/collect', site_id: '7', type: 'pageview', pathname: '/find',
      url: 'https://shop.example/find?q=red+shoes#top', referrer: 'https://shop.example/cart?id=9',
    });
  });

  it('data-strip-query keeps the query, hash and own-site referrer private', () => {
    const { sent, window } = load('https://shop.example/find?q=red+shoes&utm_source=news&ref=ali#t=1', {
      strip: true, referrer: 'https://shop.example/pay/secret-quote?q=1',
    });
    window.__ts.track('clicked');
    expect(sent).toHaveLength(2);
    for (const hit of sent) {
      expect(hit).toMatchObject({ url: 'https://shop.example/find', pathname: '/find', referrer: '', utm_source: 'news', ref: 'ali' });
      expect(JSON.stringify(hit)).not.toMatch(/red|secret|t=1/);
    }
  });

  it('data-strip-query keeps where an outside visitor came from, without its query', () => {
    const { sent } = load('https://shop.example/', { strip: true, referrer: 'https://www.google.com/search?q=private' });
    expect(sent[0].referrer).toBe('https://www.google.com/search');
    expect(load('https://shop.example/', { strip: true, referrer: 'not a url' }).sent[0].referrer).toBe('');
  });

  it('counts in-page navigation: every address by default, only new pages when stripping', () => {
    const plain = load('https://shop.example/find');
    plain.history.pushState(null, '', '/find?sort=price');
    plain.history.pushState(null, '', '/item');
    expect(plain.sent.map((h) => h.pathname)).toEqual(['/find', '/find', '/item']);

    const strip = load('https://shop.example/find', { strip: true });
    strip.history.pushState(null, '', '/find?sort=price');
    strip.history.replaceState(null, '', '/find?sort=name');
    strip.history.pushState(null, '', '/item?id=4');
    expect(strip.sent.map((h) => h.url)).toEqual(['https://shop.example/find', 'https://shop.example/item']);
  });
});
