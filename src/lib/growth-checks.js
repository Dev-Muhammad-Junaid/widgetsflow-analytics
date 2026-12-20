/**
 * Technical SEO and AI-readiness checks for a website: robots.txt (and which
 * search and AI crawlers it lets in), the sitemap, llms.txt, the home page's
 * search basics and structured data, and PageSpeed Insights.
 *
 * Parsing is pure and tested; fetching goes through fetchWithLimits so a run
 * respects the per-provider budgets.
 */
import { fetchWithLimits } from './rate-limit';

const UA = 'Mozilla/5.0 (compatible; WidgetsflowAnalyticsGrowth/1.0; +https://analytics.widgetsflow.com)';

/**
 * Crawlers that decide whether you can appear (and be cited) in search and
 * AI answers, and the ones that only collect training data. Blocking a
 * training crawler does not remove you from answers; blocking a search one does.
 */
export const CRAWLERS = [
  { token: 'Googlebot', owner: 'Google', role: 'search', note: 'Google Search, AI Overviews and AI Mode' },
  { token: 'Bingbot', owner: 'Microsoft', role: 'search', note: 'Bing, Copilot, and the index many AI tools search' },
  { token: 'OAI-SearchBot', owner: 'OpenAI', role: 'search', note: 'ChatGPT search results and citations' },
  { token: 'ChatGPT-User', owner: 'OpenAI', role: 'user', note: 'Pages ChatGPT opens for a user' },
  { token: 'PerplexityBot', owner: 'Perplexity', role: 'search', note: 'Perplexity answers and citations' },
  { token: 'Perplexity-User', owner: 'Perplexity', role: 'user', note: 'Pages Perplexity opens for a user' },
  { token: 'Claude-SearchBot', owner: 'Anthropic', role: 'search', note: 'Claude search results' },
  { token: 'Claude-User', owner: 'Anthropic', role: 'user', note: 'Pages Claude opens for a user' },
  { token: 'Applebot', owner: 'Apple', role: 'search', note: 'Siri, Spotlight and Safari suggestions' },
  { token: 'DuckAssistBot', owner: 'DuckDuckGo', role: 'search', note: 'DuckDuckGo AI answers' },
  { token: 'GPTBot', owner: 'OpenAI', role: 'training', note: 'Model training only' },
  { token: 'ClaudeBot', owner: 'Anthropic', role: 'training', note: 'Model training only' },
  { token: 'Google-Extended', owner: 'Google', role: 'training', note: 'Gemini training and grounding; not Search' },
  { token: 'Applebot-Extended', owner: 'Apple', role: 'training', note: 'Apple model training only' },
  { token: 'CCBot', owner: 'Common Crawl', role: 'training', note: 'Open dataset many models train on' },
  { token: 'Meta-ExternalAgent', owner: 'Meta', role: 'training', note: 'Meta AI training' },
  { token: 'Bytespider', owner: 'ByteDance', role: 'training', note: 'Model training only' },
];

// ───── robots.txt ─────

export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  const signals = [];
  let current = null;
  let lastWasAgent = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (field === 'sitemap') sitemaps.push(value);
    else if (field === 'content-signal') signals.push(value);
    else if ((field === 'allow' || field === 'disallow') && current) current.rules.push({ allow: field === 'allow', path: value });
  }
  return { groups, sitemaps, signals };
}

function ruleMatches(path, rule) {
  if (!rule.path) return false;
  const escaped = rule.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const anchored = escaped.endsWith('\\$') ? `${escaped.slice(0, -2)}$` : escaped;
  return new RegExp(`^${anchored}`).test(path);
}

/** Whether `token` may fetch `path`, by the robots.txt rules Google documents. */
export function robotsAllows(parsed, token, path = '/') {
  const name = token.toLowerCase();
  let best = null;
  for (const g of parsed.groups) {
    for (const a of g.agents) {
      if (a === '*' || !name.includes(a)) continue;
      if (!best || a.length > best.len) best = { group: g, len: a.length };
    }
  }
  const group = best?.group || parsed.groups.find((g) => g.agents.includes('*'));
  if (!group) return { allowed: true, explicit: false };
  let match = null;
  for (const rule of group.rules) {
    if (!ruleMatches(path, rule)) continue;
    const len = rule.path.length;
    if (!match || len > match.len || (len === match.len && rule.allow)) match = { allow: rule.allow, len };
  }
  return { allowed: match ? match.allow : true, explicit: !!best };
}

