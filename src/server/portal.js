import { createHash, randomBytes } from 'node:crypto';
import { ApiError, entitiesFor, rows } from './database.js';

export const portalWorkflows = new Set(['getClientPortalData', 'getMilestoneComments', 'addMilestoneComment']);
const tokenHash = token => createHash('sha256').update(token).digest('hex');

export async function createPortalLink(entities, clientId) {
  if (!(await entities.Client.get(clientId))) throw new ApiError(404, 'Client not found.');
  const token = randomBytes(32).toString('base64url');
  await entities.PortalLink.create({
    client_id: clientId,
    token_hash: tokenHash(token),
    expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
  });
  return { path: `/clientportal?id=${encodeURIComponent(clientId)}#access=${token}` };
}

export async function portalRequest(db, user, name, body) {
  if (typeof body.client_id !== 'string') throw new ApiError(400, 'Client ID is required.');
  let entities = user ? entitiesFor(db, user.id) : null;
  let client = await entities?.Client.get(body.client_id);

  if (!client && typeof body.portal_token === 'string' && /^[\w-]{43}$/.test(body.portal_token)) {
    const link = await rows(db.from('app_records').select().eq('kind', 'PortalLink')
      .contains('payload', { token_hash: tokenHash(body.portal_token), client_id: body.client_id }).maybeSingle());
    if (link && Date.parse(link.payload.expires_at) > Date.now()) {
      entities = entitiesFor(db, link.owner_id);
      client = await entities.Client.get(body.client_id);
    }
  }
  if (!client) throw new ApiError(404, 'Portal link is invalid or expired.');

  if (name === 'getClientPortalData') {
    const milestones = await entities.Milestone.filter({ client_id: client.id }, 'sort_order');
    return {
      client: {
        id: client.id, company_name: client.company_name, onboarding_stage: client.onboarding_stage,
        contact_name: client.contact_name, target_go_live: client.target_go_live,
      },
      milestones: milestones.map(m => ({
        id: m.id, title: m.title, stage: m.stage, status: m.status, sort_order: m.sort_order,
        due_date: m.due_date, completed_date: m.completed_date, owner: m.owner, description: m.description,
      })),
    };
  }

  const milestone = await entities.Milestone.get(body.milestone_id);
  if (milestone?.client_id !== client.id) throw new ApiError(404, 'Milestone not found.');
  if (name === 'getMilestoneComments') {
    const comments = await entities.MilestoneComment.filter(
      { milestone_id: milestone.id, client_id: client.id, is_internal: false }, 'created_date',
    );
    return { comments: comments.map(({ id, author_name, content, mentions, created_date }) =>
      ({ id, author_name, content, mentions, created_date })) };
  }

  const { author_name, content } = body;
  if (typeof content !== 'string' || !content.trim() || content.length > 10000
    || typeof author_name !== 'string' || !author_name.trim() || author_name.length > 150) {
    throw new ApiError(400, 'Enter a name and comment.');
  }
  const comment = await entities.MilestoneComment.create({
    milestone_id: milestone.id, client_id: client.id, author_name, content,
    mentions: Array.isArray(body.mentions)
      ? body.mentions.filter(item => typeof item?.name === 'string').slice(0, 50)
        .map(({ name, team }) => ({ name: name.slice(0, 150), team: team === 'client' ? 'client' : 'vendor' }))
      : [],
    is_internal: false,
  });
  return { comment };
}
