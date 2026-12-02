import { createClientFromRequest } from 'npm:@base44/sdk@0.8.20';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { milestone_id, client_id, author_name, content, mentions } = await req.json();

    if (!milestone_id || !client_id || !content) {
      return Response.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const comment = await base44.asServiceRole.entities.MilestoneComment.create({
      milestone_id,
      client_id,
      author_name,
      content,
      mentions: mentions || [],
      is_internal: false,
    });

    return Response.json({ comment });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});