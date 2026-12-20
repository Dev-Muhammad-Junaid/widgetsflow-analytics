/**
 * A small Markdown parser for reports written by agents and bots.
 *
 * Reports are untrusted text. This turns Markdown into a plain tree of blocks
 * and inline nodes; the page (src/components/reports/Markdown.js) renders the
 * tree as React elements, so text is always escaped and there is no path for
 * raw HTML or scripts. Links keep only http(s) and mailto URLs.
 *
 * Supports: ATX headings, paragraphs, ordered and unordered lists (one level of
 * nesting by indent), GFM tables, fenced code, blockquotes, horizontal rules,
 * **bold**, *italic* / _italic_, `code`, [links](url) and bare https:// URLs.
 */

const MAX_DEPTH = 6;

export function safeHref(url) {
  const u = String(url || '').trim();
  if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u)) return u;
  return null;
}

/** Inline Markdown → [{ t: 'text'|'strong'|'em'|'code'|'link', ... }]. */
export function parseInline(text, depth = 0) {
  const s = String(text ?? '');
  if (depth > MAX_DEPTH) return [{ t: 'text', v: s }];
  const out = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ t: 'text', v: buf });
    buf = '';
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const rest = s.slice(i);
    if (ch === '\\' && i + 1 < s.length && /[\\`*_[\]()#|!<>-]/.test(s[i + 1])) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = s.indexOf('`', i + 1);
      if (end > i) {
        flush();
        out.push({ t: 'code', v: s.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (rest.startsWith('**') || rest.startsWith('__')) {
      const mark = rest.slice(0, 2);
      const end = s.indexOf(mark, i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: 'strong', c: parseInline(s.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && s[i + 1] && s[i + 1] !== ' ' && s[i + 1] !== ch) {
      // _ only at a word boundary, so snake_case_names stay as they are.
      const okStart = ch === '*' || i === 0 || /[\s(]/.test(s[i - 1]);
      let end = s.indexOf(ch, i + 1);
      if (ch === '_') while (end > 0 && s[end + 1] && /\w/.test(s[end + 1])) end = s.indexOf(ch, end + 1);
      if (okStart && end > i + 1 && s[end - 1] !== ' ') {
        flush();
        out.push({ t: 'em', c: parseInline(s.slice(i + 1, end), depth + 1) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const m = /^\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/.exec(rest);
      if (m) {
        flush();
        const href = safeHref(m[2]);
        const label = parseInline(m[1] || m[2], depth + 1);
        out.push(href ? { t: 'link', href, c: label } : { t: 'text', v: m[1] || m[2] });
        i += m[0].length;
        continue;
      }
    }
    if ((ch === 'h' || ch === 'H') && /^https?:\/\//i.test(rest) && (i === 0 || /[\s(]/.test(s[i - 1]))) {
      const m = /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/i.exec(rest);
      if (m) {
        flush();
        out.push({ t: 'link', href: m[0], c: [{ t: 'text', v: m[0] }] });
        i += m[0].length;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return out;
}

function splitRow(line) {
  const cells = [];
  let cur = '';
  const s = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const isTableSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const listItem = (line) => /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);

/** Markdown → [{ t: 'h', level, c } | { t: 'p', c } | { t: 'ul'|'ol', items } | { t: 'table', head, rows } | { t: 'pre', v } | { t: 'quote', c } | { t: 'hr' }]. */
export function parseMarkdown(md) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      blocks.push({ t: 'pre', v: body.join('\n') });
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      blocks.push({ t: 'h', level: h[1].length, text: h[2], c: parseInline(h[2]) });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ t: 'hr' });
      i++;
      continue;
    }
    if (line.trim().startsWith('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        if (!isTableSep(lines[i])) rows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push({ t: 'table', head: head.map((c) => parseInline(c)), rows: rows.map((r) => r.map((c) => parseInline(c))) });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push({ t: 'quote', c: parseMarkdown(body.join('\n')) });
      continue;
    }
    const li = listItem(line);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const baseIndent = li[1].length;
      const items = [];
      while (i < lines.length) {
        const m = listItem(lines[i]);
        if (m && m[1].length <= baseIndent + 1) {
          items.push({ c: parseInline(m[3]), sub: [] });
          i++;
        } else if (m && items.length) {
          items[items.length - 1].sub.push(parseInline(m[3]));
          i++;
        } else if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) {
          const last = items[items.length - 1];
          last.c = last.c.concat({ t: 'text', v: ' ' }, parseInline(lines[i].trim()));
          i++;
        } else break;
      }
      blocks.push({ t: ordered ? 'ol' : 'ul', start: ordered ? parseInt(li[2], 10) || 1 : undefined, items });
      continue;
    }
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6})\s/.test(lines[i]) &&
      !/^\s*(```|~~~)/.test(lines[i]) &&
      !listItem(lines[i]) &&
      !/^\s*>/.test(lines[i]) &&
      !(lines[i].trim().startsWith('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      para.push(lines[i].trim());
      i++;
    }
    if (!para.length) para.push(lines[i++].trim());
    blocks.push({ t: 'p', c: parseInline(para.join(' ')) });
  }
  return blocks;
}

/** Plain text of inline nodes (for anchors and the outline). */
export function inlineText(nodes) {
  return (nodes || []).map((n) => (n.t === 'text' || n.t === 'code' ? n.v : inlineText(n.c))).join('');
}

/** Headings (level 2-3) for an outline. */
export function outline(blocks) {
  return blocks
    .filter((b) => b.t === 'h' && b.level >= 2 && b.level <= 3)
    .map((b) => ({ level: b.level, text: inlineText(b.c), id: slug(inlineText(b.c)) }));
}

export function slug(text) {
  return 'r-' + String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}
