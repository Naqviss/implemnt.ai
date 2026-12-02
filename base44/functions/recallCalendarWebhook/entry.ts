import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const RECALL_BASE_V2 = 'https://us-west-2.recall.ai/api/v2';
const RECALL_BASE_V1 = 'https://us-west-2.recall.ai/api/v1';
const RECALL_API_KEY = Deno.env.get('RECALL_API_KEY');
const MAX_NOTES_CHARS = 5000;

// Fetch bot details from Recall API
async function fetchBot(botId) {
  const botRes = await fetch(`${RECALL_BASE_V1}/bot/${botId}/`, {
    headers: { Authorization: `Token ${RECALL_API_KEY}` },
  });
  const bot = await botRes.json();
  return bot.id ? bot : null;
}

// Get the transcript download URL from bot recordings
function getTranscriptUrl(bot) {
  const recordings = bot.recordings || [];
  for (const rec of recordings) {
    const downloadUrl = rec.media_shortcuts?.transcript?.data?.download_url;
    if (downloadUrl) return downloadUrl;
  }
  return '';
}

// Extract transcript text from bot recordings
async function extractTranscript(bot) {
  let transcriptText = '';
  const recordings = bot.recordings || [];
  for (const rec of recordings) {
    const downloadUrl = rec.media_shortcuts?.transcript?.data?.download_url;
    if (downloadUrl) {
      const txRes = await fetch(downloadUrl);
      const txData = await txRes.json();
      if (Array.isArray(txData)) {
        transcriptText = txData.map(seg => {
          const text = seg.words ? seg.words.map(w => w.text).join(' ') : (seg.text || '');
          return `${seg.speaker || 'Speaker'}: ${text}`;
        }).join('\n');
      } else if (typeof txData === 'string') {
        transcriptText = txData;
      }
      break;
    }
  }
  return transcriptText;
}

// Truncate transcript for storage in notes field (full version at transcript_url)
function truncateForNotes(text) {
  if (text.length <= MAX_NOTES_CHARS) return text;
  return text.slice(0, MAX_NOTES_CHARS) + '\n... [transcript truncated — full version available via transcript_url]';
}

// Match a bot to a client using participants or meeting title
async function matchClient(base44, bot, meetingTitle) {
  const clients = await base44.asServiceRole.entities.Client.list();
  let clientId = '';

  const participantEmails = (bot.meeting_participants || [])
    .map(p => (p.email || '').toLowerCase())
    .filter(Boolean);
  if (participantEmails.length) {
    const matched = clients.find(c =>
      (c.contact_email && participantEmails.includes(c.contact_email.toLowerCase())) ||
      (c.monday_contact_email && participantEmails.includes(c.monday_contact_email.toLowerCase()))
    );
    if (matched) clientId = matched.id;
  }

  if (!clientId && meetingTitle) {
    const titleLower = meetingTitle.toLowerCase();
    const matched = clients.find(c =>
      c.company_name && titleLower.includes(c.company_name.toLowerCase())
    );
    if (matched) clientId = matched.id;
  }

  if (!clientId) {
    const participantNames = (bot.meeting_participants || [])
      .map(p => (p.name || '').toLowerCase())
      .filter(Boolean);
    if (participantNames.length) {
      const matched = clients.find(c =>
        c.contact_name && participantNames.some(n => n.includes(c.contact_name.toLowerCase()) || c.contact_name.toLowerCase().includes(n))
      );
      if (matched) clientId = matched.id;
    }
  }

  return clientId;
}

