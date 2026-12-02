import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const RECALL_API_KEY = Deno.env.get('RECALL_API_KEY');
const RECALL_BASE = 'https://us-west-2.recall.ai/api/v1';
const MAX_NOTES_CHARS = 5000;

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

// Truncate transcript for storage in notes field
function truncateForNotes(text) {
  if (text.length <= MAX_NOTES_CHARS) return text;
  return text.slice(0, MAX_NOTES_CHARS) + '\n... [transcript truncated — full version available via transcript_url]';
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    // Fetch completed bots from Recall
    const botsRes = await fetch(`${RECALL_BASE}/bot/?limit=50&status_filter=done`, {
      headers: { Authorization: `Token ${RECALL_API_KEY}` },
    });
    const botsData = await botsRes.json();
    const bots = botsData.results || [];

    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const bot of bots) {
      const rawUrl = bot.meeting_url;
      const meetingUrlStr = rawUrl && typeof rawUrl === 'object' ? (rawUrl.meeting_id || JSON.stringify(rawUrl)) : (rawUrl || '');
      const meetingTitle = bot.meeting_metadata?.title || meetingUrlStr || 'Meeting';
      const startTime = bot.join_at || bot.created_at;

      if (!startTime) { skipped++; continue; }

      // Fetch transcript (needed both for new calls and backfilling existing ones)
      const transcriptText = await extractTranscript(bot);
      const transcriptUrl = getTranscriptUrl(bot);

      // Check existing logs
      const existing = await base44.asServiceRole.entities.CallLog.filter({ title: meetingTitle, call_date: startTime });
      if (existing.length > 0) {
        const callLog = existing[0];
        // Backfill transcript if missing
        if ((!callLog.notes || !callLog.notes.trim()) && (transcriptText || transcriptUrl)) {
          await base44.asServiceRole.entities.CallLog.update(callLog.id, {
            notes: truncateForNotes(transcriptText),
            transcript_url: transcriptUrl,
          });
          updated++;
        } else if (!callLog.transcript_url && transcriptUrl) {
          // Just backfill the URL
          await base44.asServiceRole.entities.CallLog.update(callLog.id, { transcript_url: transcriptUrl });
          updated++;
        } else {
          skipped++;
        }
        continue;
      }

      const durationMs = bot.real_time_media?.end_time && bot.real_time_media?.start_time
        ? new Date(bot.real_time_media.end_time) - new Date(bot.real_time_media.start_time)
        : 0;
      const durationMinutes = Math.round(durationMs / 60000) || null;

      await base44.asServiceRole.entities.CallLog.create({
        title: meetingTitle,
        call_date: startTime,
        duration_minutes: durationMinutes,
        notes: truncateForNotes(transcriptText),
        transcript_url: transcriptUrl,
        attendees: (bot.meeting_participants || []).map(p => p.name).join(', ') || '',
        client_id: '',
      });
      created++;
    }

    return Response.json({ ok: true, created, updated, skipped, total: bots.length });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});