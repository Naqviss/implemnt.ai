/**
 * Sends a sample test payload to a single integration by ID.
 * Also supports platform: 'monday' to verify the Monday.com connection.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const { integration_id, platform } = body;

    // Monday.com connection test
    if (platform === 'monday') {
      const user = await base44.auth.me();
      if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

      const connections = await base44.asServiceRole.entities.MondayConnection.filter({ user_email: user.email });
      if (!connections.length) return Response.json({ success: false, error: 'Monday.com not connected. Go to Integrations to connect.' });

      const access_token = connections[0].access_token;
      const boardsRes = await fetch('https://api.monday.com/v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: access_token },
        body: JSON.stringify({ query: '{ boards(limit: 50) { id name } }' }),
      });
      const boardsData = await boardsRes.json();
      if (boardsData.errors) return Response.json({ success: false, error: boardsData.errors[0]?.message || 'Monday API error' });

      return Response.json({
        success: true,
        user_name: connections[0].monday_user_name,
        account_name: connections[0].account_name,
        board_count: boardsData.data?.boards?.length ?? 0,
        boards: (boardsData.data?.boards || []).map(b => ({ id: b.id, name: b.name })),
      });
    }

    const { integration_id: id } = body;

    if (!id) return Response.json({ error: 'integration_id required' }, { status: 400 });

    const integrations = await base44.asServiceRole.entities.CRMIntegration.filter({ id });
    const integration = integrations[0];
    if (!integration) return Response.json({ error: 'Integration not found' }, { status: 404 });

    const samplePayload = {
      event_type: 'call_insights',
      occurred_at: new Date().toISOString(),
      _test: true,
      client: {
        id: 'test-client-001',
        company_name: 'Acme Corp (Test)',
        contact_name: 'Jane Smith',
        contact_email: 'jane@acme.com',
        onboarding_stage: 'integration',
        health_score: 78,
        arr: 50000,
      },
      data: {
        call_id: 'test-call-001',
        title: 'Weekly Check-in',
        call_date: new Date().toISOString(),
        duration_minutes: 32,
        sentiment: 'positive',
        ai_summary: 'Client is on track. Integration milestone nearly complete. Minor concern about training timeline.',
        action_items: [
          { action: 'Send API docs', owner: 'CSM', due_date: '2026-03-30' },
          { action: 'Schedule training session', owner: 'CSM', due_date: '2026-04-05' },
        ],
        risk_flags: [
          { keyword: 'training timeline', severity: 'low', context: 'concern about training timeline' }
        ],
        source: 'test',
      },
    };

    const headers = { 'Content-Type': 'application/json' };
    if (integration.auth_header_name && integration.auth_header_value) {
      headers[integration.auth_header_name] = integration.auth_header_value;
    }

    const res = await fetch(integration.webhook_url, {
      method: 'POST',
      headers,
      body: JSON.stringify(samplePayload),
    });

    const responseText = await res.text();

    if (!res.ok) {
      return Response.json({ success: false, status: res.status, response: responseText });
    }

    return Response.json({ success: true, status: res.status, response: responseText });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});