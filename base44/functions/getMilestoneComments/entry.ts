import { createClientFromRequest } from 'npm:@base44/sdk@0.8.20';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { milestone_id } = await req.json();

    if (!milestone_id) {
      return Response.json({ error: 'milestone_id is required' }, { status: 400 });
    }

    const comments = await base44.asServiceRole.entities.MilestoneComment.filter(
      { milestone_id, is_internal: false },
      'created_date'
    );

    return Response.json({ comments });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});