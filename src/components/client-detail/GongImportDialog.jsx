import React, { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { appClient } from '@/api/appClient';
import { Loader2, Sparkles } from 'lucide-react';
import { toast } from 'sonner';

export default function GongImportDialog({ open, onOpenChange, clientId, client, milestones, onImported }) {
  const [title, setTitle] = useState('');
  const [transcript, setTranscript] = useState('');
  const [participants, setParticipants] = useState('');
  const [duration, setDuration] = useState('');
  const [analyzing, setAnalyzing] = useState(false);

  const handleAnalyze = async () => {
    if (!transcript.trim()) return;
    setAnalyzing(true);

    const milestoneList = milestones.map(m => `ID: ${m.id}, Title: "${m.title}", Stage: ${m.stage}, Status: ${m.status}`).join('\n');

    const result = await appClient.integrations.Core.InvokeLLM({
      prompt: `You are a Customer Success analyst. Analyze this Gong call transcript for a SaaS onboarding call with ${client?.company_name || 'the client'}.

Transcript:
${transcript}

Current milestones for this client:
${milestoneList || 'No milestones defined yet.'}

Return a JSON object with:
- ai_summary: string (2-3 sentence summary of the call)
- extracted_milestones: array of { milestone_id, suggested_status ("not_started"|"in_progress"|"completed"|"blocked"), reason }
  Only include milestones clearly discussed in the call.
- crm_updates: array of { field ("health_score"|"onboarding_stage"|"notes"), current_value, suggested_value, reason }
  Only suggest if clearly supported by the transcript.
- structured_notes: string (formatted markdown notes with key topics, decisions, blockers)`,
      response_json_schema: {
        type: "object",
        properties: {
          ai_summary: { type: "string" },
          extracted_milestones: { type: "array", items: { type: "object", properties: { milestone_id: { type: "string" }, suggested_status: { type: "string" }, reason: { type: "string" } } } },
          crm_updates: { type: "array", items: { type: "object", properties: { field: { type: "string" }, current_value: { type: "string" }, suggested_value: { type: "string" }, reason: { type: "string" } } } },
          structured_notes: { type: "string" }
        }
      }
    });

    const callDate = new Date().toISOString();
    await appClient.entities.GongCall.create({
      gong_call_id: `manual-${Date.now()}`,
      client_id: clientId,
      title: title || `Call with ${client?.company_name || 'Client'}`,
      call_date: callDate,
      duration_minutes: duration ? Number(duration) : null,
      transcript,
      participants,
      ai_summary: result.ai_summary,
      extracted_milestones: result.extracted_milestones || [],
      crm_updates: result.crm_updates || [],
      structured_notes: result.structured_notes,
      status: 'pending_review',
    });

    setAnalyzing(false);
    toast.success('Call imported and analyzed — ready for review');
    setTitle(''); setTranscript(''); setParticipants(''); setDuration('');
    onOpenChange(false);
    onImported?.();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-600" />
            Import Gong Call Transcript
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 mt-2">
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <Label>Call Title</Label>
              <Input value={title} onChange={e => setTitle(e.target.value)} placeholder={`Onboarding call with ${client?.company_name || 'client'}`} />
            </div>
            <div>
              <Label>Participants</Label>
              <Input value={participants} onChange={e => setParticipants(e.target.value)} placeholder="John, Sarah, Alex…" />
            </div>
            <div>
              <Label>Duration (minutes)</Label>
              <Input type="number" value={duration} onChange={e => setDuration(e.target.value)} placeholder="45" />
            </div>
          </div>
          <div>
            <Label>Paste Transcript *</Label>
            <Textarea
              value={transcript}
              onChange={e => setTranscript(e.target.value)}
              placeholder="Paste the full Gong transcript here…"
              className="h-52 font-mono text-xs"
            />
          </div>
          <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-3 text-xs text-indigo-700">
            The AI will extract milestone updates, CRM field suggestions, and generate structured notes. You'll review and approve before anything is applied.
          </div>
          <div className="flex justify-end gap-3">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              onClick={handleAnalyze}
              disabled={!transcript.trim() || analyzing}
              className="bg-indigo-600 hover:bg-indigo-700 text-white gap-2"
            >
              {analyzing ? <><Loader2 className="w-4 h-4 animate-spin" /> Analyzing…</> : <><Sparkles className="w-4 h-4" /> Analyze & Import</>}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}