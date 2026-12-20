import { withAuth } from '@/lib/withAuth';
import { getDb } from '@/lib/db';
import { setFindingStatus } from '@/lib/reports';

/** PATCH { status: open|fixed|ignored, note? } — mark a finding on the fix list. */
export default withAuth(async function handler(req, res) {
  if (req.method !== 'PATCH') {
    res.setHeader('Allow', 'PATCH');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const db = await getDb();
  const site = await db.prepare('SELECT id FROM sites WHERE id = ? AND user_id = ?').get(req.query.id, req.user.userId);
  if (!site) return res.status(404).json({ error: 'Product not found' });
  try {
    const finding = await setFindingStatus(db, site.id, Number(req.query.findingId), {
      status: String(req.body?.status || ''),
      note: typeof req.body?.note === 'string' ? req.body.note : null,
      by: 'dashboard',
    });
    if (!finding) return res.status(404).json({ error: 'Finding not found' });
    return res.status(200).json({ finding });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    throw err;
  }
});
