/**
 * Triggered by entity automation on CallLog create.
 * 1. Auto-runs risk analysis + Monday.com update (CSM workflow)
 * 2. Dispatches call_insights event to all subscribed integrations
 */

export default async function handler(req, app) {
  try {
    const body = await req.json().catch(() => ({}));

    const { data } = body;
    if (!data?.id) return Response.json({ skipped: true });

    // Auto-run risk detection + Monday update for every new call with a transcript
    if ((data.notes && data.notes.trim()) || data.transcript_url) {
      await app.asServiceRole.functions.invoke('processCallRiskToMonday', {
        call_log_id: data.id,
      });
    }

    if (!data?.client_id) return Response.json({ skipped: 'no client_id' });

    await app.asServiceRole.functions.invoke('dispatchToIntegrations', {
      event_type: 'call_insights',
      client_id: data.client_id,
      data: {
        call_id: data.id,
        title: data.title,
        call_date: data.call_date,
        duration_minutes: data.duration_minutes,
        attendees: data.attendees,
        sentiment: data.sentiment,
        ai_summary: data.ai_summary,
        action_items: data.action_items || [],
        risk_flags: data.risk_flags || [],
        source: data.source === 'recall' ? 'recall' : 'manual',
      },
    });

    return Response.json({ success: true, call_id: data.id });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}