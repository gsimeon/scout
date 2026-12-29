import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ExternalLink,
  FileText,
  Loader2,
  Paperclip,
  RotateCcw,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import type {
  ApplyPackResponse,
  JobRecord,
  MatchItem,
  MatchResponse,
  RejectionFeedback,
  WorkModePreference,
} from '../../shared/types.ts';
import { SAMPLE_PROFESSIONAL_CV } from '../lib/sampleCv.ts';
import { ApplyPackCard } from './ApplyPackCard.tsx';
import { ScoutLogo } from './ScoutLogo.tsx';

interface TelegramSimulatorProps {
  verifiedJobCount: number;
  onRequestHunt: () => void;
  externalJobRequest?: { job: JobRecord; requestId: number } | null;
}

type ChatMessage =
  | {
      id: string;
      sender: 'bot' | 'user';
      kind: 'text';
      text: string;
      time: string;
      showOnboardingActions?: boolean;
      showModeKeyboard?: boolean;
      showMatchTrigger?: boolean;
    }
  | {
      id: string;
      sender: 'bot';
      kind: 'matches';
      time: string;
      items: MatchItem[];
      evaluatedCount: number;
      filteredOutRestricted: boolean;
    }
  | {
      id: string;
      sender: 'bot';
      kind: 'apply_pack';
      time: string;
      jobTitle: string;
      company: string;
      jobUrl: string;
      pack: ApplyPackResponse;
    };

