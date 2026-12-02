import { createClientFromRequest } from 'npm:@base44/sdk@0.8.20';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { client_id } = await req.json();

    if (!client_id) {
      return Response.json({ error: 'client_id is required' }, { status: 400 });
    }

    const [clients, milestones] = await Promise.all([
      base44.asServiceRole.entities.Client.filter({ id: client_id }),
      base44.asServiceRole.entities.Milestone.filter({ client_id }, 'sort_order'),
    ]);

    const client = clients[0] || null;

    return Response.json({ client, milestones });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});