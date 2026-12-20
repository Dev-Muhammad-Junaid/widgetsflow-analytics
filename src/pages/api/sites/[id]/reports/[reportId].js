import { withAuth } from '@/lib/withAuth';
import { getDb } from '@/lib/db';
import { getReport, deleteReport } from '@/lib/reports';

/** GET one report (Markdown, findings, week-over-week); DELETE removes it. */
export default withAuth(async function handler(req, res) {
  const db = await getDb();
  const site = await db.prepare('SELECT id FROM sites WHERE id = ? AND user_id = ?').get(req.query.id, req.user.userId);
  if (!site) return res.status(404).json({ error: 'Product not found' });
  const id = Number(req.query.reportId);
  if (req.method === 'GET') {
    const report = await getReport(db, site.id, id);
    if (!report) return res.status(404).json({ error: 'Report not found' });
    return res.status(200).json({ report });
  }
  if (req.method === 'DELETE') {
    if (!(await deleteReport(db, site.id, id))) return res.status(404).json({ error: 'Report not found' });
    return res.status(200).json({ success: true });
  }
  res.setHeader('Allow', 'GET, DELETE');
  return res.status(405).json({ error: 'Method not allowed' });
});
