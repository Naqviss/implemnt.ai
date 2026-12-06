import { createHmac } from 'node:crypto';
import { ApiError, entitiesFor, record, rows } from './database.js';
import { afterRecordChange, secretsMatch, workflowsFor } from './workflows.js';

const origin = () => `https://${process.env.RECALL_REGION || 'us-west-2'}.recall.ai`;

export function verifyRecall(headers, body) {
  const secret = process.env.RECALL_WEBHOOK_SECRET;
  if (!secret?.startsWith('whsec_')) throw new ApiError(503, 'Recall webhooks are not configured.');
  const id = headers['webhook-id'] || headers['svix-id'];
  const timestamp = headers['webhook-timestamp'] || headers['svix-timestamp'];
  const signature = headers['webhook-signature'] || headers['svix-signature'];
  if (!id || !/^\d+$/.test(timestamp || '') || typeof signature !== 'string'
    || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
    throw new ApiError(401, 'Invalid webhook signature.');
  }
  const expected = createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
    .update(`${id}.${timestamp}.`).update(body).digest('base64');
  if (!signature.split(' ').some(value => secretsMatch(value, `v1,${expected}`))) {
    throw new ApiError(401, 'Invalid webhook signature.');
  }
}

async function recall(path, options = {}) {
  if (!process.env.RECALL_API_KEY) throw new ApiError(503, 'Recall is not configured.');
  const url = new URL(path, origin());
  if (url.origin !== origin()) throw new ApiError(502, 'Invalid Recall response URL.');
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Token ${process.env.RECALL_API_KEY}`, 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new ApiError(502, `Recall request failed (${response.status}).`);
  return response.json();
}

async function scheduleBots(db, calendar, updatedSince) {
  const ownerId = calendar.owner_id;
  const params = new URLSearchParams({ calendar_id: calendar.payload.recall_calendar_id });
  if (updatedSince) params.set('updated_at__gte', updatedSince);
  let path = `/api/v2/calendar-events/?${params}`;
  let scheduled = 0;
  while (path) {
    const page = await recall(path);
    for (const event of page.results || []) {
      if (Date.parse(event.start_time) <= Date.now()) continue;
      const eventPath = `/api/v2/calendar-events/${encodeURIComponent(event.id)}/bot/`;
      if (event.is_deleted) {
        if (event.bots?.length) await recall(eventPath, { method: 'DELETE' });
        continue;
      }
      if (!event.meeting_url) {
        if (event.bots?.length) await recall(eventPath, { method: 'DELETE' });
        continue;
      }
      const key = `${ownerId}:${event.start_time}:${event.meeting_url}`;
      const result = await recall(eventPath, {
        method: 'POST',
        body: JSON.stringify({
          deduplication_key: key,
          bot_config: {
            bot_name: calendar.payload.bot_name || 'Notetaker',
            recording_config: { transcript: { provider: { meeting_captions: {} } } },
          },
        }),
      });

      const bot = result.bots?.find(item => item.deduplication_key === key);
      if (!bot?.bot_id) throw new ApiError(502, 'Recall did not return the scheduled bot.');
      await rows(db.from('app_records').upsert({
        owner_id: ownerId, kind: 'RecallBot', id: bot.bot_id,
        payload: { calendar_id: calendar.id, event_id: event.id, call_date: event.start_time },
      }, { onConflict: 'owner_id,kind,id', ignoreDuplicates: true }));
      scheduled++;
    }
    path = page.next;
  }
  await entitiesFor(db, ownerId).RecallCalendar.update(calendar.id, { last_synced: new Date().toISOString() });
  return { scheduled };
}

async function transcriptFor(bot) {
  const shortcut = bot.recordings?.find(item => item.media_shortcuts?.transcript?.data?.download_url)
    ?.media_shortcuts.transcript.data;
  if (!shortcut) return '';
  const url = new URL(shortcut.download_url);
  // Media URLs come from Recall's authenticated API. Reject redirects and non-HTTPS links.
  if (url.protocol !== 'https:') throw new ApiError(502, 'Invalid transcript URL.');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new ApiError(502, 'Could not download the Recall transcript.');
  const data = await response.json();
  if (typeof data === 'string') return data;
  if (!Array.isArray(data)) return '';
  return data.map(segment => {
    const who = segment.participant?.name || segment.speaker || 'Speaker';
    const words = segment.words?.map(word => word.text).join(' ') || segment.text || '';
    return `${who}: ${words}`;
  }).join('\n');
}

async function importBot(db, mapping, transcriptRequired = false, readyOnly = false) {
  const bot = await recall(`/api/v1/bot/${encodeURIComponent(mapping.id)}/`);
  if (readyOnly && bot.status_changes?.at(-1)?.code !== 'done') return false;
  const transcript = await transcriptFor(bot);
  if (transcriptRequired && !transcript) throw new ApiError(502, 'Recall transcript is not ready.');
  const owner = { id: mapping.owner_id };
  const workflows = workflowsFor(db, owner);
  const title = bot.meeting_metadata?.title || 'Meeting';
  const emails = new Set((bot.meeting_participants || []).map(person => person.email?.toLowerCase()).filter(Boolean));
  const clients = await workflows.entities.Client.list();
  let matches = clients.filter(client => [client.contact_email, client.monday_contact_email]
    .some(email => email && emails.has(email.toLowerCase())));
  if (!matches.length) matches = clients.filter(client => client.company_name && title.toLowerCase().includes(client.company_name.toLowerCase()));
  const started = Date.parse(bot.real_time_media?.start_time);
  const ended = Date.parse(bot.real_time_media?.end_time);
  const payload = {
    source: 'recall', duration_minutes: ended >= started ? Math.round((ended - started) / 60000) : null,
    title, call_date: mapping.payload.call_date, client_id: matches.length === 1 ? matches[0].id : '',
    attendees: (bot.meeting_participants || []).map(person => person.name).filter(Boolean).join(', '),
    notes: transcript.slice(0, 5000), transcript_text: transcript,
  };
  const [row] = await rows(db.rpc('save_recall_call', {
    record_owner: owner.id, record_id: `recall-${mapping.id}`, call_payload: payload,
  }));
  if (row && transcript) {
    await afterRecordChange(workflows, 'CallLog', 'create', record(row));
  }
  return Boolean(row);
}

export async function recallEvent(db, { event, data }) {
  if (event === 'calendar.sync_events' || event === 'calendar.updated') {
    const id = data?.calendar_id || data?.calendar?.id || data?.id;
    if (!id) return { ignored: true };
    const calendar = await rows(db.from('app_records').select().eq('kind', 'RecallCalendar')
      .contains('payload', { recall_calendar_id: id }).maybeSingle());
    if (!calendar) return { ignored: true };
    if (event === 'calendar.updated') {
      const current = data?.status_changes?.at(-1)?.status;
      if (current) {
        await entitiesFor(db, calendar.owner_id).RecallCalendar.update(calendar.id, {
          status: ['connected', 'disconnected'].includes(current) ? current : 'error',
        });
      }
      return { ok: true };
    }
    if (!calendar.payload.auto_record) return { ignored: true };
    return scheduleBots(db, calendar, data?.last_updated_ts);
  }

  if (event === 'bot.done' || event === 'transcript.done') {
    const id = data?.bot?.id;
    if (!id) return { ignored: true };
    const mappings = await rows(db.from('app_records').select().eq('kind', 'RecallBot').eq('id', id));
    for (const mapping of mappings) await importBot(db, mapping, event === 'transcript.done');
    return { ok: true };
  }
  return { ignored: true };
}

export async function syncRecallCalls(db, ownerId) {
  const bots = await rows(db.from('app_records').select().eq('owner_id', ownerId).eq('kind', 'RecallBot')
    .order('created_at', { ascending: false }).limit(50));
  let updated = 0;
  for (const mapping of bots) if (await importBot(db, mapping, false, true)) updated++;
  return { ok: true, updated, created: 0, skipped: bots.length - updated };
}
