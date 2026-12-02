/**
 * Triggered by entity automation on Milestone create/update.
 * Dispatches a milestone_update event to all subscribed integrations.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));

    const { event, data } = body;
    if (!data?.client_id) return Response.json({ skipped: true });

    await base44.asServiceRole.functions.invoke('dispatchToIntegrations', {
      event_type: 'milestone_update',
      client_id: data.client_id,
      data: {
        milestone_id: data.id,
        title: data.title,
        stage: data.stage,
        status: data.status,
        due_date: data.due_date,
        completed_date: data.completed_date,
        owner: data.owner,
        trigger: event?.type,
      },
    });

    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});