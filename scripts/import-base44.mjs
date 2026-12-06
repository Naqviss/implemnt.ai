import { readFile } from 'node:fs/promises';
import { adminDatabase, rows } from '../src/server/database.js';

const [file, flag, ...extra] = process.argv.slice(2);
if (!file || (flag && flag !== '--apply') || extra.length) {
  console.error('Usage: node --env-file=.env.local scripts/import-base44.mjs export.json [--apply]');
  process.exit(2);
}

const kinds = new Set([
  'ActionItem', 'CallLog', 'Client', 'ExecutiveSummaryConfig', 'GongCall',
  'Milestone', 'MilestoneComment', 'ProjectTemplate', 'RiskKeyword',
]);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function load() {
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  const plan = [];
  const keys = new Set();
  for (const { supabase_user_id: owner, entities } of manifest.accounts) {
    if (!uuid.test(owner || '') || !entities || typeof entities !== 'object') {
      throw new Error('Each account needs a Supabase Auth user ID and entity exports.');
    }
    for (const [kind, values] of Object.entries(entities)) {
      if (!kinds.has(kind) || !Array.isArray(values)) throw new Error(`Unsupported import entity: ${kind}`);
      for (const value of values) {
        const { id, created_date, updated_date, tenant_id, transcript_url, ...payload } = value;
        if (typeof id !== 'string' || !id.trim()) throw new Error(`Missing ID for ${kind}`);
        const key = JSON.stringify([owner, kind, id]);
        if (keys.has(key)) throw new Error(`Duplicate ${kind} ID in one account.`);
        keys.add(key);
        plan.push({
          owner_id: owner, kind, id, payload,
          created_at: created_date || new Date().toISOString(),
          updated_at: updated_date || created_date || new Date().toISOString(),
        });
      }
    }
  }
  return plan;
}

try {
  const plan = await load();
  const count = Object.create(null);
  for (const { kind } of plan) count[kind] = (count[kind] || 0) + 1;
  console.table(count);
  if (flag !== '--apply') {
    console.log('Dry run. No records written.');
  } else {
    const db = adminDatabase();
    for (const id of new Set(plan.map(row => row.owner_id))) {
      const { data, error } = await db.auth.admin.getUserById(id);
      if (error || !data.user) throw new Error('At least one Supabase Auth user is missing.');
    }
    for (let offset = 0; offset < plan.length; offset += 100) {
      await rows(db.from('app_records').upsert(plan.slice(offset, offset + 100), {
        onConflict: 'owner_id,kind,id', ignoreDuplicates: true,
      }));
    }
    console.log(`Processed ${plan.length} records. Existing records were preserved.`);
  }
} catch (error) {
  console.error('Import stopped:', error.message);
  process.exitCode = 1;
}
