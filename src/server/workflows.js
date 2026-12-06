import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError, entitiesFor } from './database.js';
import { providers } from './providers.js';
import analyzeCallTranscript from './functions/analyzeCallTranscript.js';
import checkOverdueMilestones from './functions/checkOverdueMilestones.js';
import dispatchToIntegrations from './functions/dispatchToIntegrations.js';
import mondayOAuth from './functions/mondayOAuth.js';
import onCallLogCreated from './functions/onCallLogCreated.js';
import onGongCallApproved from './functions/onGongCallApproved.js';
import onMilestoneChange from './functions/onMilestoneChange.js';
import processCallRiskToMonday from './functions/processCallRiskToMonday.js';
import recallCalendarOAuth from './functions/recallCalendarOAuth.js';
import searchMondayContacts from './functions/searchMondayContacts.js';
import sendCallToMonday from './functions/sendCallToMonday.js';
import sendExecutiveSummary from './functions/sendExecutiveSummary.js';
import sendToMonday from './functions/sendToMonday.js';
import syncChurnRiskToHubspot from './functions/syncChurnRiskToHubspot.js';
import testIntegration from './functions/testIntegration.js';

export const userWorkflows = new Set([
  'analyzeCallTranscript', 'mondayOAuth', 'recallCalendarOAuth', 'searchMondayContacts',
  'sendCallToMonday', 'sendExecutiveSummary', 'sendToMonday', 'syncChurnRiskToHubspot', 'testIntegration',
]);

const handlers = new Map(Object.entries({
  analyzeCallTranscript, checkOverdueMilestones, dispatchToIntegrations, mondayOAuth,
  onCallLogCreated, onGongCallApproved, onMilestoneChange, processCallRiskToMonday,
  recallCalendarOAuth, searchMondayContacts, sendCallToMonday, sendExecutiveSummary,
  sendToMonday, syncChurnRiskToHubspot, testIntegration,
}));

export function secretsMatch(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function oauthState(name, user, body) {
  const secret = process.env.OAUTH_STATE_SECRET;
  const origin = process.env.APP_ORIGIN;
  if (!secret || !origin) throw new ApiError(503, 'OAuth is not configured.');
  const path = name === 'mondayOAuth' ? '/integrations' : '/calendarbots';
  const redirect = new URL(path, origin).href;
  if (body.redirect_uri !== redirect) throw new ApiError(400, 'Invalid OAuth callback URL.');

  const sign = expires => createHmac('sha256', secret)
    .update(JSON.stringify([name, user.id, redirect, expires])).digest('base64url');

  if (body.action === 'get_auth_url') {
    const expires = Date.now() + 600000;
    return `${expires}.${sign(expires)}`;
  }

  const [timestamp, signature] = String(body.state || '').split('.');
  const expires = Number(timestamp);
  if (!Number.isSafeInteger(expires) || expires <= Date.now() || !secretsMatch(signature, sign(expires))) {
    throw new ApiError(400, 'Invalid or expired OAuth state. Connect again.');
  }
  return null;
}

export function workflowsFor(db, user) {
  const entities = entitiesFor(db, user.id);
  async function run(name, body) {
    const handler = handlers.get(name);
    if (!handler) throw new ApiError(404, 'Unknown workflow.');
    let state;
    if (['mondayOAuth', 'recallCalendarOAuth'].includes(name)
      && ['get_auth_url', 'exchange_code'].includes(body.action)) {
      state = oauthState(name, user, body);
    }
    const response = await handler({ json: async () => body }, app);
    const data = await response.json();
    if (response.ok && state && data.auth_url) {
      const url = new URL(data.auth_url);
      url.searchParams.set('state', state);
      data.auth_url = url.href;
    }
    if (!response.ok) {
      console.error('Workflow failed', name, response.status);
      throw new ApiError(response.status, response.status >= 500 ? 'Workflow failed.' : data.error || 'Workflow failed.');
    }
    return data;
  }

  const scope = { entities, functions: { invoke: async (name, body) => ({ data: await run(name, body) }) }, integrations: { Core: providers } };
  const app = { ...scope, auth: { me: async () => user }, asServiceRole: scope };
  return { entities, run };
}

export async function afterRecordChange(workflows, entity, action, data) {
  const name = entity === 'Milestone' ? 'onMilestoneChange'
    : entity === 'CallLog' && action === 'create' ? 'onCallLogCreated'
    : entity === 'GongCall' && data.status === 'approved' ? 'onGongCallApproved'
    : null;
  if (!name) return;
  try {
    await workflows.run(name, { data, event: { type: action } });
  } catch (error) {
    // The record is already committed. Do not report its save as failed.
    console.error('Record automation failed', name, error.status || 500);
  }
}
