import { getDb } from '@/lib/db';
import { withAgentToken } from '@/lib/withAgentToken';
import { listFindings } from '@/lib/reports';

/**
 * GET /api/agent/findings?status=open&severity=high&source=seo-agent&limit=200
 * The fix list across every report for the token's product: most severe first, then oldest.
 * status: open (default), fixed, ignored or all.
 */
export default withAgentToken(async function handler(req, res) {
  const db = await getDb();
  const q = req.query;
  const str = (v) => (typeof v === 'string' && v ? v : null);
  const out = await listFindings(db, req.agent.siteId, {
    status: str(q.status) || 'open',
    severity: str(q.severity),
    source: str(q.source),
    limit: q.limit,
  });
  return res.status(200).json(out);
});
