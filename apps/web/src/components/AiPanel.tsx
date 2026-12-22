'use client';

import { useEffect, useRef, useState } from 'react';
import {
  FileText,
  Layers,
  Mic,
  MicOff,
  ShieldAlert,
  Sparkles,
  Undo2,
  Workflow,
  X,
} from 'lucide-react';
import type { AiHistoryEntry, AiJobDto, Role } from '@mirro/shared';
import { api, getApiBase, getStoredToken } from '@/lib/api';

interface AiPanelProps {
  boardId: string;
  role: Role;
  selectedIds: string[];
  aiHistory: AiHistoryEntry[];
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function AiPanel({
  boardId,
  role,
  selectedIds,
  aiHistory,
  onClose,
  onNotify,
}: AiPanelProps) {
  const [prompt, setPrompt] = useState('draw the architecture of a URL shortener');
  const [direction, setDirection] = useState<'LR' | 'TB'>('LR');
  const [activeJob, setActiveJob] = useState<AiJobDto | null>(null);
  const [summaryResult, setSummaryResult] = useState<Record<string, unknown> | null>(null);
  const [listening, setListening] = useState(false);
  const [recording, setRecording] = useState(false);
  const [voiceText, setVoiceText] = useState('');
  const [busy, setBusy] = useState(false);
  const esRef = useRef<EventSource | null>(null);
  const recRef = useRef<{ stop(): void } | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);

  const canEditBoard = role === 'owner' || role === 'editor';
  const canCritique = role === 'owner' || role === 'editor' || role === 'commenter';

  useEffect(() => {
    return () => {
      esRef.current?.close();
      recRef.current?.stop();
    };
  }, []);

  function watchJobProgress(jobId: string, initial: AiJobDto) {
    setActiveJob(initial);
    setBusy(true);
    esRef.current?.close();

    const tok = getStoredToken();
    const url = `${getApiBase()}/api/boards/${boardId}/ai/jobs/${jobId}/stream?token=${encodeURIComponent(tok ?? '')}`;
    const es = new EventSource(url);
    esRef.current = es;

    es.addEventListener('progress', (evt: MessageEvent) => {
      try {
        const job = JSON.parse(evt.data) as AiJobDto;
        setActiveJob(job);
        if (job.status === 'completed') {
          setBusy(false);
          if (job.kind === 'summary' && job.result) setSummaryResult(job.result);
          onNotify(job.statusMessage || 'AI action completed');
          es.close();
        } else if (job.status === 'failed') {
          setBusy(false);
          onNotify(`AI failed: ${job.errorText ?? 'Unknown error'}`);
          es.close();
        }
      } catch {
        // ignore parse error
      }
    });

    es.onerror = () => {
      es.close();
      setBusy(false);
    };
  }

  async function runCluster() {
    try {
      const res = await api.triggerAiCluster(boardId, selectedIds.length > 0 ? selectedIds : undefined);
      watchJobProgress(res.jobId, res.job);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to start clustering');
    }
  }

  async function runDiagram() {
    try {
      const res = await api.triggerAiDiagram(boardId, prompt, direction);
      watchJobProgress(res.jobId, res.job);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to generate diagram');
    }
  }

