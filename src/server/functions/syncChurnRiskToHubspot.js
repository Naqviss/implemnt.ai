// ── HubSpot ──────────────────────────────────────────────
async function syncHubspot(token, contactId, dealId, props) {
  const patch = async (endpoint) => {
    const res = await fetch(`https://api.hubapi.com${endpoint}`, {
      method: 'PATCH',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ properties: props }),
    });
    if (!res.ok) throw new Error(`HubSpot ${res.status}: ${await res.text()}`);
  };
  if (contactId) await patch(`/crm/v3/objects/contacts/${encodeURIComponent(contactId)}`);
  if (dealId) await patch(`/crm/v3/objects/deals/${encodeURIComponent(dealId)}`);
}

// ── ChurnZero ────────────────────────────────────────────
async function syncChurnZero(appKey, apiKey, accountId, props) {
  const attributes = Object.entries(props).map(([name, value]) => ({ name, value }));
  const res = await fetch(`https://${appKey}.churnzero.net/i`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appKey: apiKey, action: 'setAttribute', entity: 'account', externalId: accountId, attributes }),
  });
  if (!res.ok) throw new Error(`ChurnZero ${res.status}: ${await res.text()}`);
}

// ── Salesforce ───────────────────────────────────────────
async function syncSalesforce(token, instance, contactId, props) {
  const res = await fetch(`${instance}/services/data/v57.0/sobjects/Contact/${encodeURIComponent(contactId)}`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ Churn_Risk_Score__c: props.churn_risk_score, Churn_Risk_Level__c: props.churn_risk_level, Churn_Risk_Keywords__c: props.churn_risk_keywords }),
  });
  if (!res.ok) throw new Error(`Salesforce ${res.status}: ${await res.text()}`);
}

// ── Generic Webhook (Totango, Planhat, Vitally, Monday, etc.) ─
async function syncWebhook(integration, payload) {
  const headers = { 'Content-Type': 'application/json' };
  if (integration.auth_header_name && integration.auth_header_value) {
    headers[integration.auth_header_name] = integration.auth_header_value;
  }
  const res = await fetch(integration.webhook_url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`${integration.name} ${res.status}: ${await res.text()}`);
}

// ── Risk computation ─────────────────────────────────────
async function computeChurnRisk(app, clientId) {
  const [calls, gongCalls, keywords] = await Promise.all([
    app.asServiceRole.entities.CallLog.filter({ client_id: clientId }),
    app.asServiceRole.entities.GongCall.filter({ client_id: clientId }),
    app.asServiceRole.entities.RiskKeyword.filter({ active: true }),
  ]);

  if (!keywords.length) return { score: 0, level: 'low', matched: [] };

  const allText = [
    ...calls.map(c => `${c.transcript_text || c.notes || ''} ${c.ai_summary || ''}`),
    ...gongCalls.map(c => `${c.transcript || ''} ${c.ai_summary || ''}`),
  ].join(' ').toLowerCase();

  let totalScore = 0;
  const matched = [];
  for (const kw of keywords) {
    if (allText.includes(kw.keyword.toLowerCase())) {
      totalScore += kw.severity === 'high' ? 30 : kw.severity === 'medium' ? 15 : 5;
      matched.push({ keyword: kw.keyword, severity: kw.severity, category: kw.category });
    }
  }

  const score = Math.min(100, totalScore);
  const level = score >= 75 ? 'critical' : score >= 50 ? 'high' : score >= 25 ? 'medium' : 'low';
  return { score, level, matched };
}

// ── Handler ──────────────────────────────────────────────
export default async function handler(req, app) {
  try {
    const body = await req.json().catch(() => ({}));

    const [clients, webhookIntegrations] = await Promise.all([
      body.client_id
        ? app.asServiceRole.entities.Client.filter({ id: body.client_id })
        : app.asServiceRole.entities.Client.list(),
      app.asServiceRole.entities.CRMIntegration.filter({ enabled: true }),
    ]);

    const hubspot = webhookIntegrations.find(i => i.platform === 'hubspot' && i.access_token);
    const churnZero = webhookIntegrations.find(i => i.platform === 'churnzero'
      && /^[a-z0-9-]+$/i.test(i.app_key || '') && i.api_key);
    const salesforce = webhookIntegrations.find(i => i.platform === 'salesforce' && i.access_token
      && /^https:\/\/[a-z0-9.-]+\.salesforce\.com$/i.test(i.instance_url || ''));
    const results = [];

    for (const client of clients) {
      const { score, level, matched } = await computeChurnRisk(app, client.id);

      await app.asServiceRole.entities.Client.update(client.id, {
        churn_risk_score: score,
        churn_risk_level: level,
        last_hubspot_sync: new Date().toISOString(),
      });

      const crmProps = {
        churn_risk_score: String(score),
        churn_risk_level: level,
        churn_risk_keywords: matched.map(m => m.keyword).join(', '),
      };

      const webhookPayload = {
        client_id: client.id,
        company_name: client.company_name,
        contact_email: client.contact_email,
        churn_risk_score: score,
        churn_risk_level: level,
        matched_keywords: matched,
        synced_at: new Date().toISOString(),
      };

      const synced = [];
      const errors = [];

      // HubSpot
      if (hubspot && (client.hubspot_contact_id || client.hubspot_deal_id)) {
        try { await syncHubspot(hubspot.access_token, client.hubspot_contact_id, client.hubspot_deal_id, crmProps); synced.push('hubspot'); }
        catch (e) { errors.push('HubSpot sync failed'); }
      }

      // ChurnZero
      if (churnZero && client.churnzero_account_id) {
        try { await syncChurnZero(churnZero.app_key, churnZero.api_key, client.churnzero_account_id, crmProps); synced.push('churnzero'); }
        catch (e) { errors.push('ChurnZero sync failed'); }
      }

      // Salesforce
      if (salesforce && client.salesforce_contact_id) {
        try { await syncSalesforce(salesforce.access_token, salesforce.instance_url, client.salesforce_contact_id, crmProps); synced.push('salesforce'); }
        catch (e) { errors.push('Salesforce sync failed'); }
      }

      // Generic webhooks (Totango, Planhat, Vitally, Monday, etc.)
      for (const integration of webhookIntegrations.filter(i => i.webhook_url)) {
        try {
          await syncWebhook(integration, webhookPayload);
          await app.asServiceRole.entities.CRMIntegration.update(integration.id, { last_sync: new Date().toISOString() });
          synced.push(integration.name);
        } catch (e) {
          errors.push(`${integration.name} sync failed`);
        }
      }

      results.push({ client_id: client.id, company: client.company_name, churn_risk_score: score, churn_risk_level: level, matched_keywords: matched, synced_to: synced, errors });
    }

    return Response.json({ success: true, results });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}