function nowTime(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function makeId(): string {
  return `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function getSafeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

const MODE_OPTIONS: Array<{ value: WorkModePreference; label: string }> = [
  { value: 'remote', label: '🌍 Remote Only' },
  { value: 'hybrid', label: '🏢 Hybrid / Onsite' },
  { value: 'any', label: '✨ Either' },
];

const REJECTION_OPTIONS = ['Wrong Industry', 'Location/Pay', 'Wrong Level'];

function initialMessages(): ChatMessage[] {
  return [
    {
      id: makeId(),
      sender: 'bot',
      kind: 'text',
      text: "Hi, I'm Scout — your zero-noise career co-pilot. Upload your CV (.pdf or .txt), paste it below, or load a sample profile to test matching instantly.",
      time: nowTime(),
      showOnboardingActions: true,
    },
  ];
}

export function TelegramSimulator({
  verifiedJobCount,
  onRequestHunt,
  externalJobRequest,
}: TelegramSimulatorProps) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => initialMessages());
  const [cvText, setCvText] = useState('');
  const [cvLabel, setCvLabel] = useState<string | null>(null);
  const [workMode, setWorkMode] = useState<WorkModePreference>('remote');
  const [includeRestricted, setIncludeRestricted] = useState(false);
  const [rejectionHistory, setRejectionHistory] = useState<RejectionFeedback[]>([]);
  const [rejectingJobId, setRejectingJobId] = useState<string | null>(null);
  const [rejectedJobMap, setRejectedJobMap] = useState<Record<string, string>>({});
  const [pendingApply, setPendingApply] = useState<{
    match: MatchItem;
    question: string;
  } | null>(null);

  const [inputText, setInputText] = useState('');
  const [busyState, setBusyState] = useState<'idle' | 'parsing' | 'matching' | 'drafting'>('idle');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, busyState]);

  const lastExternalIdRef = useRef<number>(0);
  useEffect(() => {
    if (!externalJobRequest || externalJobRequest.requestId === lastExternalIdRef.current) return;
    lastExternalIdRef.current = externalJobRequest.requestId;
    const job = externalJobRequest.job;
    if (!cvText.trim()) {
      setMessages((prev) => [
        ...prev,
        {
          id: makeId(),
          sender: 'bot',
          kind: 'text',
          text: `Selected "${job.title}" at ${job.company}. Upload your CV (or load the sample profile) first, then click Prepare Pack again.`,
          time: nowTime(),
          showOnboardingActions: true,
        },
      ]);
      return;
    }
    const syntheticMatch: MatchItem = {
      job_id: job.id,
      match_score: 0,
      why_it_fits: job.clean_summary,
      watch_out: '',
      gap_questions: [
        `What is one project or result that best proves your readiness for ${job.title} at ${job.company}?`,
      ],
      job,
    };
    const question = syntheticMatch.gap_questions[0];
    setPendingApply({ match: syntheticMatch, question });
    setMessages((prev) => [
      ...prev,
      {
        id: makeId(),
        sender: 'user',
        kind: 'text',
        text: `Prepare / Apply: ${job.title} at ${job.company}`,
        time: nowTime(),
      },
      {
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: `Quick 30-second check before I tailor your CV & cover note:\n\n${question}\n\nType your reply below and press Send.`,
        time: nowTime(),
      },
    ]);
    window.setTimeout(() => composerRef.current?.focus(), 60);
  }, [externalJobRequest, cvText]);

  const appendMessage = (msg: ChatMessage) => {
    setMessages((prev) => [...prev, msg]);
  };

  const resetChat = () => {
    setMessages(initialMessages());
    setCvText('');
    setCvLabel(null);
    setWorkMode('remote');
    setIncludeRestricted(false);
    setRejectionHistory([]);
    setRejectingJobId(null);
    setRejectedJobMap({});
    setPendingApply(null);
    setInputText('');
    setBusyState('idle');
  };

  const finishCvLoad = (text: string, label: string) => {
    setCvText(text);
    setCvLabel(label);
    appendMessage({
      id: makeId(),
      sender: 'user',
      kind: 'text',
      text: `Uploaded CV: ${label} (${text.length.toLocaleString()} chars)`,
      time: nowTime(),
    });
    appendMessage({
      id: makeId(),
      sender: 'bot',
      kind: 'text',
      text: 'CV received and saved. Step 2 — choose your preferred work mode below:',
      time: nowTime(),
      showModeKeyboard: true,
    });
  };

  const handleLoadSampleCv = () => {
    if (busyState !== 'idle') return;
    finishCvLoad(SAMPLE_PROFESSIONAL_CV, 'Tunde_Adeyemi_Sample_CV.txt');
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 8 * 1024 * 1024) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: 'That file is larger than 8 MB. Please upload a smaller .pdf or .txt CV.',
        time: nowTime(),
      });
      return;
    }

    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.pdf') && !lower.endsWith('.txt') && file.type !== 'application/pdf' && !file.type.startsWith('text/')) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: 'Please upload a .pdf or .txt file so I can read it cleanly.',
        time: nowTime(),
      });
      return;
    }

    setBusyState('parsing');
    try {
      if (lower.endsWith('.txt') || file.type.startsWith('text/')) {
        const text = (await file.text()).trim();
        if (text.length < 40) {
          throw new Error('The text file looks too short to be a CV.');
        }
        finishCvLoad(text.slice(0, 30000), file.name);
      } else {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        const base64Data = btoa(binary);

        const res = await fetch('/api/parse-cv', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: file.name,
            mimeType: file.type || 'application/pdf',
            base64Data,
          }),
        });
        const data = (await res.json()) as { text?: string; error?: string };
        if (!res.ok || !data.text) {
          throw new Error(data.error || 'Could not extract text from PDF.');
        }
        finishCvLoad(data.text, file.name);
      }
    } catch (err) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: err instanceof Error ? err.message : 'Unable to read that CV file.',
        time: nowTime(),
      });
    } finally {
      setBusyState('idle');
    }
  };

  const handleSelectMode = (mode: WorkModePreference) => {
    setWorkMode(mode);
    const chosen = MODE_OPTIONS.find((m) => m.value === mode)?.label ?? mode;
    appendMessage({
      id: makeId(),
      sender: 'user',
      kind: 'text',
      text: chosen,
      time: nowTime(),
    });
    appendMessage({
      id: makeId(),
      sender: 'bot',
      kind: 'text',
      text:
        verifiedJobCount > 0
          ? `Preference set to ${chosen}. Ready to score ${verifiedJobCount} verified roles against your CV and feedback memory.`
          : `Preference set to ${chosen}. First run "Hunt Live Jobs Now" on the left so Scout has live verified jobs to score.`,
      time: nowTime(),
      showMatchTrigger: true,
    });
  };

  const handleGetMatches = async () => {
    if (busyState !== 'idle') return;
    if (!cvText.trim()) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: 'Please upload a CV or tap "Load Sample Professional CV" first.',
        time: nowTime(),
        showOnboardingActions: true,
      });
      return;
    }

    if (verifiedJobCount === 0) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: 'The job pool is empty right now. Starting a live hunt first — wait a moment, then tap "Get My Top Matches" again.',
        time: nowTime(),
        showMatchTrigger: true,
      });
      onRequestHunt();
      return;
    }

    setBusyState('matching');
    try {
      const reasons = rejectionHistory.map((r) => `${r.reason} (${r.jobTitle} at ${r.company})`);
      const res = await fetch('/api/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cvText,
          workModePreference: workMode,
          rejectionReasons: reasons,
          includeRestricted,
        }),
      });
      const data = (await res.json()) as MatchResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Failed to score matches.');
      }

      if (!data.matches || data.matches.length === 0) {
        appendMessage({
          id: makeId(),
          sender: 'bot',
          kind: 'text',
          text: 'No safe roles matched your current filter. Try switching to "Either" or hunting for fresh jobs on the left.',
          time: nowTime(),
          showModeKeyboard: true,
        });
      } else {
        appendMessage({
          id: makeId(),
          sender: 'bot',
          kind: 'matches',
          time: nowTime(),
          items: data.matches,
          evaluatedCount: data.evaluatedCount,
          filteredOutRestricted: data.filteredOutRestricted,
        });
      }
    } catch (err) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: err instanceof Error ? err.message : 'Unable to score matches right now.',
        time: nowTime(),
        showMatchTrigger: true,
      });
    } finally {
      setBusyState('idle');
    }
  };

  const handleRejectReason = (match: MatchItem, reason: string) => {
    setRejectingJobId(null);
    setRejectedJobMap((prev) => ({ ...prev, [match.job_id]: reason }));
    setRejectionHistory((prev) => [
      ...prev,
      {
        jobId: match.job_id,
        jobTitle: match.job.title,
        company: match.job.company,
        reason,
        createdAt: new Date().toISOString(),
      },
    ]);
    appendMessage({
      id: makeId(),
      sender: 'bot',
      kind: 'text',
      text: `Noted — "${reason}" saved for ${match.job.title} at ${match.job.company}. Your next match run will steer away from similar roles.`,
      time: nowTime(),
      showMatchTrigger: true,
    });
  };

  const handleStartApply = (match: MatchItem) => {
    const question =
      match.gap_questions?.[0] ||
      `What is one project or outcome that best proves your readiness for ${match.job.title} at ${match.job.company}?`;
    setPendingApply({ match, question });
    appendMessage({
      id: makeId(),
      sender: 'user',
      kind: 'text',
      text: `Prepare / Apply: ${match.job.title} at ${match.job.company}`,
      time: nowTime(),
    });
    appendMessage({
      id: makeId(),
      sender: 'bot',
      kind: 'text',
      text: `Quick 30-second check before I tailor your CV & cover note:\n\n${question}\n\nType your reply below and press Send.`,
      time: nowTime(),
    });
    window.setTimeout(() => composerRef.current?.focus(), 60);
  };

  const runDraftApplyPack = async (gapAnswer: string) => {
    if (!pendingApply) return;
    const activeApply = pendingApply;
    const { match, question } = activeApply;
    setBusyState('drafting');

    const payload = JSON.stringify({
      cvText,
      job: {
        title: match.job.title,
        company: match.job.company,
        location: match.job.location,
        clean_summary: match.job.clean_summary,
        description: match.job.description,
        url: match.job.url,
      },
      gapQuestion: question,
      gapAnswer,
    });

    try {
      let res: Response;
      try {
        res = await fetch('/api/apply-pack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
      } catch (firstNetErr) {
        // Retry once after a brief pause in case the server just restarted
        await new Promise((r) => window.setTimeout(r, 900));
        res = await fetch('/api/apply-pack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        }).catch(() => {
          throw firstNetErr;
        });
      }

      const data = (await res.json()) as ApplyPackResponse & { error?: string };
      if (!res.ok || !data.tailored_cv || !data.cover_note) {
        throw new Error(data.error || 'Could not generate application pack.');
      }

      setPendingApply(null);
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'apply_pack',
        time: nowTime(),
        jobTitle: match.job.title,
        company: match.job.company,
        jobUrl: match.job.url,
        pack: data,
      });
    } catch (err) {
      // Keep pendingApply intact so the user can retry without losing the selected job
      setPendingApply(activeApply);
      const rawMsg = err instanceof Error ? err.message : '';
      const friendlyMsg =
        err instanceof TypeError || /failed to fetch/i.test(rawMsg)
          ? 'The connection to the server dropped briefly (it may have just restarted). Your selected role is still saved — please send your reply again.'
          : rawMsg || 'Unable to draft application pack.';
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: friendlyMsg,
        time: nowTime(),
      });
    } finally {
      setBusyState('idle');
    }
  };

  const handleSendSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || busyState !== 'idle') return;
    setInputText('');

    if (trimmed === '/start') {
      appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: 'Welcome back! Upload a CV, load the sample profile, or pick your work mode.',
        time: nowTime(),
        showOnboardingActions: true,
        showModeKeyboard: Boolean(cvText),
      });
      return;
    }

    if (trimmed === '/matches') {
      appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
      await handleGetMatches();
      return;
    }

    if (pendingApply) {
      appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
      await runDraftApplyPack(trimmed);
      return;
    }

    if (trimmed.length >= 120) {
      finishCvLoad(trimmed.slice(0, 30000), 'Pasted CV Text');
      return;
    }

    appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
    appendMessage({
      id: makeId(),
      sender: 'bot',
      kind: 'text',
      text: 'Paste your full CV text (120+ chars), upload a .pdf/.txt file, type /matches, or use the quick buttons above.',
      time: nowTime(),
      showOnboardingActions: !cvText,
      showMatchTrigger: Boolean(cvText),
    });
  };

  const removeRejection = (index: number) => {
    setRejectionHistory((prev) => prev.filter((_, idx) => idx !== index));
  };

  return (
    <section
      id="telegram-simulator"
      className="flex flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-[#0d1624] lg:h-[calc(100vh-104px)] lg:min-h-[680px]"
    >
      {/* Telegram Mobile Header */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-800/90 bg-[#121c2e] px-4 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <ScoutLogo className="h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-slate-100">
              Scout Career Bot
            </h2>
            <p className="truncate font-mono text-[11px] text-emerald-400">
              @ScoutCareerBot · Simulator
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={resetChat}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700/80 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 whitespace-nowrap"
          title="Reset conversation"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset
        </button>
      </div>

      {/* Feedback Memory Strip (visible once CV loaded or feedback exists) */}
      {(cvLabel || rejectionHistory.length > 0) && (
        <div className="space-y-2 border-b border-slate-800/80 bg-[#0f1929] px-4 py-2.5 text-xs">
          {cvLabel && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span className="truncate font-medium">{cvLabel}</span>
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                {workMode === 'remote' ? 'Remote' : workMode === 'hybrid' ? 'Hybrid/Onsite' : 'Either'}
              </span>
            </div>
          )}

          {rejectionHistory.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-500">Feedback memory:</span>
              {rejectionHistory.map((item, idx) => (
                <span
                  key={`${item.jobId}-${idx}`}
                  className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-200"
                >
                  <span>{item.reason}</span>
                  <span className="text-amber-400/70">· {item.company}</span>
                  <button
                    type="button"
                    onClick={() => removeRejection(idx)}
                    className="ml-0.5 text-amber-300/80 hover:text-amber-100"
                    aria-label={`Remove feedback ${item.reason}`}
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Chat Messages Area */}
      <div className="tg-wallpaper flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {messages.map((msg) => {
          if (msg.kind === 'text') {
            const isUser = msg.sender === 'user';
            return (
              <div
                key={msg.id}
                className={`flex flex-col animate-msg-in ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-[13px] leading-relaxed ${
                    isUser
                      ? 'rounded-br-sm bg-emerald-700/85 text-white'
                      : 'rounded-bl-sm border border-slate-800/90 bg-[#172235] text-slate-100'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.text}</p>
                  <span
                    className={`mt-1 block text-right font-mono text-[10px] tabular-nums ${
                      isUser ? 'text-emerald-100/75' : 'text-slate-500'
                    }`}
                  >
                    {msg.time}
                  </span>
                </div>

                {/* Step 1: Inline Onboarding Buttons */}
                {!isUser && msg.showOnboardingActions && (
                  <div className="mt-2 flex w-full max-w-[90%] flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={busyState !== 'idle'}
                      className="flex items-center justify-center gap-2 rounded-lg border border-slate-700/80 bg-[#172235]/90 px-3 py-2 text-xs font-medium text-slate-100 transition-colors hover:border-emerald-500/60 hover:bg-[#1e2d45] disabled:opacity-50"
                    >
                      <Paperclip className="h-3.5 w-3.5 text-emerald-400" />
                      Upload CV (.pdf or .txt)
                    </button>
                    <button
                      type="button"
                      onClick={handleLoadSampleCv}
                      disabled={busyState !== 'idle'}
                      className="flex items-center justify-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                      Load Sample Professional CV
                    </button>
                  </div>
                )}

                {/* Step 2: Inline Work Mode Keyboard */}
                {!isUser && msg.showModeKeyboard && (
                  <div className="mt-2 w-full max-w-[90%] space-y-2">
                    <div className="grid grid-cols-2 gap-1.5">
                      {MODE_OPTIONS.slice(0, 2).map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => handleSelectMode(opt.value)}
                          className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                            workMode === opt.value
                              ? 'border-emerald-500/70 bg-emerald-600/20 text-emerald-200'
                              : 'border-slate-700/80 bg-[#172235] text-slate-200 hover:bg-[#1f2f47]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => handleSelectMode('any')}
                        className={`col-span-2 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                          workMode === 'any'
                            ? 'border-emerald-500/70 bg-emerald-600/20 text-emerald-200'
                            : 'border-slate-700/80 bg-[#172235] text-slate-200 hover:bg-[#1f2f47]'
                        }`}
                      >
                        {MODE_OPTIONS[2].label}
                      </button>
                    </div>

                    {workMode === 'remote' && (
                      <label className="flex cursor-pointer items-center gap-2 px-1 text-[11px] text-slate-400">
                        <input
                          type="checkbox"
                          checked={includeRestricted}
                          onChange={(e) => setIncludeRestricted(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-900 accent-emerald-500"
                        />
                        Include country-restricted remote roles
                      </label>
                    )}
                  </div>
                )}

                {/* Step 3: Get My Top Matches Action */}
                {!isUser && msg.showMatchTrigger && (
                  <div className="mt-2 w-full max-w-[90%]">
                    <button
                      type="button"
                      onClick={handleGetMatches}
                      disabled={busyState !== 'idle'}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-3.5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {busyState === 'matching' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Scoring Top Matches...
                        </>
                      ) : (
                        'Get My Top Matches'
                      )}
                    </button>
                  </div>
                )}
              </div>
            );
          }

          if (msg.kind === 'matches') {
            return (
              <div key={msg.id} className="space-y-2.5 animate-msg-in">
                <div className="max-w-[92%] rounded-xl rounded-bl-sm border border-slate-800/90 bg-[#172235] px-3.5 py-2 text-xs text-slate-300">
                  Top <span className="font-mono font-semibold text-emerald-400 tabular-nums">{msg.items.length}</span> matches
                  scored from <span className="font-mono tabular-nums">{msg.evaluatedCount}</span> verified roles
                  {msg.filteredOutRestricted && !includeRestricted
                    ? ' (country-restricted remote roles excluded).'
                    : '.'}
                </div>

                {msg.items.map((match) => {
                  const safeHref = getSafeHref(match.job.url);
                  const isRejecting = rejectingJobId === match.job_id;
                  const savedReason = rejectedJobMap[match.job_id];

                  return (
                    <div
                      key={`${msg.id}-${match.job_id}`}
                      className="max-w-[96%] overflow-hidden rounded-xl border border-slate-800/90 bg-[#152033]"
                    >
                      <div className="space-y-2 p-3.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="text-[13px] font-semibold leading-snug text-slate-100">
                              {match.job.title}
                            </h3>
                            <p className="mt-0.5 text-xs text-slate-400">
                              {match.job.company} · {match.job.location_zone || match.job.location}
                            </p>
                          </div>
                          <span className="shrink-0 rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-300 tabular-nums">
                            {match.match_score}%
                          </span>
                        </div>

                        <div className="space-y-1.5 text-xs leading-relaxed">
                          <p className="text-slate-200">
                            <span className="font-medium text-emerald-400">Why it fits:</span>{' '}
                            {match.why_it_fits}
                          </p>
                          <p className="text-slate-300">
                            <span className="font-medium text-amber-400">Watch out:</span>{' '}
                            {match.watch_out}
                          </p>
                        </div>

                        {safeHref && (
                          <a
                            href={safeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-sky-400 hover:text-sky-300"
                          >
                            View original post
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>

                      {/* Inline Telegram Action Keyboard */}
                      <div className="border-t border-slate-800/90 bg-[#111b2c] p-2">
                        {savedReason ? (
                          <div className="px-2 py-1 text-center text-[11px] text-amber-300">
                            Saved to feedback memory: {savedReason}
                          </div>
                        ) : isRejecting ? (
                          <div className="grid grid-cols-3 gap-1.5">
                            {REJECTION_OPTIONS.map((reason) => (
                              <button
                                key={reason}
                                type="button"
                                onClick={() => handleRejectReason(match, reason)}
                                className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-500/20 whitespace-nowrap"
                              >
                                {reason}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleStartApply(match)}
                              disabled={busyState !== 'idle'}
                              className="inline-flex items-center justify-center gap-1.5 rounded-md bg-emerald-600/20 px-2.5 py-1.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-600/30 disabled:opacity-50 whitespace-nowrap"
                            >
                              <ThumbsUp className="h-3 w-3" />
                              Prepare / Apply
                            </button>
                            <button
                              type="button"
                              onClick={() => setRejectingJobId(match.job_id)}
                              disabled={busyState !== 'idle'}
                              className="inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap"
                            >
                              <ThumbsDown className="h-3 w-3" />
                              Not for me
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          }

          // Apply Pack Message
          return (
            <ApplyPackCard
              key={msg.id}
              id={msg.id}
              jobTitle={msg.jobTitle}
              company={msg.company}
              jobUrl={msg.jobUrl}
              time={msg.time}
              pack={msg.pack}
            />
          );
        })}

        {busyState !== 'idle' && (
          <div className="flex items-start animate-msg-in">
            <div className="inline-flex items-center gap-2 rounded-xl rounded-bl-sm border border-slate-800/90 bg-[#172235] px-3.5 py-2.5 text-xs text-slate-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
              <span>
                {busyState === 'parsing'
                  ? 'Reading your CV...'
                  : busyState === 'matching'
                    ? 'Scoring verified jobs...'
                    : 'Drafting tailored CV & cover note...'}
              </span>
            </div>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Pending Gap Question Banner */}
      {pendingApply && (
        <div className="flex items-center justify-between gap-2 border-t border-emerald-500/30 bg-emerald-950/35 px-4 py-2 text-xs text-emerald-200">
          <span className="truncate">
            Replying for <strong className="font-semibold">{pendingApply.match.job.company}</strong> apply pack
          </span>
          <button
            type="button"
            onClick={() => setPendingApply(null)}
            className="shrink-0 text-emerald-300/80 hover:text-emerald-100"
            aria-label="Cancel reply"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Message Composer */}
      <form
        onSubmit={handleSendSubmit}
        className="flex items-center gap-2 border-t border-slate-800/90 bg-[#121c2e] px-3 py-3"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.txt,application/pdf,text/plain"
          onChange={handleFileChange}
          className="sr-only"
          aria-label="Upload CV file"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={busyState !== 'idle'}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
          title="Upload .pdf or .txt CV"
          aria-label="Upload CV"
        >
          <Paperclip className="h-4 w-4" />
        </button>

        <input
          ref={composerRef}
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          disabled={busyState !== 'idle'}
          placeholder={
            pendingApply
              ? 'Type your 30-second answer...'
              : 'Paste CV text, or type /start or /matches...'
          }
          className="h-9 flex-1 rounded-lg border border-slate-800 bg-slate-950/75 px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none disabled:opacity-60"
        />

        <button
          type="submit"
          disabled={!inputText.trim() || busyState !== 'idle'}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </section>
  );
}
