import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = today.toISOString().split('T')[0];

    // Fetch all non-completed milestones
    const allMilestones = await base44.asServiceRole.entities.Milestone.list();
    const overdue = allMilestones?.filter(m =>
      m.due_date &&
      m.due_date < todayStr &&
      m.status !== 'completed'
    );

    if (overdue.length === 0) {
      return Response.json({ message: 'No overdue milestones', count: 0 });
    }

    // Group by client
    const byClient = {};
    for (const m of overdue) {
      if (!byClient[m.client_id]) byClient[m.client_id] = [];
      byClient[m.client_id].push(m);
    }

    const clients = await base44.asServiceRole.entities.Client.list();
    const clientMap = Object.fromEntries(clients.map(c => [c.id, c]));

    const results = [];

    for (const [clientId, milestones] of Object.entries(byClient)) {
      const client = clientMap[clientId];
      if (!client) continue;

      const ownerEmail = client.project_owner || client.csm_owner;
      if (!ownerEmail) continue;

      // Reduce health score by 5 per overdue milestone (min 0)
      const penalty = milestones.length * 5;
      const newHealth = Math.max(0, (client.health_score || 80) - penalty);
      await base44.asServiceRole.entities.Client.update(clientId, { health_score: newHealth });

      // Send email alert
      const milestoneList = milestones
        .map(m => `• ${m.title} (due ${m.due_date}, stage: ${m.stage})`)
        .join('\n');

      await base44.asServiceRole.integrations.Core.SendEmail({
        to: ownerEmail,
        subject: `⚠ ${milestones.length} overdue milestone${milestones.length > 1 ? 's' : ''} — ${client.company_name}`,
        body: `Hi,\n\nThe following milestones for <strong>${client.company_name}</strong> are past their due date:\n\n${milestoneList}\n\nPlease review and update their status in Implemnt.\n\nProject health score has been adjusted to ${newHealth}.\n\n— Implemnt`,
      });

      results.push({ client: client.company_name, overdue: milestones.length, owner_notified: ownerEmail });
    }

    return Response.json({ message: 'Overdue check complete', results, total_overdue: overdue.length });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});