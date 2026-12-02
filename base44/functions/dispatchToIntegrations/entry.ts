/**
 * Generic integration dispatcher.
 * Called by entity automations and manual triggers.
 *
 * Payload shape:
 * {
 *   event_type: "churn_risk" | "milestone_update" | "call_insights" | "task_update" | "onboarding_stage_change",
 *   client_id: string,
 *   data: { ...event-specific fields }
 * }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

async function postToIntegration(integration, payload) {
  const headers = { 'Content-Type': 'application/json' };
  if (integration.auth_header_name && integration.auth_header_value) {
    headers[integration.auth_header_name] = integration.auth_header_value;
  }
  const res = await fetch(integration.webhook_url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    const { event_type, client_id, data } = body;

    if (!event_type || !client_id) {
      return Response.json({ error: 'event_type and client_id are required' }, { status: 400 });
    }

    // Load client info for context
    const clients = await base44.asServiceRole.entities.Client.filter({ id: client_id });
    const client = clients[0];
    if (!client) return Response.json({ error: 'Client not found' }, { status: 404 });

    // Find integrations that subscribe to this event type
    const allIntegrations = await base44.asServiceRole.entities.CRMIntegration.filter({ enabled: true });
    const matching = allIntegrations.filter(i =>
      !i.event_types || i.event_types.length === 0 || i.event_types.includes(event_type)
    );

    const envelope = {
      event_type,
      occurred_at: new Date().toISOString(),
      client: {
        id: client.id,
        company_name: client.company_name,
        contact_name: client.contact_name,
        contact_email: client.contact_email,
        onboarding_stage: client.onboarding_stage,
        health_score: client.health_score,
        arr: client.arr,
      },
      data,
    };

    const results = [];
    for (const integration of matching) {
      try {
        await postToIntegration(integration, envelope);
        await base44.asServiceRole.entities.CRMIntegration.update(integration.id, { last_sync: new Date().toISOString() });
        results.push({ integration: integration.name, status: 'ok' });
      } catch (e) {
        results.push({ integration: integration.name, status: 'error', error: e.message });
      }
    }

    return Response.json({ success: true, event_type, dispatched_to: results.length, results });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});