import { Fragment, useMemo } from 'react';
import { parseMarkdown, slug, inlineText } from '@/lib/markdown';

/**
 * Renders an untrusted Markdown report as React elements. Every string goes
 * through React's text escaping; there is no dangerouslySetInnerHTML, so HTML
 * or <script> in a report shows up as text. Links are http(s)/mailto only and
 * open in a new tab without a referrer.
 */
function Inline({ nodes }) {
  return (nodes || []).map((n, i) => {
    switch (n.t) {
      case 'strong':
        return <strong key={i}><Inline nodes={n.c} /></strong>;
      case 'em':
        return <em key={i}><Inline nodes={n.c} /></em>;
      case 'code':
        return <code key={i}>{n.v}</code>;
      case 'link':
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow ugc">
            <Inline nodes={n.c} />
          </a>
        );
      default:
        return <Fragment key={i}>{n.v}</Fragment>;
    }
  });
}

function Block({ b }) {
  switch (b.t) {
    case 'h': {
      const Tag = `h${Math.min(Math.max(b.level + 1, 2), 6)}`;
      return <Tag id={slug(inlineText(b.c))} className={`rp-h rp-h${b.level}`}><Inline nodes={b.c} /></Tag>;
    }
    case 'p':
      return <p><Inline nodes={b.c} /></p>;
    case 'ul':
    case 'ol': {
      const List = b.t;
      return (
        <List start={b.t === 'ol' && b.start !== 1 ? b.start : undefined}>
          {b.items.map((it, i) => (
            <li key={i}>
              <Inline nodes={it.c} />
              {it.sub.length > 0 && <ul>{it.sub.map((s, j) => <li key={j}><Inline nodes={s} /></li>)}</ul>}
            </li>
          ))}
        </List>
      );
    }
    case 'table':
      return (
        <div className="sp-table-wrap rp-table">
          <table className="sp-table">
            <thead>
              <tr className="sp-meta">{b.head.map((c, i) => <th key={i}><Inline nodes={c} /></th>)}</tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i}>{r.map((c, j) => <td key={j}><Inline nodes={c} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'pre':
      return <pre className="rp-pre">{b.v}</pre>;
    case 'quote':
      return <blockquote>{b.c.map((x, i) => <Block key={i} b={x} />)}</blockquote>;
    case 'hr':
      return <hr />;
    default:
      return null;
  }
}

export default function Markdown({ source, skipFirstH1 = false }) {
  const blocks = useMemo(() => {
    const all = parseMarkdown(source);
    return skipFirstH1 && all[0]?.t === 'h' && all[0].level === 1 ? all.slice(1) : all;
  }, [source, skipFirstH1]);
  return <div className="rp-md">{blocks.map((b, i) => <Block key={i} b={b} />)}</div>;
}
