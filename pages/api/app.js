import { adminDatabase, ApiError, authenticate, record, rows } from '@/server/database';
import { createPortalLink, portalRequest, portalWorkflows } from '@/server/portal';
import { providers } from '@/server/providers';
import { syncRecallCalls } from '@/server/recall';
import { afterRecordChange, userWorkflows, workflowsFor } from '@/server/workflows';

const readable = new Set([
  'ActionItem', 'CallLog', 'Client', 'ExecutiveSummaryConfig', 'GongCall',
  'Milestone', 'MondayConnection', 'ProjectTemplate', 'RecallCalendar', 'RiskKeyword',
]);
const readOnly = new Set(['MondayConnection', 'RecallCalendar']);
const actions = new Set(['list', 'filter', 'get', 'create', 'bulkCreate', 'update', 'delete']);
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function present(kind, value) {
  if (kind === 'MondayConnection') {
    return { id: value.id, account_name: value.account_name, monday_user_name: value.monday_user_name };
  }
  if (kind === 'CallLog') {
    const { transcript_text, ...call } = value;
    return call;
  }
  return value;
}

async function validatedPayload(entities, kind, value, user) {
  if (!object(value)) throw new ApiError(400, 'Expected an object.');
  const payload = { ...value };
  for (const field of ['id', 'tenant_id', 'created_date', 'updated_date', 'created_by', 'transcript_url', 'transcript_text']) {
    delete payload[field];
  }
  if (payload.client_id && !(await entities.Client.get(payload.client_id))) {
    throw new ApiError(404, 'Client not found.');
  }
  if (kind === 'Client') payload.created_by = user.email;
  return payload;
}

async function recordRequest(workflows, user, { kind, action, args }) {
  if (!readable.has(kind) || !actions.has(action) || !Array.isArray(args)) {
    throw new ApiError(400, 'Invalid record operation.');
  }

  const { entities } = workflows;
  const records = entities[kind];
  const [first, second, third] = args;
  if (action === 'list' || action === 'filter') {
    const criteria = action === 'filter' ? first || {} : {};
    const sort = action === 'filter' ? second : first;
    const limit = action === 'filter' ? third : second;
    if (!object(criteria) || (sort != null && (typeof sort !== 'string' || !/^-?\w+$/.test(sort)))) {
      throw new ApiError(400, 'Invalid filter or sort.');
    }
    const safeLimit = Number.isSafeInteger(limit) ? Math.min(1000, Math.max(1, limit)) : 1000;
    if (kind === 'MondayConnection' && Object.keys(criteria).some(key => key !== 'user_email')) {
      throw new ApiError(400, 'Invalid connection filter.');
    }
    return (await records.filter(criteria, sort ?? undefined, safeLimit)).map(value => present(kind, value));
  }
  if (action === 'get') {
    const value = await records.get(first);
    if (!value) throw new ApiError(404, 'Record not found.');
    return present(kind, value);
  }
  if (readOnly.has(kind)) throw new ApiError(403, 'Manage this connection from Integrations.');

  if (action === 'bulkCreate') {
    if (!Array.isArray(first) || first.length > 200) throw new ApiError(400, 'Invalid bulk insert.');
    if (!first.length) return [];
    const data = await Promise.all(first.map(item => validatedPayload(entities, kind, item, user)));
    const stored = await records.bulkCreate(data);
    for (const value of stored) await afterRecordChange(workflows, kind, 'create', value);
    return stored.map(value => present(kind, value));
  }
  if (action === 'delete') return records.delete(first);

  const payload = await validatedPayload(entities, kind, action === 'create' ? first : second, user);
  const before = kind === 'GongCall' && action === 'update' ? await records.get(first) : null;
  const value = action === 'create' ? await records.create(payload) : await records.update(first, payload);
  if (before?.status !== 'approved') await afterRecordChange(workflows, kind, action, value);
  return present(kind, value);
}

export const config = { api: { bodyParser: { sizeLimit: '1mb' } } };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Use POST.' });
  }

  try {
    const body = req.body;
    if (!object(body)) throw new ApiError(400, 'Expected a JSON object.');
    const user = await authenticate(req);
    const input = object(body.input) ? body.input : {};
    if (body.type === 'function' && portalWorkflows.has(body.name)) {
      return res.json(await portalRequest(adminDatabase(), user, body.name, input));
    }
    if (!user) throw new ApiError(401, 'Sign in to continue.');
    if (body.type === 'me') return res.json(user);
    if (body.type === 'analysis') return res.json(await providers.InvokeLLM(input));

    const db = adminDatabase();
    const workflows = workflowsFor(db, user);
    if (body.type === 'record') return res.json(await recordRequest(workflows, user, body));
    if (body.type === 'function') {
      if (body.name === 'createClientProject') {
        const { client, milestones } = input;
        if (!object(client) || !Array.isArray(milestones) || milestones.length > 200 || milestones.some(item => !object(item))) {
          throw new ApiError(400, 'Invalid client project.');
        }
        const clientPayload = await validatedPayload(
          workflows.entities, 'Client', { ...client, project_owner: client.project_owner || user.email }, user);
        const milestonePayloads = await Promise.all(milestones.map(item =>
          validatedPayload(workflows.entities, 'Milestone', item, user)));
        const [project, ...children] = await rows(db.rpc('create_client_project', {
          record_owner: user.id, client_payload: clientPayload, milestones: milestonePayloads,
        }));
        for (const child of children) await afterRecordChange(workflows, 'Milestone', 'create', record(child));
        return res.json(record(project));
      }
      if (body.name === 'createPortalLink') return res.json(await createPortalLink(workflows.entities, input.client_id));
      if (body.name === 'syncRecallCalls') return res.json(await syncRecallCalls(db, user.id));
      if (userWorkflows.has(body.name)) {
        if (body.name === 'sendExecutiveSummary' && typeof input.config_id !== 'string') {
          throw new ApiError(400, 'Select an executive summary configuration.');
        }
        if (body.name === 'testIntegration' && input.platform !== 'monday') {
          throw new ApiError(400, 'Select a supported integration.');
        }
        return res.json(await workflows.run(body.name, input));
      }
    }
    throw new ApiError(404, 'Operation not found.');
  } catch (error) {
    if (!(error instanceof ApiError)) console.error('Application API failed', error.name);
    return res.status(error.status || 500).json({ error: error instanceof ApiError ? error.message : 'Application request failed.' });
  }
}
