export default async function handler(req, app) {
  try {
    const user = await app.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { call_log_id } = await req.json();
    if (!call_log_id) return Response.json({ error: 'call_log_id required' }, { status: 400 });

    const callLog = await app.entities.CallLog.get(call_log_id);
    if (!callLog) return Response.json({ error: 'CallLog not found' }, { status: 404 });

    const transcript = callLog.transcript_text || callLog.notes || '';
    if (!transcript.trim()) {
      return Response.json({ error: 'No transcript available to analyze' }, { status: 400 });
    }

    const analysis = await app.integrations.Core.InvokeLLM({
      prompt: `You are a Customer Success analyst. Analyze the following call transcript and return a structured JSON analysis.

Transcript:
${transcript}

Return a JSON object with:
- sentiment: one of "positive", "neutral", "concerned", "negative"
- sentiment_score: number from -1.0 (very negative) to 1.0 (very positive)
- ai_summary: 2-3 sentence executive summary of the call
- pain_points: array of strings, each describing a specific pain point or concern raised
- positive_signals: array of strings, each describing a positive signal or win mentioned
- action_items_suggested: array of strings with recommended follow-up actions
- priority_level: one of "low", "medium", "high" — how urgently this client needs follow-up
- priority_reason: one sentence explaining why this priority level was assigned`,
      response_json_schema: {
        type: 'object',
        properties: {
          sentiment: { type: 'string' },
          sentiment_score: { type: 'number' },
          ai_summary: { type: 'string' },
          pain_points: { type: 'array', items: { type: 'string' } },
          positive_signals: { type: 'array', items: { type: 'string' } },
          action_items_suggested: { type: 'array', items: { type: 'string' } },
          priority_level: { type: 'string' },
          priority_reason: { type: 'string' },
        },
      },
    });

    // Map risk_flags from pain points
    const riskFlags = (analysis.pain_points || []).map(pp => ({
      keyword: pp.split(' ').slice(0, 4).join(' '),
      context: pp,
      severity: analysis.priority_level === 'high' ? 'high' : analysis.priority_level === 'medium' ? 'medium' : 'low',
    }));

    // Save back to CallLog
    await app.entities.CallLog.update(call_log_id, {
      sentiment: analysis.sentiment,
      ai_summary: analysis.ai_summary,
      risk_flags: riskFlags,
    });

    return Response.json({ ok: true, analysis });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}