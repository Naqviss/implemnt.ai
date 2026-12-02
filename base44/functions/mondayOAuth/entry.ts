import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const CLIENT_ID = Deno.env.get('MONDAY_CLIENT_ID');
const CLIENT_SECRET = Deno.env.get('MONDAY_CLIENT_SECRET');

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();

    // ── Get Monday OAuth URL ─────────────────────────────────────────────────
    if (body.action === 'get_auth_url') {
      const authUrl = 'https://auth.monday.com/oauth2/authorize?' + new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: body.redirect_uri,
        scope: 'boards:read',
      });
      return Response.json({ auth_url: authUrl });
    }

    // ── Exchange code for token ──────────────────────────────────────────────
    if (body.action === 'exchange_code') {
      const tokenRes = await fetch('https://auth.monday.com/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: body.code,
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          redirect_uri: body.redirect_uri,
        }),
      });
      const tokens = await tokenRes.json();

      if (!tokens.access_token) {
        return Response.json({ error: tokens.error_description || 'Token exchange failed' }, { status: 400 });
      }

      // Fetch Monday user info
      const meRes = await fetch('https://api.monday.com/v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: tokens.access_token },
        body: JSON.stringify({ query: '{ me { id name account { name } } }' }),
      });
      const meData = await meRes.json();
      const me = meData.data?.me;

      // Upsert connection (one per user)
      const existing = await base44.asServiceRole.entities.MondayConnection.filter({ user_email: user.email });
      const payload = {
        user_email: user.email,
        access_token: tokens.access_token,
        account_name: me?.account?.name || '',
        monday_user_id: String(me?.id || ''),
        monday_user_name: me?.name || '',
      };

      if (existing.length > 0) {
        await base44.asServiceRole.entities.MondayConnection.update(existing[0].id, payload);
      } else {
        await base44.asServiceRole.entities.MondayConnection.create(payload);
      }

      return Response.json({ success: true, account_name: payload.account_name, user_name: payload.monday_user_name });
    }

    // ── Disconnect ───────────────────────────────────────────────────────────
    if (body.action === 'disconnect') {
      const existing = await base44.asServiceRole.entities.MondayConnection.filter({ user_email: user.email });
      if (existing.length > 0) {
        await base44.asServiceRole.entities.MondayConnection.delete(existing[0].id);
      }
      return Response.json({ success: true });
    }

    // ── Get connection status ────────────────────────────────────────────────
    if (body.action === 'get_status') {
      const existing = await base44.asServiceRole.entities.MondayConnection.filter({ user_email: user.email });
      if (existing.length > 0) {
        const c = existing[0];
        return Response.json({ connected: true, account_name: c.account_name, user_name: c.monday_user_name });
      }
      return Response.json({ connected: false });
    }

    return Response.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});