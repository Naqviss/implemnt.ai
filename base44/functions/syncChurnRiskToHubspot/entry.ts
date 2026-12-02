import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const HUBSPOT_TOKEN = Deno.env.get('HUBSPOT_API_TOKEN');
const CHURNZERO_API_KEY = Deno.env.get('CHURNZERO_API_KEY');
const CHURNZERO_APP_KEY = Deno.env.get('CHURNZERO_APP_KEY');
const SALESFORCE_TOKEN = Deno.env.get('SALESFORCE_ACCESS_TOKEN');
const SALESFORCE_INSTANCE = Deno.env.get('SALESFORCE_INSTANCE_URL');

// ── HubSpot ──────────────────────────────────────────────
async function syncHubspot(contactId, dealId, props) {
  const patch = async (endpoint) => {
    const res = await fetch(`https://api.hubapi.com${endpoint}`, {
      method: 'PATCH',
      headers: { 'Authorization': `Bearer ${HUBSPOT_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ properties: props }),
    });
    if (!res.ok) throw new Error(`HubSpot ${res.status}: ${await res.text()}`);
  };
  if (contactId) await patch(`/crm/v3/objects/contacts/${contactId}`);
  if (dealId) await patch(`/crm/v3/objects/deals/${dealId}`);
}

// ── ChurnZero ────────────────────────────────────────────
async function syncChurnZero(accountId, props) {
  if (!CHURNZERO_APP_KEY || !CHURNZERO_API_KEY) return;
  const attributes = Object.entries(props).map(([name, value]) => ({ name, value }));
  const res = await fetch(`https://${CHURNZERO_APP_KEY}.churnzero.net/i`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appKey: CHURNZERO_API_KEY, action: 'setAttribute', entity: 'account', externalId: accountId, attributes }),
  });
  if (!res.ok) throw new Error(`ChurnZero ${res.status}: ${await res.text()}`);
}

// ── Salesforce ───────────────────────────────────────────
async function syncSalesforce(contactId, props) {
  if (!SALESFORCE_TOKEN || !SALESFORCE_INSTANCE) return;
  const res = await fetch(`${SALESFORCE_INSTANCE}/services/data/v57.0/sobjects/Contact/${contactId}`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${SALESFORCE_TOKEN}`, 'Content-Type': 'application/json' },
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
async function computeChurnRisk(base44, clientId) {
  const [calls, gongCalls, keywords] = await Promise.all([
    base44.asServiceRole.entities.CallLog.filter({ client_id: clientId }),
    base44.asServiceRole.entities.GongCall.filter({ client_id: clientId }),
    base44.asServiceRole.entities.RiskKeyword.filter({ active: true }),
  ]);

  if (!keywords.length) return { score: 0, level: 'low', matched: [] };

  const allText = [
    ...calls.map(c => `${c.notes || ''} ${c.ai_summary || ''}`),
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
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));

    const [clients, webhookIntegrations] = await Promise.all([
      body.client_id
        ? base44.asServiceRole.entities.Client.filter({ id: body.client_id })
        : base44.asServiceRole.entities.Client.list(),
      base44.asServiceRole.entities.CRMIntegration.filter({ enabled: true }),
    ]);

    const results = [];

    for (const client of clients) {
      const { score, level, matched } = await computeChurnRisk(base44, client.id);

      await base44.asServiceRole.entities.Client.update(client.id, {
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
      if (HUBSPOT_TOKEN && (client.hubspot_contact_id || client.hubspot_deal_id)) {
        try { await syncHubspot(client.hubspot_contact_id, client.hubspot_deal_id, crmProps); synced.push('hubspot'); }
        catch (e) { errors.push(`HubSpot: ${e.message}`); }
      }

      // ChurnZero
      if (client.churnzero_account_id) {
        try { await syncChurnZero(client.churnzero_account_id, crmProps); synced.push('churnzero'); }
        catch (e) { errors.push(`ChurnZero: ${e.message}`); }
      }

      // Salesforce
      if (SALESFORCE_TOKEN && client.salesforce_contact_id) {
        try { await syncSalesforce(client.salesforce_contact_id, crmProps); synced.push('salesforce'); }
        catch (e) { errors.push(`Salesforce: ${e.message}`); }
      }

      // Generic webhooks (Totango, Planhat, Vitally, Monday, etc.)
      for (const integration of webhookIntegrations) {
        try {
          await syncWebhook(integration, webhookPayload);
          await base44.asServiceRole.entities.CRMIntegration.update(integration.id, { last_sync: new Date().toISOString() });
          synced.push(integration.name);
        } catch (e) {
          errors.push(`${integration.name}: ${e.message}`);
        }
      }

      results.push({ client_id: client.id, company: client.company_name, churn_risk_score: score, churn_risk_level: level, matched_keywords: matched, synced_to: synced, errors });
    }

    return Response.json({ success: true, results });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});