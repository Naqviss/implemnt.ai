/**
 * Triggered by entity automation on GongCall update (when status → approved).
 * Dispatches call_insights event with Gong-sourced data.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));

    const { data } = body;
    if (!data?.client_id || data?.status !== 'approved') return Response.json({ skipped: true });

    await base44.asServiceRole.functions.invoke('dispatchToIntegrations', {
      event_type: 'call_insights',
      client_id: data.client_id,
      data: {
        call_id: data.id,
        gong_call_id: data.gong_call_id,
        title: data.title,
        call_date: data.call_date,
        duration_minutes: data.duration_minutes,
        participants: data.participants,
        ai_summary: data.ai_summary,
        structured_notes: data.structured_notes,
        extracted_milestones: data.extracted_milestones || [],
        crm_updates: data.crm_updates || [],
        source: 'gong',
      },
    });

    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});