import { withAuth } from '@/lib/withAuth';
import { getDb } from '@/lib/db';
import { listReports, listFindings, saveReport, validateReportInput } from '@/lib/reports';
import { importReports, agentsForSite } from '@/lib/report-import';

export const config = { api: { bodyParser: { sizeLimit: '1mb' } } };

/**
 * GET  /api/sites/:id/reports → { reports, fix_list, agents }
 * POST { action: 'import' }  pull finished runs of this product's agents now
 * POST { action: 'add', title, markdown, date?, findings? }  paste a report (source 'manual')
 */
export default withAuth(async function handler(req, res) {
  const db = await getDb();
  const site = await db.prepare('SELECT id, name, domain, kind FROM sites WHERE id = ? AND user_id = ?').get(req.query.id, req.user.userId);
  if (!site) return res.status(404).json({ error: 'Product not found' });

  if (req.method === 'GET') {
    const [reports, fixList, agents] = await Promise.all([
      listReports(db, site.id, { limit: 100 }),
      listFindings(db, site.id, { status: 'all', limit: 1000 }),
      agentsForSite(db, site.id),
    ]);
    return res.status(200).json({ site, reports, fix_list: fixList, agents });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const action = req.body?.action;
  if (action === 'import') {
    const result = await importReports(db, { siteId: site.id, budgetMs: 50 * 1000 });
    return res.status(200).json(result);
  }
  if (action === 'add') {
    const { value, error } = validateReportInput({ ...req.body, source: 'manual' });
    if (error) return res.status(400).json({ error });
    const report = await saveReport(db, site.id, value, { createdBy: `user:${req.user.userId}` });
    return res.status(201).json({ report });
  }
  return res.status(400).json({ error: 'Unknown action' });
});
