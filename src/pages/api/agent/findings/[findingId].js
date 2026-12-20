import { getDb } from '@/lib/db';
import { withAgentToken } from '@/lib/withAgentToken';
import { setFindingStatus } from '@/lib/reports';

/**
 * PATCH /api/agent/findings/:id (write token) { status: 'open'|'fixed'|'ignored', note? }
 * Marks a finding on the fix list. The note says what was done (e.g. the PR link).
 */
export default withAgentToken(
  async function handler(req, res) {
    const db = await getDb();
    const id = Number(req.query.findingId);
    if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Finding not found' });
    if (req.method === 'GET') {
      const f = await db.prepare('SELECT * FROM findings WHERE id = ? AND site_id = ?').get(id, req.agent.siteId);
      if (!f) return res.status(404).json({ error: 'Finding not found' });
      const reports = await db
        .prepare(`SELECT r.id, r.report_date AS date, r.source, r.title FROM report_findings rf JOIN reports r ON r.id = rf.report_id WHERE rf.finding_id = ? ORDER BY r.report_date DESC`)
        .all(id);
      return res.status(200).json({ finding: f, reports });
    }
    const status = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : '';
    const note = typeof req.body?.note === 'string' ? req.body.note : null;
    const finding = await setFindingStatus(db, req.agent.siteId, id, { status, note, by: `token:${req.agent.tokenId}:${req.agent.name || ''}` });
    if (!finding) return res.status(404).json({ error: 'Finding not found' });
    return res.status(200).json({ finding });
  },
  { methods: ['PATCH'] }
);
