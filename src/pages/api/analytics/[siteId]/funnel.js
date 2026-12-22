import { getDb } from '@/lib/db';
import { withAuth } from '@/lib/withAuth';
import { parseDateRange, verifySiteOwnership } from '@/lib/analytics';
import { productFunnel } from '@/lib/product-funnel';

/** Visitors per step from first visit to payment, by channel. */
export default withAuth(async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const { siteId } = req.query;
  const site = await verifySiteOwnership(siteId, req.user.userId);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  res.status(200).json(await productFunnel(await getDb(), site.id, parseDateRange(req.query), req.query));
});
