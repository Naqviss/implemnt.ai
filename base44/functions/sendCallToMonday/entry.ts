import { createClientFromRequest } from 'npm:@base44/sdk@0.8.31';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();

    // All actions require a Monday.com connection
    const connections = await base44.asServiceRole.entities.MondayConnection.filter({ user_email: user.email });
    if (!connections.length) {
      return Response.json({ error: 'Monday.com not connected. Please connect in Integrations.' }, { status: 400 });
    }
    const access_token = connections[0].access_token;

    // ── Auto-fill: AI suggests status, priority, and timeline updates ───────
    // When an existing item is selected, fetches its current timeline so the
    // AI can suggest updated project dates (e.g. push out if delays mentioned).
    if (body.action === 'auto_fill') {
      const { call_log_id, status_labels, priority_labels, item_id, board_id, timeline_col_id, timeline_col_type } = body;
      if (!call_log_id) return Response.json({ error: 'call_log_id required' }, { status: 400 });

      const callLog = await base44.asServiceRole.entities.CallLog.get(call_log_id);
      if (!callLog) return Response.json({ error: 'CallLog not found' }, { status: 404 });

      // Fetch the selected item's current timeline value (if an existing item)
      let currentTimeline = null;
      if (item_id && board_id && timeline_col_id) {
        try {
          const itemRes = await fetch('https://api.monday.com/v2', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: access_token },
            body: JSON.stringify({
              query: `{ items (ids: [${item_id}]) { column_values(ids: [${JSON.stringify(timeline_col_id)}]) { text value } } }`,
            }),
          });
          const itemData = await itemRes.json();
          const colVal = itemData.data?.items?.[0]?.column_values?.[0];
          if (colVal?.value) {
            try {
              const parsed = JSON.parse(colVal.value);
              if (timeline_col_type === 'date') {
                currentTimeline = { from: parsed.date || '', to: '' };
              } else {
                currentTimeline = { from: parsed.from || parsed.start || '', to: parsed.to || parsed.end || '' };
              }
            } catch (_) {
              currentTimeline = { from: colVal.text || '', to: '' };
            }
          }
        } catch (_) {}
      }

      // Gather transcript text
      let transcript = '';
      if (callLog.transcript_url) {
        try {
          const txRes = await fetch(callLog.transcript_url);
          const txData = await txRes.json();
          if (Array.isArray(txData)) {
            transcript = txData.map(seg => {
              const text = seg.words ? seg.words.map(w => w.text).join(' ') : (seg.text || '');
              return `${seg.speaker || 'Speaker'}: ${text}`;
            }).join('\n');
          } else if (typeof txData === 'string') {
            transcript = txData;
          }
        } catch (_) {}
      }
      if (!transcript.trim()) transcript = callLog.notes || '';
      if (!transcript.trim()) transcript = callLog.ai_summary || '';

      // Gather risk keywords with monday_status_value mappings
      const riskKeywords = await base44.asServiceRole.entities.RiskKeyword.filter({ active: true });
      const statusKeywordMappings = riskKeywords
        .filter(k => k.monday_status_value)
        .map(k => ({ keyword: k.keyword, status: k.monday_status_value, category: k.category }));

      const riskFlagsText = (callLog.risk_flags || [])
        .map(r => `${r.keyword} (${r.severity}): ${r.context}`)
        .join('; ');

      const today = new Date().toISOString().slice(0, 10);
      const hasCurrentTimeline = currentTimeline && (currentTimeline.from || currentTimeline.to);

      const prompt = `You are a Customer Success analyst. Based on the call data below, suggest the best Monday.com column values.

CALL TITLE: ${callLog.title || ''}
CALL DATE: ${callLog.call_date || ''}
SENTIMENT: ${callLog.sentiment || 'unknown'}
AI SUMMARY: ${callLog.ai_summary || 'N/A'}
RISK FLAGS: ${riskFlagsText || 'None'}

CONFIGURED STATUS KEYWORD MAPPINGS (if these keywords are relevant, prefer the mapped status):
${JSON.stringify(statusKeywordMappings)}

AVAILABLE STATUS LABELS (pick exactly one that best fits the call outcome):
${JSON.stringify(status_labels || [])}

AVAILABLE PRIORITY LABELS (pick exactly one based on urgency/risk severity):
${JSON.stringify(priority_labels || [])}

${hasCurrentTimeline
  ? `CURRENT PROJECT TIMELINE on the Monday item:\n  Start: ${currentTimeline.from || 'N/A'}\n  End: ${currentTimeline.to || 'N/A'}\n\nBased on the call transcript and risk flags, suggest UPDATED project dates. If the call mentions delays, blockers, or timeline risks, push the dates out accordingly. If things are on track, you may keep the current dates. Only change dates if the call provides a clear reason to do so.`
  : 'No existing timeline on this item yet. Suggest a new project timeline based on the action items and urgency.'
}

TRANSCRIPT EXCERPT:
${transcript.slice(0, 8000)}

Today is ${today}. ${hasCurrentTimeline
  ? 'Return the suggested timeline_from and timeline_to as YYYY-MM-DD dates (these may be the same as current if no change is needed, or updated if the call warrants it).'
  : 'If the call indicates something is blocked or at risk, use a shorter timeline (1-2 weeks). If things are on track, use a 2-4 week timeline.'
}

Return JSON with:
- status: one of the available status labels, or "" if none fit
- priority: one of the available priority labels, or "" if none fit
- timeline_from: YYYY-MM-DD date or ""
- timeline_to: YYYY-MM-DD date or "" (leave empty if only a single date makes sense)
- reasoning: brief explanation of why these dates were suggested (mention if keeping current dates or pushing them out and why)`;

      const aiResult = await base44.asServiceRole.integrations.Core.InvokeLLM({
        prompt,
        response_json_schema: {
          type: 'object',
          properties: {
            status: { type: 'string' },
            priority: { type: 'string' },
            timeline_from: { type: 'string' },
            timeline_to: { type: 'string' },
            reasoning: { type: 'string' },
          },
        },
      });

      let result = aiResult;
      if (typeof result === 'string') {
        try { result = JSON.parse(result); } catch (_) { result = {}; }
      }

      const validated = {
        status: (status_labels || []).includes(result.status) ? result.status : '',
        priority: (priority_labels || []).includes(result.priority) ? result.priority : '',
        timeline_from: result.timeline_from || '',
        timeline_to: result.timeline_to || '',
        reasoning: result.reasoning || '',
      };

      return Response.json({ ok: true, suggestions: validated, current_timeline: currentTimeline });
    }

    // ── Get options: boards, items, columns, users ──────────────────────────
    if (body.action === 'get_options') {
      const boardsQuery = '{ boards(limit: 30) { id name columns { id title type settings_str } items_page(limit: 200) { items { id name } } } }';
      const res = await fetch('https://api.monday.com/v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: access_token },
        body: JSON.stringify({ query: boardsQuery }),
      });
      const data = await res.json();

      let users = [];
      try {
        const usersRes = await fetch('https://api.monday.com/v2', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: access_token },
          body: JSON.stringify({ query: '{ users { id name } }' }),
        });
        const usersData = await usersRes.json();
        users = usersData.data?.users || [];
      } catch (_) {}

      const boards = (data.data?.boards || []).map(b => {
        const columns = (b.columns || []).map(c => {
          let labels = [];
          if (c.type === 'color' || c.type === 'status') {
            try {
              const settings = JSON.parse(c.settings_str || '{}');
              if (Array.isArray(settings.labels)) {
                labels = settings.labels.map(l => l.name);
              } else if (settings.labels && typeof settings.labels === 'object') {
                labels = Object.values(settings.labels);
              }
            } catch (_) {}
          }
          return { id: c.id, title: c.title, type: c.type, labels };
        });
        return {
          id: b.id,
          name: b.name,
          items: (b.items_page?.items || []).map(i => ({ id: i.id, name: i.name })),
          columns,
        };
      });

      return Response.json({ boards, users });
    }

    // ── Send call to Monday ──────────────────────────────────────────────────
    if (body.action === 'send') {
      const { call_log_id, board_id, item_id, item_name, status, priority, timeline, assignee } = body;
      if (!call_log_id || !board_id) return Response.json({ error: 'call_log_id and board_id required' }, { status: 400 });

      const callLog = await base44.asServiceRole.entities.CallLog.get(call_log_id);
      if (!callLog) return Response.json({ error: 'CallLog not found' }, { status: 404 });

      let targetItemId = item_id;

      if (!targetItemId) {
        const name = item_name || callLog.title || 'Call Follow-up';
        const createRes = await fetch('https://api.monday.com/v2', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: access_token },
          body: JSON.stringify({
            query: `mutation { create_item(board_id: ${board_id}, item_name: ${JSON.stringify(name)}, create_labels_if_missing: true) { id } }`,
          }),
        });
        const createData = await createRes.json();
        if (createData.errors) return Response.json({ error: createData.errors[0]?.message || 'Create failed' }, { status: 400 });
        targetItemId = createData.data?.create_item?.id;
      }

      if (!targetItemId) return Response.json({ error: 'Could not find or create item' }, { status: 400 });

      if (status && status.col_id && status.value) {
        await fetch('https://api.monday.com/v2', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: access_token },
          body: JSON.stringify({
            query: `mutation { change_simple_column_value(item_id: ${targetItemId}, board_id: ${board_id}, column_id: ${JSON.stringify(status.col_id)}, value: ${JSON.stringify(status.value)}, create_labels_if_missing: true) { id } }`,
          }),
        }).catch(() => {});
      }

      if (priority && priority.col_id && priority.value) {
        await fetch('https://api.monday.com/v2', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: access_token },
          body: JSON.stringify({
            query: `mutation { change_simple_column_value(item_id: ${targetItemId}, board_id: ${board_id}, column_id: ${JSON.stringify(priority.col_id)}, value: ${JSON.stringify(priority.value)}, create_labels_if_missing: true) { id } }`,
          }),
        }).catch(() => {});
      }

      if (timeline && timeline.col_id && timeline.from) {
        let val;
        if (timeline.type === 'date') {
          val = JSON.stringify({ date: timeline.from });
        } else {
          val = JSON.stringify({ from: timeline.from, to: timeline.to || timeline.from });
        }
        await fetch('https://api.monday.com/v2', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: access_token },
          body: JSON.stringify({
            query: `mutation { change_column_value(item_id: ${targetItemId}, board_id: ${board_id}, column_id: ${JSON.stringify(timeline.col_id)}, value: ${JSON.stringify(val)}) { id } }`,
          }),
        }).catch(() => {});
      }

      if (assignee && assignee.col_id && assignee.user_id) {
        const peopleVal = JSON.stringify({ personsAndTeams: [{ id: Number(assignee.user_id), kind: 'person' }] });
        await fetch('https://api.monday.com/v2', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: access_token },
          body: JSON.stringify({
            query: `mutation { change_column_value(item_id: ${targetItemId}, board_id: ${board_id}, column_id: ${JSON.stringify(assignee.col_id)}, value: ${JSON.stringify(peopleVal)}) { id } }`,
          }),
        }).catch(() => {});
      }

      const callTitle = callLog.title || 'Call';
      const callDate = callLog.call_date ? new Date(callLog.call_date).toLocaleDateString() : '';
      const summary = callLog.ai_summary || (callLog.notes ? callLog.notes.slice(0, 500) : '');
      const updateBody = `📞 **Call Sync** — ${callTitle}${callDate ? ' (' + callDate + ')' : ''}\n\n${summary}`;
      await fetch('https://api.monday.com/v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: access_token },
        body: JSON.stringify({
          query: `mutation { create_update(item_id: ${targetItemId}, body: ${JSON.stringify(updateBody)}) { id } }`,
        }),
      }).catch(() => {});

      let accountSlug = '';
      try {
        const acctRes = await fetch('https://api.monday.com/v2', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: access_token },
          body: JSON.stringify({ query: '{ account { slug } }' }),
        });
        const acctData = await acctRes.json();
        accountSlug = acctData.data?.account?.slug || '';
      } catch (_) {}

      await base44.asServiceRole.entities.CallLog.update(call_log_id, {
        monday_item_id: String(targetItemId),
        monday_board_id: String(board_id),
        monday_account_slug: accountSlug,
      });

      return Response.json({ ok: true, monday_item_id: String(targetItemId), monday_board_id: String(board_id), monday_account_slug: accountSlug });
    }

    return Response.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});