// Compute duration in minutes from bot
function computeDuration(bot) {
  const durationMs = bot.real_time_media?.end_time && bot.real_time_media?.start_time
    ? new Date(bot.real_time_media.end_time) - new Date(bot.real_time_media.start_time)
    : 0;
  return Math.round(durationMs / 60000) || null;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const payload = await req.json();

    const event = payload.event;
    const data = payload.data;

    // ── calendar.sync_events: fetch updated events and schedule bots ──────────
    if (event === 'calendar.sync_events') {
      const { calendar_id, last_updated_ts } = data;

      const calendars = await base44.asServiceRole.entities.RecallCalendar.filter({
        recall_calendar_id: calendar_id,
      });

      if (!calendars.length) {
        return Response.json({ ok: true, skipped: 'no matching calendar entity' });
      }

      const calEntity = calendars[0];

      if (!calEntity.auto_record) {
        return Response.json({ ok: true, skipped: 'auto_record disabled' });
      }

      const eventsRes = await fetch(
        `${RECALL_BASE_V2}/calendar-events/?calendar_id=${calendar_id}&updated_at__gte=${encodeURIComponent(last_updated_ts)}`,
        { headers: { Authorization: `Token ${RECALL_API_KEY}` } }
      );
      const eventsData = await eventsRes.json();
      const events = eventsData.results || [];

      const now = new Date();
      const botName = calEntity.bot_name || 'Notetaker';
      const scheduled = [];
      const skipped = [];

      for (const evt of events) {
        if (!evt.meeting_url) {
          skipped.push({ id: evt.id, reason: 'no meeting_url' });
          continue;
        }

        const startTime = new Date(evt.start_time);
        if (startTime <= now) {
          skipped.push({ id: evt.id, reason: 'event in the past' });
          continue;
        }

        const deduplicationKey = `${evt.start_time}-${evt.meeting_url}`;

        const botRes = await fetch(`${RECALL_BASE_V2}/calendar-events/${evt.id}/bot`, {
          method: 'POST',
          headers: {
            Authorization: `Token ${RECALL_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            deduplication_key: deduplicationKey,
            bot_config: {
              bot_name: botName,
              recording_config: {
                transcript: {
                  provider: {
                    meeting_captions: {}
                  }
                }
              }
            },
          }),
        });

        const botData = await botRes.json();
        if (botRes.ok) {
          scheduled.push({ event_id: evt.id, bot_id: botData.id });
        } else {
          skipped.push({ id: evt.id, reason: JSON.stringify(botData) });
        }
      }

      await base44.asServiceRole.entities.RecallCalendar.update(calEntity.id, {
        last_synced: new Date().toISOString(),
      });

      return Response.json({ ok: true, scheduled, skipped });
    }

    // ── calendar.updated: sync status changes ────────────────────────────────
    if (event === 'calendar.updated') {
      const { id: recall_calendar_id, status_changes } = data;
      const calendars = await base44.asServiceRole.entities.RecallCalendar.filter({
        recall_calendar_id,
      });
      if (calendars.length && status_changes?.length) {
        const lastStatus = status_changes[status_changes.length - 1];
        const statusMap = { connected: 'connected', disconnected: 'disconnected' };
        const newStatus = statusMap[lastStatus.status] || 'error';
        await base44.asServiceRole.entities.RecallCalendar.update(calendars[0].id, {
          status: newStatus,
        });
      }
      return Response.json({ ok: true });
    }

    // ── bot.done: create CallLog (transcript may not be ready yet) ──────────
    if (event === 'bot.done') {
      const botId = data?.bot?.id;
      if (!botId) return Response.json({ ok: true, skipped: 'no bot id' });

      const bot = await fetchBot(botId);
      if (!bot) return Response.json({ ok: true, skipped: 'bot not found' });

      const meetingTitle = bot.meeting_metadata?.title || bot.meeting_url || 'Meeting';
      const startTime = bot.join_at || bot.created_at || new Date().toISOString();
      const transcriptText = await extractTranscript(bot);
      const transcriptUrl = getTranscriptUrl(bot);
      const clientId = await matchClient(base44, bot, meetingTitle);
      const durationMinutes = computeDuration(bot);

      await base44.asServiceRole.entities.CallLog.create({
        title: meetingTitle,
        call_date: startTime,
        duration_minutes: durationMinutes,
        notes: truncateForNotes(transcriptText),
        transcript_url: transcriptUrl,
        attendees: (bot.meeting_participants || []).map(p => p.name).join(', ') || '',
        client_id: clientId,
      });

      return Response.json({ ok: true, created: 'call_log', bot_id: botId, has_transcript: !!transcriptText });
    }

    // ── transcript.done: transcript is now ready — update existing CallLog ──
    if (event === 'transcript.done') {
      const botId = data?.bot?.id;
      if (!botId) return Response.json({ ok: true, skipped: 'no bot id' });

      const bot = await fetchBot(botId);
      if (!bot) return Response.json({ ok: true, skipped: 'bot not found' });

      const transcriptText = await extractTranscript(bot);
      const transcriptUrl = getTranscriptUrl(bot);
      if (!transcriptText && !transcriptUrl) return Response.json({ ok: true, skipped: 'transcript still empty' });

      const meetingTitle = bot.meeting_metadata?.title || bot.meeting_url || 'Meeting';
      const startTime = bot.join_at || bot.created_at || new Date().toISOString();

      // Find existing CallLog created by bot.done
      const existing = await base44.asServiceRole.entities.CallLog.filter({ title: meetingTitle, call_date: startTime });

      if (existing.length > 0) {
        const callLog = existing[0];
        // Only update if notes is empty (don't overwrite existing transcript)
        if (!callLog.notes || !callLog.notes.trim()) {
          await base44.asServiceRole.entities.CallLog.update(callLog.id, {
            notes: truncateForNotes(transcriptText),
            transcript_url: transcriptUrl,
          });

          // Trigger risk analysis now that transcript is available
          await base44.asServiceRole.functions.invoke('processCallRiskToMonday', {
            call_log_id: callLog.id,
          });

          return Response.json({ ok: true, updated: 'call_log_transcript', call_log_id: callLog.id });
        }
        // Even if notes has content, make sure transcript_url is set
        if (!callLog.transcript_url && transcriptUrl) {
          await base44.asServiceRole.entities.CallLog.update(callLog.id, { transcript_url: transcriptUrl });
        }
        return Response.json({ ok: true, skipped: 'transcript already exists' });
      }

      // CallLog doesn't exist yet — create it (fallback if bot.done was missed)
      const clientId = await matchClient(base44, bot, meetingTitle);
      const durationMinutes = computeDuration(bot);

      await base44.asServiceRole.entities.CallLog.create({
        title: meetingTitle,
        call_date: startTime,
        duration_minutes: durationMinutes,
        notes: truncateForNotes(transcriptText),
        transcript_url: transcriptUrl,
        attendees: (bot.meeting_participants || []).map(p => p.name).join(', ') || '',
        client_id: clientId,
      });

      return Response.json({ ok: true, created: 'call_log', bot_id: botId, source: 'transcript.done' });
    }

    return Response.json({ ok: true, ignored: event });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});