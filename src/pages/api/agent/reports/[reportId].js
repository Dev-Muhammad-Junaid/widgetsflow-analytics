import { getDb } from '@/lib/db';
import { withAgentToken } from '@/lib/withAgentToken';
import { getReport, saveReport, validateReportInput, RESERVED_SOURCES } from '@/lib/reports';

export const config = { api: { bodyParser: { sizeLimit: '1mb' } } };

/**
 * GET   /api/agent/reports/:id  → the report's Markdown, its findings (with current status) and week-over-week.
 * PATCH /api/agent/reports/:id  (write token) any of { title, markdown, date, findings, cost_usd, full }.
 *       Imported reports (source seo-agent) can't be changed.
 */
export default withAgentToken(
  async function handler(req, res) {
    const db = await getDb();
    const siteId = req.agent.siteId;
    const id = Number(req.query.reportId);
    if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Report not found' });

    if (req.method === 'PATCH') {
      const current = await db.prepare('SELECT source FROM reports WHERE id = ? AND site_id = ?').get(id, siteId);
      if (!current) return res.status(404).json({ error: 'Report not found' });
      if (RESERVED_SOURCES.includes(current.source)) return res.status(403).json({ error: 'Imported reports are read-only' });
      const { value, error } = validateReportInput(req.body, { partial: true });
      if (error) return res.status(400).json({ error });
      delete value.external_ref;
      const report = await saveReport(db, siteId, value, { id });
      return res.status(200).json({ report });
    }

    const report = await getReport(db, siteId, id);
    if (!report) return res.status(404).json({ error: 'Report not found' });
    return res.status(200).json({ report });
  },
  { methods: ['PATCH'] }
);
