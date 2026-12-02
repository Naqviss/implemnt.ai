/**
 * CSM Workflow: After a call ends and a CallLog is created,
 * this function:
 * 1. Analyzes the transcript for risk signals using stored RiskKeywords + AI
 * 2. If risks found, finds the client's Monday.com item by company name
 * 3. Updates Monday: changes Onboarding Status to "At Risk", adds a detailed update
 * 4. Saves sentiment + summary + risk flags back to the CallLog
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const RISK_WORDS = ['delay', 'delayed', 'postpone', 'risk', 'at risk', 'concern', 'issue', 'problem',
  'blocker', 'blocked', 'escalate', 'unhappy', 'frustrated', 'cancel', 'behind schedule',
  'not working', 'disappointed', 'confusion', 'unclear', 'missing'];

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { call_log_id } = await req.json();
    if (!call_log_id) return Response.json({ error: 'call_log_id required' }, { status: 400 });

    // --- 1. Load CallLog ---
    const callLog = await base44.asServiceRole.entities.CallLog.get(call_log_id);
    if (!callLog) return Response.json({ error: 'CallLog not found' }, { status: 404 });

    // Fetch full transcript: prefer transcript_url (has full transcript), fall back to notes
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
    if (!transcript.trim()) {
      transcript = callLog.notes || '';
    }
    if (!transcript.trim()) {
      return Response.json({ ok: true, skipped: 'no transcript' });
    }

    // --- 2. Load RiskKeywords from DB ---
    const dbKeywords = await base44.asServiceRole.entities.RiskKeyword.filter({ active: true });
    const keywordList = dbKeywords.map(k => k.keyword);
    const allKeywords = [...new Set([...RISK_WORDS, ...keywordList])];
    // Build a lookup: lowercase keyword → { category, monday_status_value }
    const keywordMeta = {};
    for (const k of dbKeywords) {
      keywordMeta[k.keyword.toLowerCase()] = { category: k.category, monday_status_value: k.monday_status_value };
    }

    // --- 3. AI Analysis ---
    const analysis = await base44.asServiceRole.integrations.Core.InvokeLLM({
      prompt: `You are a Customer Success analyst. Analyze this call transcript and return a JSON object.

Transcript:
${transcript}

Risk keywords to watch for: ${allKeywords.join(', ')}

Return JSON with:
- sentiment: "positive" | "neutral" | "concerned" | "negative"
- sentiment_score: number -1.0 to 1.0
- ai_summary: 2-3 sentence executive summary
- pain_points: array of specific pain points found
- positive_signals: array of positive signals
- triggered_keywords: array of risk keywords actually found in the transcript
- risk_detected: boolean — true if any risk keywords found or sentiment is concerned/negative
- risk_summary: one paragraph suitable for posting to Monday.com explaining why this call is at risk`,
      response_json_schema: {
        type: 'object',
        properties: {
          sentiment: { type: 'string' },
          sentiment_score: { type: 'number' },
          ai_summary: { type: 'string' },
          pain_points: { type: 'array', items: { type: 'string' } },
          positive_signals: { type: 'array', items: { type: 'string' } },
          triggered_keywords: { type: 'array', items: { type: 'string' } },
          risk_detected: { type: 'boolean' },
          risk_summary: { type: 'string' },
        },
      },
    });

    // --- 4. Save analysis to CallLog ---
    const riskFlags = (analysis.pain_points || []).map(pp => ({
      keyword: pp.split(' ').slice(0, 4).join(' '),
      context: pp,
      severity: analysis.sentiment === 'negative' ? 'high' : analysis.sentiment === 'concerned' ? 'medium' : 'low',
    }));

    await base44.asServiceRole.entities.CallLog.update(call_log_id, {
      sentiment: analysis.sentiment,
      ai_summary: analysis.ai_summary,
      risk_flags: riskFlags,
    });

    // --- 5. If no risk detected, we're done ---
    if (!analysis.risk_detected) {
      return Response.json({ ok: true, risk_detected: false, sentiment: analysis.sentiment });
    }

    // --- 6. Find client ---
    if (!callLog.client_id) {
      return Response.json({ ok: true, risk_detected: true, skipped: 'no client_id on call log' });
    }
    const client = await base44.asServiceRole.entities.Client.get(callLog.client_id);
    if (!client) {
      return Response.json({ ok: true, risk_detected: true, skipped: 'client not found' });
    }

    // Update client churn risk level
    await base44.asServiceRole.entities.Client.update(client.id, {
      churn_risk_level: analysis.sentiment === 'negative' ? 'high' : 'medium',
    });

    // --- 7. Find Monday.com connection scoped to the client's owner ---
    const ownerEmail = client.project_owner || client.created_by;
    const connections = ownerEmail
      ? await base44.asServiceRole.entities.MondayConnection.filter({ user_email: ownerEmail })
      : [];
    if (!connections.length) {
      return Response.json({ ok: true, risk_detected: true, monday_updated: false, reason: 'no Monday connection for client owner' });
    }
    const { access_token } = connections[0];

    // --- 8. Search Monday boards for item matching this client ---
    const boardsRes = await fetch('https://api.monday.com/v2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: access_token },
      body: JSON.stringify({ query: '{ boards(limit: 20) { id name items_page(limit: 100) { items { id name column_values { id text value } } } } }' }),
    });
    const boardsData = await boardsRes.json();
    const boards = boardsData.data?.boards || [];

    let targetItemId = null;
    let targetBoardId = null;
    const clientNameLower = client.company_name.toLowerCase();

    for (const board of boards) {
      const items = board.items_page?.items || [];
      const match = items.find(item => item.name.toLowerCase().includes(clientNameLower) || clientNameLower.includes(item.name.toLowerCase()));
      if (match) {
        targetItemId = match.id;
        targetBoardId = board.id;
        break;
      }
    }

    // If no existing item found, create one on the first board
    if (!targetItemId && boards.length > 0) {
      targetBoardId = boards[0].id;
      const createRes = await fetch('https://api.monday.com/v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: access_token },
        body: JSON.stringify({
          query: `mutation { create_item(board_id: ${targetBoardId}, item_name: ${JSON.stringify(client.company_name + ' - Onboarding')}, create_labels_if_missing: true) { id } }`,
        }),
      });
      const createData = await createRes.json();
      targetItemId = createData.data?.create_item?.id;
    }

    if (!targetItemId) {
      return Response.json({ ok: true, risk_detected: true, monday_updated: false, reason: 'could not find or create Monday item' });
    }

    // --- 9. Post risk update to Monday item ---
    const callTitle = callLog.title || 'Meeting';
    const callDate = callLog.call_date ? new Date(callLog.call_date).toLocaleDateString() : 'Unknown date';
    const keywords = (analysis.triggered_keywords || []).join(', ') || 'none';
    const painPoints = (analysis.pain_points || []).map(p => `• ${p}`).join('\n') || 'None identified';

    // Determine Monday status value: check if any triggered keyword has category "status"
    const triggered = (analysis.triggered_keywords || []).map(k => k.toLowerCase());
    let statusValue = 'At Risk'; // default for general risk
    for (const tk of triggered) {
      const meta = keywordMeta[tk];
      if (meta && meta.category === 'status' && meta.monday_status_value) {
        statusValue = meta.monday_status_value;
        break;
      }
    }

    const updateBody = `🚨 **Call Risk Flag** — ${callTitle} (${callDate})\n\n**Status: ${statusValue}**\n\n**AI Summary:**\n${analysis.ai_summary}\n\n**Risk Keywords Detected:** ${keywords}\n\n**Pain Points:**\n${painPoints}\n\n**Full Risk Assessment:**\n${analysis.risk_summary}`;

    await fetch('https://api.monday.com/v2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: access_token },
      body: JSON.stringify({
        query: `mutation { create_update(item_id: ${targetItemId}, body: ${JSON.stringify(updateBody)}) { id } }`,
      }),
    });

    // Try to update status column (will silently fail if column doesn't exist)
    await fetch('https://api.monday.com/v2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: access_token },
      body: JSON.stringify({
        query: `mutation { change_simple_column_value(item_id: ${targetItemId}, board_id: ${targetBoardId}, column_id: "status", value: ${JSON.stringify(statusValue)}, create_labels_if_missing: true) { id } }`,
      }),
    }).catch(() => {}); // silently ignore if column doesn't exist

    // Save Monday IDs back to CallLog so UI can show the link
    await base44.asServiceRole.entities.CallLog.update(call_log_id, {
      monday_item_id: String(targetItemId),
      monday_board_id: String(targetBoardId),
    });

    return Response.json({
      ok: true,
      risk_detected: true,
      sentiment: analysis.sentiment,
      triggered_keywords: analysis.triggered_keywords,
      monday_updated: true,
      monday_item_id: targetItemId,
      monday_board_id: targetBoardId,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});