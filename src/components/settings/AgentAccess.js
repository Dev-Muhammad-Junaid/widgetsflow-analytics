import { useCallback, useEffect, useState } from 'react';
import SettingsSection, { Notice } from './SettingsSection';

function fmt(ts) {
  if (!ts) return 'Never';
  return new Date(ts.replace(' ', 'T') + 'Z').toLocaleString();
}

/**
 * Site settings card: create, list and revoke agent tokens. Tokens read by
 * default; "Can write reports" adds the write scope (save reports, mark findings).
 * The plain token is only in component state right after creation.
 */
export default function AgentAccess({ siteId, number = '05' }) {
  const [tokens, setTokens] = useState([]);
  const [name, setName] = useState('');
  const [write, setWrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/sites/${siteId}/agent-tokens`);
    if (res.ok) setTokens((await res.json()).tokens || []);
  }, [siteId]);

  useEffect(() => {
    if (siteId) load();
  }, [siteId, load]);

  const create = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/sites/${siteId}/agent-tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name || 'Agent', write }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create token');
      setCreated(data);
      setName('');
      setWrite(false);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id) => {
    if (!confirm('Revoke this token? Agents using it will stop working.')) return;
    await fetch(`/api/sites/${siteId}/agent-tokens/${id}`, { method: 'DELETE' });
    if (created?.record?.id === id) setCreated(null);
    await load();
  };

  const copy = (text) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const example = `curl -H "Authorization: Bearer ${created?.token || 'tsa_…'}" \\\n  "${origin}/api/agent/summary?days=7"`;

  return (
    <SettingsSection
      number={`${number} / Agents`}
      title="Agent access"
      description={
        <p>
          Tokens for AI agents, such as a Claude Managed Agent or Grok Bot. A token reads this product&apos;s data (traffic,
          search, bookings or store numbers, whichever apply) from <code>/api/agent/*</code> and never sees other products.
          Tokens are read-only unless you tick <b>Can write reports</b>: then the agent can also save reports and mark
          fix-list items (<code>/api/agent/reports</code>, <code>/api/agent/findings</code>), and nothing else.
        </p>
      }
    >
      <Notice kind="error">{error}</Notice>

      {created && (
        <div className="sp-notice">
          <strong>Copy this token now. It won&apos;t be shown again.</strong>
          <div className="sp-copyline" style={{ marginTop: 10 }}>
            <code>{created.token}</code>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => copy(created.token)}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre style={{ fontSize: 12, marginTop: 10, whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)', color: 'var(--ink-muted-strong)' }}>{example}</pre>
        </div>
      )}

      <form onSubmit={create} className="sp-field-row">
        <div className="form-group">
          <label htmlFor="ag-name">Token name</label>
          <input id="ag-name" type="text" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="widgetsflow-seo agent" />
        </div>
        <label className="sp-check" style={{ alignSelf: 'center', display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />
          Can write reports
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create token'}
        </button>
      </form>

      {tokens.length > 0 && (
        <div className="sp-table-wrap">
        <table className="sp-table" style={{ minWidth: 520 }}>
          <thead>
            <tr className="sp-meta">
              <th>Name</th>
              <th>Token</th>
              <th>Access</th>
              <th>Created</th>
              <th>Last used</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.id} style={{ opacity: t.revoked_at ? 0.5 : 1 }}>
                <td>{t.name}</td>
                <td><code>{t.token_prefix}…</code></td>
                <td className="sp-meta">{String(t.scopes || 'read').includes('write') ? 'Read + write reports' : 'Read'}</td>
                <td className="sp-meta">{fmt(t.created_at)}</td>
                <td className="sp-meta">{fmt(t.last_used_at)}</td>
                <td style={{ textAlign: 'right' }}>
                  {t.revoked_at ? (
                    <span className="sp-meta sp-muted">Revoked</span>
                  ) : (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => revoke(t.id)}>Revoke</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </SettingsSection>
  );
}
