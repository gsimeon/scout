import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ExternalLink,
  FileText,
  Loader2,
  Mic,
  Paperclip,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import type {
  ApplyPackResponse,
  InterviewFeedback,
  InterviewMode,
  InterviewStartResponse,
  JobRecord,
  ManualJobResponse,
  MatchItem,
  MatchResponse,
  RejectionFeedback,
  VoiceTranslationResponse,
  WorkModePreference,
} from '../../shared/types.ts';
import { SAMPLE_PROFESSIONAL_CV } from '../lib/sampleCv.ts';
import { apiFetch } from '../lib/apiClient.ts';
import { useFirebaseAuth } from '../contexts/FirebaseContext.tsx';
import {
  loadUserPrivateData,
  saveUserPrivateData,
  upsertApplication,
} from '../lib/firestoreStore.ts';
import { ApplyPackCard } from './ApplyPackCard.tsx';
import { ScoutLogo } from './ScoutLogo.tsx';

interface TelegramSimulatorProps {
  verifiedJobCount: number;
  onRequestHunt: () => void;
  externalJobRequest?: { job: JobRecord; requestId: number } | null;
  clearCvSignal?: number;
  clearAllSignal?: number;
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
      prepJobChoice?: Pick<JobRecord, 'title' | 'company' | 'location' | 'clean_summary' | 'description' | 'url'>;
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
      jobRecord: Pick<JobRecord, 'title' | 'company' | 'location' | 'clean_summary' | 'description' | 'url'>;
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
  clearCvSignal = 0,
  clearAllSignal = 0,
}: TelegramSimulatorProps) {
  const { user, authReady } = useFirebaseAuth();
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
  const [activeInterview, setActiveInterview] = useState<{
    job: Pick<JobRecord, 'title' | 'company' | 'location' | 'clean_summary' | 'description' | 'url'>;
    mode: InterviewMode;
    currentQuestion: string;
    questionNumber: number;
    totalQuestions: number;
    previousQuestions: string[];
  } | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [translationTargetLanguage, setTranslationTargetLanguage] = useState('English');

  const [inputText, setInputText] = useState('');
  const [busyState, setBusyState] = useState<'idle' | 'parsing' | 'matching' | 'drafting' | 'interview' | 'fetching' | 'translating'>('idle');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const discardRecordingRef = useRef(false);
  const audioChunksRef = useRef<Blob[]>([]);

  const stopActiveRecording = (discard: boolean) => {
    discardRecordingRef.current = discard;
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore if recorder already stopped
      }
    }
    const stream = mediaStreamRef.current;
    mediaStreamRef.current = null;
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }
    audioChunksRef.current = [];
  };

  useEffect(() => {
    return () => {
      stopActiveRecording(true);
    };
  }, []);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, busyState]);

  // Restore saved CV & preferences from Firestore when user signs in
  useEffect(() => {
    if (!authReady || !user) return;
    let active = true;
    (async () => {
      try {
        const profile = await loadUserPrivateData(user.uid);
        if (!active || !profile) return;
        if (profile.cvText) setCvText(profile.cvText);
        if (profile.cvLabel) setCvLabel(profile.cvLabel);
        if (profile.workModePreference) setWorkMode(profile.workModePreference);
        if (typeof profile.includeRestricted === 'boolean') {
          setIncludeRestricted(profile.includeRestricted);
        }
        if (profile.translationTargetLanguage) {
          setTranslationTargetLanguage(profile.translationTargetLanguage);
        }
        if (Array.isArray(profile.rejectionReasons) && profile.rejectionReasons.length > 0) {
          setRejectionHistory(
            profile.rejectionReasons.map((reason, idx) => ({
              jobId: `saved_${idx}`,
              jobTitle: 'Saved feedback',
              company: '',
              reason,
              createdAt: new Date().toISOString(),
            }))
          );
        }
      } catch (err) {
        console.warn('Could not load saved profile:', err instanceof Error ? err.message : err);
      }
    })();
    return () => {
      active = false;
    };
  }, [authReady, user]);

  const persistPrivatePatch = (
    patch: Parameters<typeof saveUserPrivateData>[1]
  ) => {
    if (!user) return;
    void saveUserPrivateData(user.uid, {
      ...(user.email ? { email: user.email } : {}),
      ...patch,
    }).catch((err) => {
      console.warn('Could not save profile to Firestore:', err instanceof Error ? err.message : err);
    });
  };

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
    stopActiveRecording(true);
    setMessages(initialMessages());
    setCvText('');
    setCvLabel(null);
    setWorkMode('remote');
    setIncludeRestricted(false);
    setRejectionHistory([]);
    setRejectingJobId(null);
    setRejectedJobMap({});
    setPendingApply(null);
    setActiveInterview(null);
    setIsRecording(false);
    setInputText('');
    setBusyState('idle');
  };

  const prevClearCvRef = useRef(clearCvSignal);
  useEffect(() => {
    if (clearCvSignal !== prevClearCvRef.current) {
      prevClearCvRef.current = clearCvSignal;
      setCvText('');
      setCvLabel(null);
    }
  }, [clearCvSignal]);

  const prevClearAllRef = useRef(clearAllSignal);
  useEffect(() => {
    if (clearAllSignal !== prevClearAllRef.current) {
      prevClearAllRef.current = clearAllSignal;
      resetChat();
    }
  }, [clearAllSignal]);

  const finishCvLoad = (text: string, label: string) => {
    setCvText(text);
    setCvLabel(label);
    persistPrivatePatch({ cvText: text, cvLabel: label });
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

        const res = await apiFetch('/api/parse-cv', {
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
    persistPrivatePatch({ workModePreference: mode });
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
      const res = await apiFetch('/api/match', {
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
    const nextEntry: RejectionFeedback = {
      jobId: match.job_id,
      jobTitle: match.job.title,
      company: match.job.company,
      reason,
      createdAt: new Date().toISOString(),
    };
    const nextHistory = [...rejectionHistory, nextEntry];
    setRejectionHistory(nextHistory);
    persistPrivatePatch({
      rejectionReasons: nextHistory.map((r) =>
        r.company ? `${r.reason} (${r.jobTitle} at ${r.company})` : r.reason
      ),
    });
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
        res = await apiFetch('/api/apply-pack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
      } catch (firstNetErr) {
        // Retry once after a brief pause in case the server just restarted
        await new Promise((r) => window.setTimeout(r, 900));
        res = await apiFetch('/api/apply-pack', {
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
      if (user) {
        void upsertApplication(user.uid, {
          jobId: match.job.id,
          jobTitle: match.job.title,
          company: match.job.company,
          jobUrl: match.job.url,
          source: 'web',
          status: 'ready',
          headline: data.tailored_cv.headline,
          coverNote: data.cover_note,
        }).catch((err) => {
          console.warn('Could not save application to Firestore:', err instanceof Error ? err.message : err);
        });
      }
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'apply_pack',
        time: nowTime(),
        jobTitle: match.job.title,
        company: match.job.company,
        jobUrl: match.job.url,
        jobRecord: {
          title: match.job.title,
          company: match.job.company,
          location: match.job.location,
          clean_summary: match.job.clean_summary,
          description: match.job.description,
          url: match.job.url,
        },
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

  const promptInterviewMode = (
    job: Pick<JobRecord, 'title' | 'company' | 'location' | 'clean_summary' | 'description' | 'url'>
  ) => {
    if (!cvText.trim()) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: 'Upload your CV (or load the sample profile) first so I can tailor your mock interview.',
        time: nowTime(),
        showOnboardingActions: true,
      });
      return;
    }
    setPendingApply(null);
    appendMessage({
      id: makeId(),
      sender: 'bot',
      kind: 'text',
      text: `Interview Prep Coach — pick a mode for ${job.title} at ${job.company}:`,
      time: nowTime(),
      prepJobChoice: job,
    });
  };

  const handleStartInterview = async (
    job: Pick<JobRecord, 'title' | 'company' | 'location' | 'clean_summary' | 'description' | 'url'>,
    mode: InterviewMode
  ) => {
    if (!cvText.trim() || busyState !== 'idle') return;
    setBusyState('interview');
    appendMessage({
      id: makeId(),
      sender: 'user',
      kind: 'text',
      text: `Start ${mode} interview: ${job.title} at ${job.company}`,
      time: nowTime(),
    });
    try {
      const res = await apiFetch('/api/interview/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cvText,
          job: {
            title: job.title,
            company: job.company,
            location: job.location,
            clean_summary: job.clean_summary,
            description: job.description,
          },
          mode,
          totalQuestions: 4,
        }),
      });
      const data = (await res.json()) as InterviewStartResponse & { error?: string };
      if (!res.ok || !data.question) throw new Error(data.error || 'Unable to start interview.');
      setActiveInterview({
        job,
        mode,
        currentQuestion: data.question,
        questionNumber: data.questionNumber,
        totalQuestions: data.totalQuestions,
        previousQuestions: [data.question],
      });
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: `Q${data.questionNumber}/${data.totalQuestions} (${mode}):\n\n${data.question}\n\nType your reply OR click the mic button to record a voice-note answer.`,
        time: nowTime(),
      });
      window.setTimeout(() => composerRef.current?.focus(), 60);
    } catch (err) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: err instanceof Error ? err.message : 'Unable to start interview coach.',
        time: nowTime(),
      });
    } finally {
      setBusyState('idle');
    }
  };

  const submitInterviewAnswer = async (opts: {
    answerText?: string;
    audioBase64?: string;
    audioMimeType?: string;
  }) => {
    if (!activeInterview) return;
    setBusyState('interview');
    try {
      const res = await apiFetch('/api/interview/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cvText,
          job: {
            title: activeInterview.job.title,
            company: activeInterview.job.company,
            location: activeInterview.job.location,
            clean_summary: activeInterview.job.clean_summary,
            description: activeInterview.job.description,
          },
          mode: activeInterview.mode,
          question: activeInterview.currentQuestion,
          answerText: opts.answerText,
          audioBase64: opts.audioBase64,
          audioMimeType: opts.audioMimeType,
          questionNumber: activeInterview.questionNumber,
          totalQuestions: activeInterview.totalQuestions,
          previousQuestions: activeInterview.previousQuestions,
        }),
      });
      const fb = (await res.json()) as InterviewFeedback & { error?: string };
      if (!res.ok || typeof fb.score !== 'number') {
        throw new Error(fb.error || 'Unable to evaluate answer.');
      }
      const feedbackText = [
        fb.transcript ? `Heard: "${fb.transcript}"\n` : '',
        `Score: ${fb.score}/10 (Q${fb.question_number}/${fb.total_questions})`,
        `\nStrengths:\n${fb.strengths.map((s) => `• ${s}`).join('\n')}`,
        `\nSharpen Next Time:\n${fb.improvements.map((s) => `• ${s}`).join('\n')}`,
        fb.sample_answer ? `\nStronger CV-grounded Answer:\n${fb.sample_answer}` : '',
        fb.completed
          ? `\nMock interview complete for ${activeInterview.job.title} at ${activeInterview.job.company}!`
          : `\nNext Question (${fb.question_number + 1}/${fb.total_questions}):\n${fb.next_question}`,
      ]
        .filter(Boolean)
        .join('\n');

      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: feedbackText,
        time: nowTime(),
      });

      if (fb.completed || !fb.next_question) {
        setActiveInterview(null);
      } else {
        setActiveInterview({
          ...activeInterview,
          currentQuestion: fb.next_question,
          questionNumber: activeInterview.questionNumber + 1,
          previousQuestions: [...activeInterview.previousQuestions, fb.next_question],
        });
      }
    } catch (err) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: err instanceof Error ? err.message : 'Unable to evaluate interview answer.',
        time: nowTime(),
      });
    } finally {
      setBusyState('idle');
    }
  };

  const submitVoiceTranslation = async (audioBase64: string, audioMimeType: string) => {
    setBusyState('translating');
    try {
      const res = await apiFetch('/api/voice/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64,
          audioMimeType,
          targetLanguage: translationTargetLanguage,
        }),
      });
      const data = (await res.json()) as VoiceTranslationResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Could not transcribe and translate that voice note.');
      }
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: [
          `Detected Language: ${data.detectedLanguage}`,
          '',
          `Original Transcript:\n${data.nativeTranscript || '(No speech detected)'}`,
          '',
          `Translation (${data.targetLanguage}):\n${data.translation || '(No translation generated)'}`,
          '',
          'Tip: Type /translate French (or Spanish, German, Yoruba, Igbo, Hausa, Pidgin, English, etc.) to switch target language.',
        ].join('\n'),
        time: nowTime(),
      });
    } catch (err) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: err instanceof Error ? err.message : 'Voice translation failed.',
        time: nowTime(),
      });
    } finally {
      setBusyState('idle');
    }
  };

  const handleToggleVoiceNote = async () => {
    if (isRecording) {
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      return;
    }
    if (busyState !== 'idle') return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: 'Voice recording is not supported in this browser tab. Voice notes work natively in Telegram too!',
        time: nowTime(),
      });
      return;
    }
    const recordingForInterview = Boolean(activeInterview);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      discardRecordingRef.current = false;
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (mediaStreamRef.current === stream) mediaStreamRef.current = null;
        if (mediaRecorderRef.current === recorder) mediaRecorderRef.current = null;
        if (discardRecordingRef.current) {
          audioChunksRef.current = [];
          return;
        }
        const mimeType = (recorder.mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          appendMessage({
            id: makeId(),
            sender: 'user',
            kind: 'text',
            text: recordingForInterview
              ? `🎤 Voice answer (${Math.max(1, Math.round(blob.size / 1024))} KB)`
              : `🎙️ Voice note to translate → ${translationTargetLanguage} (${Math.max(1, Math.round(blob.size / 1024))} KB)`,
            time: nowTime(),
          });
          if (recordingForInterview) {
            void submitInterviewAnswer({ audioBase64: base64, audioMimeType: mimeType });
          } else {
            void submitVoiceTranslation(base64, mimeType);
          }
        };
        reader.readAsDataURL(blob);
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: 'Microphone access was blocked. Allow microphone permission or type your answer instead.',
        time: nowTime(),
      });
    }
  };

  const handlePastedJobUrl = async (jobUrl: string) => {
    setBusyState('fetching');
    try {
      const res = await apiFetch('/api/hunt/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: jobUrl }),
      });
      const data = (await res.json()) as ManualJobResponse & { error?: string };
      if (!res.ok || !data.job) throw new Error(data.error || 'Could not fetch that job URL.');
      const job = data.job;
      if (!job.is_safe) {
        appendMessage({
          id: makeId(),
          sender: 'bot',
          kind: 'text',
          text: `⚠️ Scam Shield flagged "${job.title}" at ${job.company}: ${job.scam_reason || 'Suspicious posting.'}`,
          time: nowTime(),
        });
        return;
      }
      if (!cvText.trim()) {
        appendMessage({
          id: makeId(),
          sender: 'bot',
          kind: 'text',
          text: `Verified safe: ${job.title} at ${job.company}. Upload your CV (or load the sample CV) first, then paste the link again for your Cover Letter PDF & Auto-Fill Kit.`,
          time: nowTime(),
          showOnboardingActions: true,
        });
        return;
      }
      setBusyState('drafting');
      const packRes = await apiFetch('/api/apply-pack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cvText,
          job: {
            title: job.title,
            company: job.company,
            location: job.location,
            clean_summary: job.clean_summary,
            description: job.description,
            url: job.url,
          },
          gapQuestion: `How does your background fit ${job.title} at ${job.company}?`,
          gapAnswer: '',
        }),
      });
      const pack = (await packRes.json()) as ApplyPackResponse & { error?: string };
      if (!packRes.ok || !pack.tailored_cv || !pack.cover_note) {
        throw new Error(pack.error || 'Could not draft cover letter pack.');
      }
      if (user) {
        void upsertApplication(user.uid, {
          jobId: job.id,
          jobTitle: job.title,
          company: job.company,
          jobUrl: job.url,
          source: 'web',
          status: 'ready',
          headline: pack.tailored_cv.headline,
          coverNote: pack.cover_note,
        }).catch((err) => {
          console.warn('Could not save application to Firestore:', err instanceof Error ? err.message : err);
        });
      }
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'apply_pack',
        time: nowTime(),
        jobTitle: job.title,
        company: job.company,
        jobUrl: job.url,
        jobRecord: job,
        pack,
      });
    } catch (err) {
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: err instanceof Error ? err.message : 'Unable to process that job link.',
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
        text: 'Welcome back! Upload a CV, load the sample profile, paste any job link for an instant Cover Letter PDF, or pick your work mode.',
        time: nowTime(),
        showOnboardingActions: true,
        showModeKeyboard: Boolean(cvText),
      });
      return;
    }

    if (trimmed === '/stopprep') {
      appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
      setActiveInterview(null);
      appendMessage({
        id: makeId(),
        sender: 'bot',
        kind: 'text',
        text: 'Interview prep session ended. Click Practice Interview on any role to start again.',
        time: nowTime(),
      });
      return;
    }

    if (trimmed === '/matches') {
      appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
      await handleGetMatches();
      return;
    }

    if (trimmed.toLowerCase().startsWith('/translate')) {
      const requested = trimmed.slice('/translate'.length).trim();
      appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
      if (requested) {
        const cleanLang = requested.slice(0, 40);
        setTranslationTargetLanguage(cleanLang);
        persistPrivatePatch({ translationTargetLanguage: cleanLang });
        appendMessage({
          id: makeId(),
          sender: 'bot',
          kind: 'text',
          text: `Voice-note translation target set to ${cleanLang}. Click the mic icon below to transcribe and translate voice notes in any language (French, Spanish, German, English, Pidgin, Yoruba, Igbo, Hausa, and more)!`,
          time: nowTime(),
        });
      } else {
        appendMessage({
          id: makeId(),
          sender: 'bot',
          kind: 'text',
          text: `Current translation target: ${translationTargetLanguage}.\nClick the mic icon below to record a voice note in any language, or type /translate French, /translate Spanish, /translate German, /translate Yoruba, /translate Igbo, /translate Hausa, /translate Nigerian Pidgin, or /translate English.`,
          time: nowTime(),
        });
      }
      return;
    }

    if (activeInterview) {
      appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
      await submitInterviewAnswer({ answerText: trimmed });
      return;
    }

    if (pendingApply) {
      appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
      await runDraftApplyPack(trimmed);
      return;
    }

    const urlMatch = trimmed.length < 400 ? trimmed.match(/https?:\/\/[^\s<>()"']+/i) : null;
    if (urlMatch) {
      appendMessage({ id: makeId(), sender: 'user', kind: 'text', text: trimmed, time: nowTime() });
      await handlePastedJobUrl(urlMatch[0].replace(/[.,;:!?]+$/, ''));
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
      text: 'Paste any job URL for an instant Cover Letter PDF, paste CV text (120+ chars), upload a .pdf/.txt file, or type /matches.',
      time: nowTime(),
      showOnboardingActions: !cvText,
      showMatchTrigger: Boolean(cvText),
    });
  };

  const removeRejection = (index: number) => {
    const nextHistory = rejectionHistory.filter((_, idx) => idx !== index);
    setRejectionHistory(nextHistory);
    persistPrivatePatch({
      rejectionReasons: nextHistory.map((r) =>
        r.company ? `${r.reason} (${r.jobTitle} at ${r.company})` : r.reason
      ),
    });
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
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setIncludeRestricted(checked);
                            persistPrivatePatch({ includeRestricted: checked });
                          }}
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
                {/* Interview Mode Picker */}
                {!isUser && msg.prepJobChoice && (
                  <div className="mt-2 grid w-full max-w-[90%] grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleStartInterview(msg.prepJobChoice!, 'technical')}
                      disabled={busyState !== 'idle'}
                      className="rounded-lg border border-violet-500/45 bg-violet-500/15 px-2.5 py-2 text-xs font-medium text-violet-200 transition-colors hover:bg-violet-500/25 disabled:opacity-50"
                    >
                      Technical
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStartInterview(msg.prepJobChoice!, 'behavioral')}
                      disabled={busyState !== 'idle'}
                      className="rounded-lg border border-sky-500/45 bg-sky-500/15 px-2.5 py-2 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      Behavioral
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
                          <div className="grid grid-cols-3 gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleStartApply(match)}
                              disabled={busyState !== 'idle'}
                              className="inline-flex items-center justify-center gap-1 rounded-md bg-emerald-600/20 px-2 py-1.5 text-[11px] font-medium text-emerald-300 transition-colors hover:bg-emerald-600/30 disabled:opacity-50 whitespace-nowrap"
                            >
                              <ThumbsUp className="h-3 w-3" />
                              Apply
                            </button>
                            <button
                              type="button"
                              onClick={() => promptInterviewMode(match.job)}
                              disabled={busyState !== 'idle'}
                              className="inline-flex items-center justify-center gap-1 rounded-md bg-violet-600/20 px-2 py-1.5 text-[11px] font-medium text-violet-200 transition-colors hover:bg-violet-600/30 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Mic className="h-3 w-3" />
                              Prep
                            </button>
                            <button
                              type="button"
                              onClick={() => setRejectingJobId(match.job_id)}
                              disabled={busyState !== 'idle'}
                              className="inline-flex items-center justify-center gap-1 rounded-md bg-slate-800 px-2 py-1.5 text-[11px] font-medium text-slate-300 transition-colors hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap"
                            >
                              <ThumbsDown className="h-3 w-3" />
                              Skip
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
              onPracticeInterview={() => promptInterviewMode(msg.jobRecord)}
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
                    : busyState === 'interview'
                      ? 'Evaluating interview answer...'
                      : busyState === 'translating'
                        ? `Transcribing & translating to ${translationTargetLanguage}...`
                        : busyState === 'fetching'
                          ? 'Screening job link with Scam Shield...'
                          : 'Drafting Cover Letter PDF, CV & kit...'}
              </span>
            </div>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Pending Gap Question or Active Interview Banner */}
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

      {activeInterview && (
        <div className="flex items-center justify-between gap-2 border-t border-violet-500/30 bg-violet-950/35 px-4 py-2 text-xs text-violet-200">
          <span className="truncate">
            Interview Coach ({activeInterview.mode}) · Q{activeInterview.questionNumber}/{activeInterview.totalQuestions} ·{' '}
            <strong className="font-semibold">{activeInterview.job.company}</strong>
          </span>
          <button
            type="button"
            onClick={() => setActiveInterview(null)}
            className="shrink-0 text-violet-300/80 hover:text-violet-100"
            aria-label="Exit interview prep"
          >
            Exit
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
          disabled={busyState !== 'idle' || isRecording}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
          title="Upload .pdf or .txt CV"
          aria-label="Upload CV"
        >
          <Paperclip className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={handleToggleVoiceNote}
          disabled={busyState !== 'idle'}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors ${
            isRecording
              ? 'bg-red-600 text-white hover:bg-red-500'
              : activeInterview
                ? 'text-violet-300 hover:bg-violet-500/20'
                : 'text-emerald-300 hover:bg-emerald-500/15'
          } disabled:opacity-50`}
          title={
            isRecording
              ? 'Stop recording & send'
              : activeInterview
                ? 'Record voice-note interview answer'
                : `Translate voice note (any language → ${translationTargetLanguage})`
          }
          aria-label={
            isRecording
              ? 'Stop recording'
              : activeInterview
                ? 'Record voice-note interview answer'
                : 'Record voice note to transcribe and translate'
          }
        >
          {isRecording ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-4 w-4" />}
        </button>

        <input
          ref={composerRef}
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          disabled={busyState !== 'idle' || isRecording}
          placeholder={
            isRecording
              ? activeInterview
                ? 'Recording voice answer... click stop to send'
                : 'Recording voice note to translate... click stop to send'
              : activeInterview
                ? 'Type your answer or click the mic icon...'
                : pendingApply
                  ? 'Type your 30-second answer...'
                  : 'Paste a job URL, /matches, /translate, or record audio...'
          }
          className="h-9 flex-1 rounded-lg border border-slate-800 bg-slate-950/75 px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none disabled:opacity-60"
        />

        <button
          type="submit"
          disabled={!inputText.trim() || busyState !== 'idle' || isRecording}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </section>
  );
}
