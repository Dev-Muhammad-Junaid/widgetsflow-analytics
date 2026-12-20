import { getDb } from '@/lib/db';
import { withAgentToken } from '@/lib/withAgentToken';
import { listReports, saveReport, validateReportInput } from '@/lib/reports';

export const config = { api: { bodyParser: { sizeLimit: '1mb' } } };

/**
 * GET  /api/agent/reports?limit=50&source=grok-bot  → reports for the token's product, newest first (no bodies).
 * POST /api/agent/reports (write token) { title, markdown, date?, source?, findings?, cost_usd?, external_ref?, full? }
 *      Saves a report. Posting again with the same external_ref updates that report.
 */
export default withAgentToken(
  async function handler(req, res) {
    const db = await getDb();
    const siteId = req.agent.siteId;

    if (req.method === 'POST') {
      const { value, error } = validateReportInput(req.body, { defaultSource: 'agent' });
      if (error) return res.status(400).json({ error });
      const existed = value.external_ref
        ? await db.prepare('SELECT source FROM reports WHERE site_id = ? AND external_ref = ?').get(siteId, value.external_ref)
        : null;
      if (existed && existed.source !== value.source) {
        return res.status(409).json({ error: `external_ref belongs to a ${existed.source} report` });
      }
      const report = await saveReport(db, siteId, value, { createdBy: `token:${req.agent.tokenId}:${req.agent.name || ''}`.slice(0, 120) });
      return res.status(existed ? 200 : 201).json({ report, updated: Boolean(existed) });
    }

    const source = typeof req.query.source === 'string' && req.query.source ? req.query.source : null;
    return res.status(200).json({ reports: await listReports(db, siteId, { limit: req.query.limit, source }) });
  },
  { methods: ['POST'] }
);