export function crawlerAccess(robotsText) {
  const parsed = parseRobots(robotsText);
  return {
    sitemaps: parsed.sitemaps,
    signals: parsed.signals,
    crawlers: CRAWLERS.map((c) => ({ ...c, ...robotsAllows(parsed, c.token, '/') })),
  };
}

// ───── sitemap ─────

export function parseSitemap(xml) {
  const text = String(xml || '');
  const locs = [...text.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
  const isIndex = /<sitemapindex[\s>]/i.test(text);
  return { isIndex, urls: isIndex ? [] : locs, children: isIndex ? locs : [] };
}

// ───── home page ─────

function attr(tag, name) {
  const m = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4] ?? '').trim() : null;
}

function metaContent(html, key, value) {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    if ((attr(m[0], key) || '').toLowerCase() === value) return attr(m[0], 'content');
  }
  return null;
}

function decode(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function collectTypes(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((n) => collectTypes(n, out));
    return;
  }
  const t = node['@type'];
  for (const v of [].concat(t || [])) if (typeof v === 'string' && !out.includes(v)) out.push(v);
  if (node['@graph']) collectTypes(node['@graph'], out);
  for (const key of ['mainEntity', 'offers', 'aggregateRating', 'publisher', 'author', 'itemListElement']) {
    if (node[key]) collectTypes(node[key], out);
  }
}

/** Search basics of one HTML page. */
export function inspectPage(html) {
  const page = String(html || '');
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(page)?.[1] || '');
  const description = decode(metaContent(page, 'name', 'description') || '');
  const robots = (metaContent(page, 'name', 'robots') || '').toLowerCase();
  const canonicalTag = [...page.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => (attr(t, 'rel') || '').toLowerCase() === 'canonical');
  const hreflang = [...page.matchAll(/<link\b[^>]*>/gi)].filter((m) => attr(m[0], 'hreflang')).length;
  const lang = attr(/<html\b[^>]*>/i.exec(page)?.[0] || '', 'lang');
  const h1 = (page.match(/<h1[\s>]/gi) || []).length;
  const types = [];
  let jsonLdErrors = 0;
  for (const m of page.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      collectTypes(JSON.parse(m[1]), types);
    } catch {
      jsonLdErrors += 1;
    }
  }
  return {
    title,
    title_length: title.length,
    description,
    description_length: description.length,
    noindex: /noindex/.test(robots),
    canonical: canonicalTag ? attr(canonicalTag, 'href') : null,
    lang,
    h1,
    hreflang,
    viewport: !!metaContent(page, 'name', 'viewport'),
    og_title: !!metaContent(page, 'property', 'og:title'),
    og_image: !!metaContent(page, 'property', 'og:image'),
    twitter_card: !!metaContent(page, 'name', 'twitter:card'),
    schema_types: types,
    schema_errors: jsonLdErrors,
    words: decode(page.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/gi, ' ')).split(' ').filter(Boolean).length,
  };
}

/**
 * Findings from one check run, worst first. Each has a level (fail, warn,
 * pass), an area, and a plain fix.
 */
