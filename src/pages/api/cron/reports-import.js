import { getDb } from '@/lib/db';
import { importReports } from '@/lib/report-import';

/**
 * POST with x-cron-secret. Imports finished Claude Managed Agent runs (the
 * Monday SEO audit and any agent added to REPORT_AGENTS) as reports. Runs daily
 * after the Growth sync; sessions already imported are skipped, so a late or
 * manual run is picked up the next morning.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (process.env.CRON_SECRET && req.headers['x-cron-secret'] !== process.env.CRON_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const result = await importReports(await getDb());
    return res.status(200).json({ success: true, ...result, errors: result.errors.slice(0, 20) });
  } catch (err) {
    console.error('Reports import error:', err?.message || err);
    return res.status(500).json({ error: `Reports import failed: ${err?.message || err}` });
  }
}
