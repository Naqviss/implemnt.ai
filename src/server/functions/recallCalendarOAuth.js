const RECALL_BASE = `https://${process.env.RECALL_REGION || 'us-west-2'}.recall.ai/api/v2`;
const RECALL_API_KEY = process.env.RECALL_API_KEY;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_OAUTH_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_OAUTH_CLIENT_SECRET;

export default async function handler(req, app) {
  try {
    const user = await app.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();

    // ── Get Google OAuth URL ─────────────────────────────────────────────────
    if (body.action === 'get_auth_url') {
      const scope = [
        'https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
      ].join(' ');

      const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        redirect_uri: body.redirect_uri,
        response_type: 'code',
        scope,
        access_type: 'offline',
        prompt: 'consent',
      });

      return Response.json({ auth_url: authUrl });
    }

    // ── Exchange authorization code for tokens ────────────────────────────────
    if (body.action === 'exchange_code') {
      const { code, redirect_uri } = body;

      // Exchange code for tokens
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri,
          grant_type: 'authorization_code',
        }),
      });
      const tokens = await tokenRes.json();

      if (!tokens.refresh_token) {
        return Response.json({ error: 'No refresh token received. Please re-authorize.' }, { status: 400 });
      }

      // Get user email
      const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const profile = await profileRes.json();

      // Create calendar in Recall
      const calRes = await fetch(`${RECALL_BASE}/calendars/`, {
        method: 'POST',
        headers: {
          Authorization: `Token ${RECALL_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          oauth_client_id: GOOGLE_CLIENT_ID,
          oauth_client_secret: GOOGLE_CLIENT_SECRET,
          oauth_refresh_token: tokens.refresh_token,
          platform: 'google_calendar',
        }),
      });
      const calendar = await calRes.json();

      if (!calRes.ok) {
        return Response.json({ error: JSON.stringify(calendar) }, { status: 400 });
      }

      // Store in entity
      await app.asServiceRole.entities.RecallCalendar.create({
        recall_calendar_id: calendar.id,
        user_email: user.email,
        calendar_email: profile.email,
        platform: 'google_calendar',
        status: 'connected',
        auto_record: true,
        bot_name: 'Notetaker',
        last_synced: new Date().toISOString(),
      });

      return Response.json({ success: true });
    }

    // ── Disconnect ───────────────────────────────────────────────────────────
    if (body.action === 'disconnect') {
      const { calendar_entity_id } = body;
      const calendar = await app.entities.RecallCalendar.get(calendar_entity_id);
      if (!calendar) return Response.json({ error: 'Calendar not found' }, { status: 404 });
      const recall_calendar_id = encodeURIComponent(calendar.recall_calendar_id);
      const result = await fetch(`${RECALL_BASE}/calendars/${recall_calendar_id}/`, {
        method: 'DELETE',
        headers: { Authorization: `Token ${RECALL_API_KEY}` },
      });
      if (!result.ok && result.status !== 404) return Response.json({ error: "Could not disconnect the Recall calendar" }, { status: 502 });
      await app.asServiceRole.entities.RecallCalendar.delete(calendar_entity_id);
      return Response.json({ success: true });
    }

    // ── Update settings ──────────────────────────────────────────────────────
    if (body.action === 'update_settings') {
      const { calendar_entity_id, bot_name, auto_record } = body;
      await app.entities.RecallCalendar.update(calendar_entity_id, { bot_name, auto_record });
      return Response.json({ success: true });
    }

    return Response.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}