  async function toggleAudioRecord() {
    if (recording && mediaRecRef.current) {
      mediaRecRef.current.stop();
      setRecording(false);
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onNotify('Audio recording is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onloadend = async () => {
          const b64 = String(reader.result ?? '').split(',')[1] ?? '';
          if (!b64) return;
          setBusy(true);
          try {
            const res = await api.voiceToStickies(boardId, {
              audioBase64: b64,
              mimeType: blob.type || 'audio/webm',
            });
            onNotify(`Created ${res.ideas.length} sticky note(s) from audio`);
          } catch (err) {
            onNotify(err instanceof Error ? err.message : 'Audio transcription unavailable (configure Gemini key)');
          } finally {
            setBusy(false);
          }
        };
        reader.readAsDataURL(blob);
      };
      mediaRecRef.current = mr;
      mr.start();
      setRecording(true);
      onNotify('Recording audio... click Stop Rec when finished');
    } catch {
      onNotify('Microphone permission denied');
    }
  }

  async function runSummary() {
    try {
      const res = await api.triggerAiSummary(boardId);
      watchJobProgress(res.jobId, res.job);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to summarize board');
    }
  }

  async function runCritique() {
    try {
      const res = await api.triggerAiCritique(boardId);
      watchJobProgress(res.jobId, res.job);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to run critique');
    }
  }

  async function handleUndoBatch(batchId: string) {
    try {
      await api.undoAiBatch(boardId, batchId);
      onNotify('Reverted AI action for everyone');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not undo AI action');
    }
  }

  function toggleVoice() {
    if (listening) {
      recRef.current?.stop();
      setListening(false);
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
        onend: () => void;
        start(): void;
        stop(): void;
      };
      webkitSpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
        onend: () => void;
        start(): void;
        stop(): void;
      };
    };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) {
      onNotify('Live dictation requires Chrome/Edge Web Speech API — you can type ideas below.');
      return;
    }
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let full = '';
      for (let i = 0; i < e.results.length; i++) {
        full += `${e.results[i][0].transcript} `;
      }
      setVoiceText(full.trim());
    };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  }

  async function commitVoiceStickies() {
    if (!voiceText.trim()) return;
    try {
      setBusy(true);
      const res = await api.voiceToStickies(boardId, { transcript: voiceText });
      setVoiceText('');
      onNotify(`Created ${res.ideas.length} sticky note(s) from voice`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Voice import failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="fixed top-20 right-4 bottom-16 w-[340px] z-30 flex flex-col rounded-2xl bg-white/98 backdrop-blur border border-slate-200 shadow-hud overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 bg-gradient-to-r from-violet-50 to-white">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-violet-600" />
          <h2 className="text-sm font-semibold text-slate-900">AI Facilitator</h2>
        </div>
        <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Progress bar */}
        {activeJob && (
          <div className="rounded-xl border border-violet-200 bg-violet-50/70 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-violet-900">
              <span className="truncate">{activeJob.statusMessage}</span>
              <span>{activeJob.progressPct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-violet-200">
              <div
                className={`h-full transition-all duration-300 ${
                  activeJob.status === 'failed' ? 'bg-rose-500' : 'bg-violet-600'
                }`}
                style={{ width: `${activeJob.progressPct}%` }}
              />
            </div>
          </div>
        )}

        {/* (a) Cluster Stickies */}
        <section className="rounded-xl border border-slate-200 p-3 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
            <Layers className="h-3.5 w-3.5 text-blue-600" />
            <span>Cluster Sticky Notes</span>
          </div>
          <p className="text-[11px] text-slate-500">
            {selectedIds.length > 0
              ? `Groups ${selectedIds.length} selected item(s) into labelled theme frames.`
              : 'Groups all sticky notes on the board into labelled theme frames.'}
          </p>
          <button
            onClick={runCluster}
            disabled={!canEditBoard || busy}
            className="w-full rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 transition"
          >
            Cluster Stickies
          </button>
        </section>

        {/* (b) Text to Diagram */}
        <section className="rounded-xl border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <Workflow className="h-3.5 w-3.5 text-emerald-600" />
              <span>Text to Diagram</span>
            </div>
            <div className="flex rounded-md border border-slate-200 overflow-hidden text-[10px] font-semibold">
              {(['LR', 'TB'] as const).map((d) => (
                <button
                  key={d}
                  onClick={() => setDirection(d)}
                  className={`px-2 py-0.5 ${direction === d ? 'bg-slate-900 text-white' : 'bg-white text-slate-500'}`}
                >
                  {d}
                </button>
              ))}
            </div>
          </div>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={2}
            className="w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs focus:border-violet-500 focus:outline-none"
            placeholder="Describe a system architecture..."
          />
          <div className="flex flex-wrap gap-1">
            {['URL shortener', 'Realtime chat app', 'E-commerce checkout', 'OAuth2 SSO', 'Video streaming'].map((chip) => (
              <button
                key={chip}
                onClick={() => setPrompt(`draw the architecture of a ${chip}`)}
                className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-200"
              >
                {chip}
              </button>
            ))}
          </div>
          <button
            onClick={runDiagram}
            disabled={!canEditBoard || busy || prompt.trim().length < 3}
            className="w-full rounded-lg bg-violet-600 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:bg-slate-200 disabled:text-slate-400 transition"
          >
            Generate Editable Diagram
          </button>
        </section>

        {/* (c) Board Summary */}
        <section className="rounded-xl border border-slate-200 p-3 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
            <FileText className="h-3.5 w-3.5 text-amber-600" />
            <span>Board Summary & Action Items</span>
          </div>
          <button
            onClick={runSummary}
            disabled={!canEditBoard || busy}
            className="w-full rounded-lg border border-slate-300 bg-white py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:text-slate-300 transition"
          >
            Summarize Board
          </button>
          {summaryResult && (
            <div className="rounded-lg bg-slate-50 p-2.5 text-[11px] text-slate-700 space-y-1.5">
              <p className="font-medium">{String(summaryResult.executiveSummary ?? '')}</p>
              {Array.isArray(summaryResult.actionItems) && (
                <ul className="list-disc pl-4 space-y-0.5">
                  {(summaryResult.actionItems as Array<{ priority: string; task: string }>).map((a, i) => (
                    <li key={i}>
                      <span className="font-semibold uppercase">[{a.priority}]</span> {a.task}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>

        {/* Bonus B2: Critique My System Design */}
        <section className="rounded-xl border border-slate-200 p-3 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
            <ShieldAlert className="h-3.5 w-3.5 text-rose-600" />
            <span>Critique System Design</span>
          </div>
          <p className="text-[11px] text-slate-500">
            Reviews architecture nodes and posts anchored critique comments from Mirro AI.
          </p>
          <button
            onClick={runCritique}
            disabled={!canCritique || busy}
            className="w-full rounded-lg border border-rose-200 bg-rose-50 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 transition"
          >
            Run Architecture Critique
          </button>
        </section>

        {/* Bonus B3: Voice to Sticky Notes */}
        <section className="rounded-xl border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <Mic className="h-3.5 w-3.5 text-sky-600" />
              <span>Voice to Sticky Notes</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={toggleVoice}
                disabled={!canEditBoard}
                className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  listening ? 'bg-rose-100 text-rose-700' : 'bg-sky-50 text-sky-700'
                }`}
              >
                {listening ? <MicOff className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
                {listening ? 'Stop' : 'Dictate'}
              </button>
              <button
                onClick={toggleAudioRecord}
                disabled={!canEditBoard || busy}
                title="Fallback audio upload transcription (works in all browsers)"
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  recording ? 'bg-rose-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {recording ? 'Stop Rec' : 'Record'}
              </button>
            </div>
          </div>
          <textarea
            value={voiceText}
            onChange={(e) => setVoiceText(e.target.value)}
            rows={2}
            placeholder="Dictate or paste ideas separated by periods..."
            className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-sky-500 focus:outline-none"
          />
          <button
            onClick={commitVoiceStickies}
            disabled={!canEditBoard || !voiceText.trim() || busy}
            className="w-full rounded-lg bg-sky-600 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:bg-slate-200 disabled:text-slate-400 transition"
          >
            Create Stickies from Ideas
          </button>
        </section>

        {/* Universal Collaborative AI Undo History */}
        <section className="space-y-2 pt-1">
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            AI Activity (Undoable by Everyone)
          </h3>
          {aiHistory.length === 0 ? (
            <p className="text-[11px] text-slate-400">No AI edits on this board yet.</p>
          ) : (
            <div className="space-y-1.5">
              {[...aiHistory].reverse().map((entry) => (
                <div
                  key={entry.batchId}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2"
                >
                  <div className="min-w-0">
                    <p className={`truncate text-xs font-medium ${entry.undone ? 'line-through text-slate-400' : 'text-slate-800'}`}>
                      {entry.label}
                    </p>
                    <p className="text-[10px] text-slate-400 capitalize">{entry.action}</p>
                  </div>
                  {canEditBoard && !entry.undone && (
                    <button
                      onClick={() => handleUndoBatch(entry.batchId)}
                      className="shrink-0 flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      <Undo2 className="h-3 w-3" />
                      Undo
                    </button>
                  )}
                  {entry.undone && (
                    <span className="text-[10px] font-medium text-slate-400">Undone</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