export function findingsFor(check) {
  const out = [];
  const add = (level, area, text, fix) => out.push({ level, area, text, fix });
  const home = check.home || {};
  if (home.status && home.status >= 400) add('fail', 'Site', `The home page answered ${home.status}.`, 'Make sure the page loads for crawlers.');
  if (home.page?.noindex) add('fail', 'Indexing', 'The home page says noindex.', 'Remove the noindex robots meta tag.');
  if (check.robots?.status === 200) {
    const blocked = (check.robots.crawlers || []).filter((c) => !c.allowed);
    for (const c of blocked.filter((x) => x.role === 'search')) {
      add('fail', 'AI & search access', `robots.txt blocks ${c.token} (${c.note}).`, `Allow ${c.token} if you want to appear there.`);
    }
    const training = blocked.filter((x) => x.role === 'training').map((c) => c.token);
    if (training.length) add('pass', 'AI & search access', `Training-only crawlers blocked: ${training.join(', ')}. Answers and citations are unaffected.`);
    if (!blocked.some((c) => c.role === 'search')) add('pass', 'AI & search access', 'Search and AI answer crawlers can read the site.');
  } else if (check.robots) {
    add('warn', 'Crawling', 'No robots.txt found.', 'Add one with a Sitemap: line; crawlers then find every page.');
  }
  if (!check.sitemap?.urls) add('warn', 'Crawling', 'No sitemap found.', 'Publish /sitemap.xml and list it in robots.txt and Search Console.');
  else add('pass', 'Crawling', `Sitemap lists ${check.sitemap.urls} URL${check.sitemap.urls === 1 ? '' : 's'}.`);
  const p = home.page;
  if (p) {
    if (!p.title) add('fail', 'On-page', 'The home page has no title.', 'Add a <title> with what you do and for whom.');
    else if (p.title_length > 65) add('warn', 'On-page', `Title is ${p.title_length} characters; Google cuts it around 60.`, 'Lead with the main keyword and keep it under 60.');
    if (!p.description) add('warn', 'On-page', 'No meta description.', 'Write one (120–155 characters) that answers the searcher’s question.');
    if (!p.canonical) add('warn', 'On-page', 'No canonical link.', 'Add <link rel="canonical"> to stop duplicate URLs splitting signals.');
    if (p.h1 !== 1) add('warn', 'On-page', p.h1 ? `${p.h1} H1 headings on the home page.` : 'No H1 heading on the home page.', 'Use exactly one H1 that states the page topic.');
    if (!p.og_image) add('warn', 'On-page', 'No Open Graph image.', 'Add og:image so shared links and some AI tools show a preview.');
    const types = p.schema_types || [];
    if (!types.length) add('warn', 'Structured data', 'No structured data (JSON-LD).', 'Add Organization and WebSite, plus SoftwareApplication or Product for what you sell. AI answers and rich results read it.');
    else {
      add('pass', 'Structured data', `Structured data: ${types.slice(0, 6).join(', ')}.`);
      const describes = ['SoftwareApplication', 'WebApplication', 'MobileApplication', 'Product', 'Service', 'LocalBusiness'];
      if (!types.some((t) => describes.includes(t))) {
        add('warn', 'Structured data', 'Nothing describes what you offer.', 'Add SoftwareApplication (or Product / Service) with name, price, and rating; it feeds rich results and AI answers.');
      }
      if (!types.includes('WebSite')) add('info', 'Structured data', 'No WebSite markup.', 'Add WebSite with your name so Google shows the right site name.');
    }
    if (p.schema_errors) add('fail', 'Structured data', `${p.schema_errors} JSON-LD block${p.schema_errors === 1 ? '' : 's'} could not be parsed.`, 'Fix the JSON; Google ignores invalid blocks.');
  }
  if (check.llms?.found) add('pass', 'AI & search access', 'llms.txt is published.');
  else if (check.llms) add('info', 'AI & search access', 'No llms.txt. Optional: no major AI search engine has said it uses it.', null);
  const s = check.speed;
  if (s?.performance != null) {
    const perf = Math.round(s.performance * 100);
    if (perf < 50) add('fail', 'Speed', `Mobile performance score ${perf}/100.`, 'Defer third-party scripts and compress images; slow pages lose rankings and visitors.');
    else if (perf < 90) add('warn', 'Speed', `Mobile performance score ${perf}/100.`, 'Aim for 90+; see the PageSpeed report for the slowest items.');
    else add('pass', 'Speed', `Mobile performance score ${perf}/100.`);
  }
  if (s?.field) {
    const { lcp_ms: lcp, inp_ms: inp, cls } = s.field;
    if (lcp > 2500) add('warn', 'Core Web Vitals', `Real-user LCP ${(lcp / 1000).toFixed(1)}s (good is under 2.5s).`, 'Speed up the largest image or text block above the fold.');
    if (inp > 200) add('warn', 'Core Web Vitals', `Real-user INP ${inp}ms (good is under 200ms).`, 'Break up long JavaScript tasks.');
    if (cls > 0.1) add('warn', 'Core Web Vitals', `Real-user CLS ${cls} (good is under 0.1).`, 'Reserve space for images and embeds.');
  }
  const rank = { fail: 0, warn: 1, info: 2, pass: 3 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

// ───── PageSpeed Insights ─────

export function parsePageSpeed(json) {
  const cats = json?.lighthouseResult?.categories || {};
  const audits = json?.lighthouseResult?.audits || {};
  const score = (k) => (cats[k]?.score == null ? null : cats[k].score);
  const fieldFrom = (exp) => {
    const m = exp?.metrics;
    if (!m) return null;
    const p = (k) => m[k]?.percentile ?? null;
    const cls = p('CUMULATIVE_LAYOUT_SHIFT_SCORE');
    return {
      lcp_ms: p('LARGEST_CONTENTFUL_PAINT_MS'),
      inp_ms: p('INTERACTION_TO_NEXT_PAINT'),
      cls: cls == null ? null : cls / 100,
      category: exp.overall_category || null,
    };
  };
  const urlField = fieldFrom(json?.loadingExperience);
  const originField = fieldFrom(json?.originLoadingExperience);
  return {
    performance: score('performance'),
    seo: score('seo'),
    accessibility: score('accessibility'),
    best_practices: score('best-practices'),
    lab: {
      lcp_ms: audits['largest-contentful-paint']?.numericValue ?? null,
      tbt_ms: audits['total-blocking-time']?.numericValue ?? null,
      cls: audits['cumulative-layout-shift']?.numericValue ?? null,
    },
    field: urlField || originField,
    field_source: urlField ? 'page' : originField ? 'origin' : null,
  };
}

// ───── network ─────

export function siteOrigin(domain) {
  const raw = String(domain || '').trim();
  const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  return `${url.protocol}//${url.host}`;
}

async function getText(url, { maxBytes = 2_000_000 } = {}) {
  const started = Date.now();
  const res = await fetchWithLimits('site_fetch', url, { headers: { 'user-agent': UA, accept: '*/*' }, redirect: 'follow' }, { retries: 1, timeoutMs: 15000, budgetMs: 20000 });
  const text = (await res.text()).slice(0, maxBytes);
  return { status: res.status, url: res.url || url, type: res.headers.get('content-type') || '', text, ms: Date.now() - started };
}

async function loadSitemap(origin, robotsSitemaps) {
  const queue = robotsSitemaps.length ? robotsSitemaps.slice(0, 5) : [`${origin}/sitemap.xml`];
  const urls = new Set();
  const seen = new Set();
  let found = null;
  while (queue.length && seen.size < 8 && urls.size < 2000) {
    const next = queue.shift();
    if (seen.has(next)) continue;
    seen.add(next);
    try {
      const r = await getText(next);
      if (r.status !== 200) continue;
      const parsed = parseSitemap(r.text);
      if (!parsed.urls.length && !parsed.children.length) continue;
      found = found || next;
      parsed.urls.forEach((u) => urls.size < 2000 && urls.add(u));
      queue.push(...parsed.children.slice(0, 10));
    } catch {
      // a broken child sitemap should not stop the rest
    }
  }
  return { url: found, list: [...urls] };
}

export async function fetchPageSpeed(pageUrl, apiKey) {
  const params = new URLSearchParams({ url: pageUrl, strategy: 'mobile' });
  for (const c of ['performance', 'seo', 'accessibility', 'best-practices']) params.append('category', c);
  if (apiKey) params.set('key', apiKey);
  const res = await fetchWithLimits('pagespeed', `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${params}`, {}, { retries: 1, timeoutMs: 60000, budgetMs: 70000 });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `PageSpeed Insights answered ${res.status}`);
  return parsePageSpeed(body);
}

/** Run every check for one website. Returns the stored snapshot plus the sitemap's URLs. */
export async function runSiteChecks(domain, { pageSpeedKey = null, withSpeed = true } = {}) {
  const origin = siteOrigin(domain);
  const check = { origin, checked_at: new Date().toISOString() };

  try {
    const r = await getText(`${origin}/robots.txt`, { maxBytes: 200_000 });
    const isText = r.status === 200 && !/html/i.test(r.type);
    check.robots = isText ? { status: 200, ...crawlerAccess(r.text) } : { status: r.status };
  } catch (err) {
    check.robots = { status: 0, error: err.message };
  }

  const sm = await loadSitemap(origin, check.robots?.sitemaps || []);
  check.sitemap = sm.url ? { url: sm.url, urls: sm.list.length } : null;

  try {
    const r = await getText(`${origin}/`);
    check.home = { status: r.status, url: r.url, ms: r.ms, https: r.url.startsWith('https://'), page: r.status < 400 ? inspectPage(r.text) : null };
  } catch (err) {
    check.home = { status: 0, error: err.message };
  }

  try {
    const r = await getText(`${origin}/llms.txt`, { maxBytes: 50_000 });
    check.llms = { found: r.status === 200 && !/html/i.test(r.type) && r.text.trim().length > 0 };
  } catch {
    check.llms = { found: false };
  }

  if (withSpeed) {
    try {
      check.speed = await fetchPageSpeed(`${origin}/`, pageSpeedKey);
    } catch (err) {
      check.speed = { error: err.message };
    }
  }

  check.findings = findingsFor(check);
  return { check, sitemapUrls: sm.list };
}
