import { adminDatabase, rows } from '@/server/database';
import { secretsMatch, workflowsFor } from '@/server/workflows';

const jobKinds = {
  checkOverdueMilestones: 'Milestone',
  sendExecutiveSummary: 'ExecutiveSummaryConfig',
};

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Use POST.' });
  }
  const secret = process.env.JOBS_SECRET;
  if (!secret || !secretsMatch(req.headers.authorization, `Bearer ${secret}`)) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }
  const job = req.body?.job;
  if (!Object.hasOwn(jobKinds, job)) return res.status(400).json({ error: 'Unknown scheduled job.' });
  try {
    const db = adminDatabase();
    const owners = new Set();
    for (let offset = 0; ; offset += 500) {
      const page = await rows(db.from('app_records').select('owner_id').eq('kind', jobKinds[job])
        .order('owner_id').order('id').range(offset, offset + 499));
      for (const row of page) owners.add(row.owner_id);
      if (page.length < 500) break;
    }
    let failed = 0;
    for (const id of owners) {
      try {
        await workflowsFor(db, { id }).run(job, {});
      } catch {
        failed++;
      }
    }
    return res.status(failed ? 502 : 200).json({ processed: owners.size, failed });
  } catch {
    return res.status(500).json({ error: 'Scheduled job failed.' });
  }
}
