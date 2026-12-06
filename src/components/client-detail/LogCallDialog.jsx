import React, { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Loader2, Zap, Sparkles } from 'lucide-react';
import { appClient } from '@/api/appClient';
import { toast } from 'sonner';

export default function LogCallDialog({ open, onOpenChange, clientId, client, milestones, onCallLogged }) {
  const [form, setForm] = useState({
    title: '',
    call_date: new Date().toISOString().slice(0, 16),
    duration_minutes: '',
    attendees: '',
    notes: '',
  });
  const [processing, setProcessing] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setProcessing(true);

    // Fetch active risk keywords
    const riskKeywords = await appClient.entities.RiskKeyword.filter({ active: true });
    const keywordList = riskKeywords.map(k => k.keyword).join(', ');

    // Build context for AI
    const milestoneContext = milestones.map(m =>
      `ID:${m.id} | "${m.title}" | Stage:${m.stage} | Status:${m.status}`
    ).join('\n');

    // Call AI to analyze notes and generate updates
    const aiResponse = await appClient.integrations.Core.InvokeLLM({
      prompt: `You are a Customer Success AI assistant. Analyze these call notes from a client onboarding call and determine:
1. A concise summary of the call (2-3 sentences)
2. Action items extracted from the notes
3. Which milestones should be updated based on what was discussed
4. The overall sentiment of the call
5. Risk flags for management - scan for these keywords: ${keywordList}

Client: ${client.company_name}
Current onboarding stage: ${client.onboarding_stage}

Current milestones:
${milestoneContext}

Call notes:
${form.notes}

Based on the call notes, determine which milestones should have their status changed. For example, if the notes mention a kickoff was completed, mark that milestone as completed. If they mention integration work has started, mark it as in_progress. If something is blocked, mark it as blocked.

For risk_flags, scan the call notes for any of these keywords: ${keywordList}
If you find them, extract the keyword, the surrounding context (1-2 sentences explaining what was said), and assess severity (low/medium/high) based on how concerning the mention is.`,
      response_json_schema: {
        type: "object",
        properties: {
          summary: { type: "string" },
          sentiment: { type: "string", enum: ["positive", "neutral", "concerned", "negative"] },
          action_items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                action: { type: "string" },
                owner: { type: "string" },
                due_date: { type: "string" },
              }
            }
          },
          milestone_updates: {
            type: "array",
            items: {
              type: "object",
              properties: {
                milestone_id: { type: "string" },
                new_status: { type: "string", enum: ["not_started", "in_progress", "completed", "blocked"] },
                reason: { type: "string" }
              }
            }
          },
          suggested_health_score: { type: "number" },
          suggested_stage: { type: "string" },
          risk_flags: {
            type: "array",
            items: {
              type: "object",
              properties: {
                keyword: { type: "string" },
                context: { type: "string" },
                severity: { type: "string", enum: ["low", "medium", "high"] }
              }
            }
          }
        }
      }
    });

    // Create the call log
    const milestoneUpdates = (aiResponse.milestone_updates || []).map(u => {
      const ms = milestones.find(m => m.id === u.milestone_id);
      return {
        milestone_id: u.milestone_id,
        old_status: ms?.status || 'not_started',
        new_status: u.new_status,
        reason: u.reason,
      };
    });

    const callLog = await appClient.entities.CallLog.create({
      client_id: clientId,
      title: form.title,
      call_date: form.call_date,
      duration_minutes: form.duration_minutes ? Number(form.duration_minutes) : undefined,
      attendees: form.attendees,
      notes: form.notes,
      ai_summary: aiResponse.summary,
      sentiment: aiResponse.sentiment,
      action_items: aiResponse.action_items || [],
      milestone_updates: milestoneUpdates,
      risk_flags: aiResponse.risk_flags || [],
    });

    // Apply milestone updates
    for (const update of aiResponse.milestone_updates || []) {
      if (update.milestone_id) {
        await appClient.entities.Milestone.update(update.milestone_id, {
          status: update.new_status,
          auto_updated: true,
          update_source_call_id: callLog.id,
          completed_date: update.new_status === 'completed' ? new Date().toISOString().split('T')[0] : undefined,
        });
      }
    }

    // Update client health score and stage if suggested
    const clientUpdate = {};
    if (aiResponse.suggested_health_score) clientUpdate.health_score = aiResponse.suggested_health_score;
    if (aiResponse.suggested_stage) clientUpdate.onboarding_stage = aiResponse.suggested_stage;
    if (Object.keys(clientUpdate).length > 0) {
      await appClient.entities.Client.update(clientId, clientUpdate);
    }

    const riskCount = aiResponse.risk_flags?.length || 0;
    if (riskCount > 0) {
      toast.warning(`Call logged with ${milestoneUpdates.length} timeline updates and ${riskCount} risk flag(s) for management`);
    } else {
      toast.success(`Call logged with ${milestoneUpdates.length} timeline updates`);
    }
    setProcessing(false);
    setForm({ title: '', call_date: new Date().toISOString().slice(0, 16), duration_minutes: '', attendees: '', notes: '' });
    onOpenChange(false);
    onCallLogged();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-500" />
            Log Call & Auto-Update Timeline
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 mt-2">
          <div>
            <Label>Call Title *</Label>
            <Input
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="e.g. Weekly Sync, Integration Check-in"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Date & Time</Label>
              <Input
                type="datetime-local"
                value={form.call_date}
                onChange={(e) => setForm({ ...form, call_date: e.target.value })}
              />
            </div>
            <div>
              <Label>Duration (min)</Label>
              <Input
                type="number"
                value={form.duration_minutes}
                onChange={(e) => setForm({ ...form, duration_minutes: e.target.value })}
                placeholder="30"
              />
            </div>
          </div>
          <div>
            <Label>Attendees</Label>
            <Input
              value={form.attendees}
              onChange={(e) => setForm({ ...form, attendees: e.target.value })}
              placeholder="Jane Doe, John Smith"
            />
          </div>
          <div>
            <Label>Call Notes / Transcript *</Label>
            <Textarea
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Paste your call notes or transcript here. The AI will analyze them to extract action items and automatically update the onboarding timeline..."
              className="h-36"
              required
            />
          </div>
          <div className="bg-indigo-50 rounded-lg p-3 border border-indigo-100">
            <div className="flex items-center gap-2 text-sm text-indigo-700">
              <Zap className="w-4 h-4" />
              <span className="font-medium">AI will automatically:</span>
            </div>
            <ul className="text-xs text-indigo-600 mt-1.5 space-y-0.5 ml-6 list-disc">
              <li>Generate a call summary</li>
              <li>Extract action items</li>
              <li>Update milestone statuses on the timeline</li>
              <li>Adjust the client health score</li>
              <li>Flag risk keywords for management alerts</li>
            </ul>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={processing}>
              Cancel
            </Button>
            <Button type="submit" disabled={processing} className="bg-indigo-600 hover:bg-indigo-700 text-white gap-2">
              {processing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Analyzing...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  Log & Process Call
                </>
              )}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}