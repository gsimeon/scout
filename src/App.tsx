import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LogIn, LogOut } from 'lucide-react';
import type {
  HuntResponse,
  HuntSummary,
  JobCategory,
  JobRecord,
  JobsPoolResponse,
  RegionFocus,
} from '../shared/types.ts';
import { ApplicationTrackerModal } from './components/ApplicationTrackerModal.tsx';
import { JobPoolPanel } from './components/JobPoolPanel.tsx';
import { PrivacyControlsModal } from './components/PrivacyControlsModal.tsx';
import { ScoutLogo } from './components/ScoutLogo.tsx';
import { TelegramSimulator } from './components/TelegramSimulator.tsx';
import { WebhookModal } from './components/WebhookModal.tsx';
import { useFirebaseAuth } from './contexts/FirebaseContext.tsx';
import { apiFetch } from './lib/apiClient.ts';
import { listSavedJobs, saveJobsBatch, toSafeFirestoreId } from './lib/firestoreStore.ts';

export default function App() {
  const { user, authReady, signingIn, authError, signInWithGoogle, signOutUser } = useFirebaseAuth();

  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [summary, setSummary] = useState<HuntSummary | null>(null);
  const [telegramConfigured, setTelegramConfigured] = useState(false);

  const [greenhouseSlugs, setGreenhouseSlugs] = useState('monzo');
  const [leverSlugs, setLeverSlugs] = useState('unlimit');
  const [ashbySlugs, setAshbySlugs] = useState('linear');
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState<JobCategory>('all');
  const [regionFocus, setRegionFocus] = useState<RegionFocus>('nigeria_west_africa');

  const [hunting, setHunting] = useState(false);
  const [huntError, setHuntError] = useState<string | null>(null);
  const [webhookOpen, setWebhookOpen] = useState(false);
  const [trackerOpen, setTrackerOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [clearCvSignal, setClearCvSignal] = useState(0);
  const [clearAllSignal, setClearAllSignal] = useState(0);
  const [externalJobRequest, setExternalJobRequest] = useState<{
    job: JobRecord;
    requestId: number;
  } | null>(null);

  const savedJobIdsRef = useRef<Set<string>>(new Set());

  // Load Telegram status publicly on mount
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/health');
        if (!res.ok) return;
        const data = (await res.json()) as { telegramConfigured?: boolean };
        if (active) setTelegramConfigured(Boolean(data.telegramConfigured));
      } catch {
        // Ignore transient health check failure
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Load saved jobs from Firestore and current in-memory pool when authenticated
  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      savedJobIdsRef.current = new Set();
      setJobs([]);
      setSummary(null);
      return;
    }

    let active = true;
    (async () => {
      const mergedMap = new Map<string, JobRecord>();
      try {
        const storedJobs = await listSavedJobs(user.uid);
        if (!active) return;
        savedJobIdsRef.current = new Set(storedJobs.map((j) => toSafeFirestoreId(j.id, 'job')));
        for (const j of storedJobs) mergedMap.set(j.id, j);
      } catch (err) {
        console.warn('Unable to load saved jobs from Firestore:', err instanceof Error ? err.message : err);
      }

      try {
        const res = await apiFetch('/api/jobs');
        if (!res.ok) {
          if (active && mergedMap.size > 0) setJobs(Array.from(mergedMap.values()));
          return;
        }
        const data = (await res.json()) as JobsPoolResponse;
        if (!active) return;
        for (const j of Array.isArray(data.jobs) ? data.jobs : []) {
          mergedMap.set(j.id, j);
        }
        setJobs(Array.from(mergedMap.values()));
        setSummary(data.summary ?? null);
        setTelegramConfigured(Boolean(data.telegramConfigured));
      } catch {
        if (active && mergedMap.size > 0) setJobs(Array.from(mergedMap.values()));
      }
    })();
    return () => {
      active = false;
    };
  }, [authReady, user]);

  const persistNewJobs = useCallback(
    async (incoming: JobRecord[]) => {
      if (!user || incoming.length === 0) return;
      try {
        await saveJobsBatch(user.uid, incoming, savedJobIdsRef.current);
        for (const job of incoming) {
          savedJobIdsRef.current.add(toSafeFirestoreId(job.id, 'job'));
        }
      } catch (err) {
        console.warn('Could not persist jobs to Firestore:', err instanceof Error ? err.message : err);
      }
    },
    [user]
  );

  const handleHunt = useCallback(async () => {
    if (hunting) return;
    if (!user) {
      setHuntError('Sign in with Google first to hunt and save screened jobs.');
      return;
    }
    setHunting(true);
    setHuntError(null);
    try {
      const res = await apiFetch('/api/hunt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          greenhouseSlugs,
          leverSlugs,
          ashbySlugs,
          query: searchQuery.trim() || undefined,
          category,
          regionFocus,
        }),
      });
      const data = (await res.json()) as HuntResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Hunt failed. Please check server logs and try again.');
      }
      const nextJobs = Array.isArray(data.jobs) ? data.jobs : [];
      setJobs(nextJobs);
      setSummary(data.summary ?? null);
      void persistNewJobs(nextJobs);
    } catch (err) {
      setHuntError(
        err instanceof Error ? err.message : 'Unable to fetch and screen live jobs.'
      );
    } finally {
      setHunting(false);
    }
  }, [
    hunting,
    user,
    greenhouseSlugs,
    leverSlugs,
    ashbySlugs,
    searchQuery,
    category,
    regionFocus,
    persistNewJobs,
  ]);

  const handleMergeJobs = useCallback(
    (incoming: JobRecord[]) => {
      if (incoming.length === 0) return;
      setJobs((prev) => {
        const map = new Map<string, JobRecord>();
        for (const j of incoming) map.set(j.id, j);
        for (const j of prev) {
          if (!map.has(j.id)) map.set(j.id, j);
        }
        return Array.from(map.values());
      });
      void persistNewJobs(incoming);
    },
    [persistNewJobs]
  );

  const handleJobAdded = useCallback(
    (job: JobRecord) => {
      handleMergeJobs([job]);
    },
    [handleMergeJobs]
  );

  const handlePreparePackForJob = useCallback((job: JobRecord) => {
    setExternalJobRequest({ job, requestId: Date.now() });
    if (window.innerWidth < 1024) {
      document.getElementById('telegram-simulator')?.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);

  const verifiedJobCount = useMemo(
    () =>
      jobs.filter(
        (job) =>
          job.active && job.is_safe && job.verification_status !== 'unverified_flagged'
      ).length,
    [jobs]
  );

  return (
    <div className="min-h-screen bg-[#0b1120] text-slate-100">
      {/* Top Navigation Bar (Clean 3-Zone Contract) */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#0b1120]/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6">
          {/* Zone 1: Single wordmark */}
          <a
            href="#job-pool"
            className="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
          >
            <ScoutLogo className="h-7 w-7" />
            Scout
          </a>

          {/* Zone 2: Concise single-line text links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-400">
            <a
              href="#job-pool"
              className="transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
            >
              Job Pool
            </a>
            <a
              href="#telegram-simulator"
              className="transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
            >
              Bot Simulator
            </a>
            <button
              type="button"
              onClick={() => setTrackerOpen(true)}
              className="transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
            >
              Tracker
            </button>
            <button
              type="button"
              onClick={() => setWebhookOpen(true)}
              className="transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
            >
              Extension
            </button>
            <button
              type="button"
              onClick={() => setPrivacyOpen(true)}
              className="transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
            >
              Privacy
            </button>
          </nav>

          {/* Zone 3: Auth & Primary Action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTrackerOpen(true)}
              className="rounded-lg border border-slate-800 px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 md:hidden whitespace-nowrap shrink-0"
            >
              Tracker
            </button>
            <button
              type="button"
              onClick={() => setWebhookOpen(true)}
              className="rounded-lg border border-slate-800 px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 md:hidden whitespace-nowrap shrink-0"
            >
              Bot &amp; Ext
            </button>

            {user ? (
              <div className="hidden sm:inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5">
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Account'}
                    className="h-5 w-5 rounded-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : null}
                <span className="max-w-[120px] truncate text-xs text-slate-200">
                  {user.displayName || user.email}
                </span>
                <button
                  type="button"
                  onClick={() => void signOutUser()}
                  title="Sign out"
                  aria-label="Sign out"
                  className="text-slate-400 hover:text-slate-100 transition-colors"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void signInWithGoogle()}
                disabled={!authReady || signingIn}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-100 transition-colors hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <LogIn className="h-3.5 w-3.5" />
                {signingIn ? 'Signing in...' : 'Sign in'}
              </button>
            )}

            <button
              type="button"
              onClick={handleHunt}
              disabled={hunting}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {hunting ? 'Hunting...' : 'Hunt Live Jobs'}
            </button>
          </div>
        </div>
      </header>

      {authError && (
        <div className="mx-auto max-w-[1440px] px-4 pt-3 sm:px-6">
          <div
            role="alert"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-200"
          >
            {authError}
          </div>
        </div>
      )}

      {/* Main Two-Column Split Workspace */}
      <main className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">
        <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <JobPoolPanel
              jobs={jobs}
              summary={summary}
              hunting={hunting}
              huntError={huntError}
              greenhouseSlugs={greenhouseSlugs}
              leverSlugs={leverSlugs}
              ashbySlugs={ashbySlugs}
              searchQuery={searchQuery}
              category={category}
              regionFocus={regionFocus}
              onChangeGreenhouse={setGreenhouseSlugs}
              onChangeLever={setLeverSlugs}
              onChangeAshby={setAshbySlugs}
              onChangeSearchQuery={setSearchQuery}
              onChangeCategory={setCategory}
              onChangeRegionFocus={setRegionFocus}
              onHunt={handleHunt}
              onJobAdded={handleJobAdded}
              onJobsMerged={handleMergeJobs}
              onPreparePackForJob={handlePreparePackForJob}
            />
          </div>

          <div className="lg:col-span-5">
            <TelegramSimulator
              verifiedJobCount={verifiedJobCount}
              onRequestHunt={handleHunt}
              externalJobRequest={externalJobRequest}
              clearCvSignal={clearCvSignal}
              clearAllSignal={clearAllSignal}
            />
          </div>
        </div>
      </main>

      <footer className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 px-4 py-3 text-[11px] text-slate-500 sm:px-6">
        <span>Scout never auto-submits applications — always review AI-drafted materials before applying.</span>
        <button
          type="button"
          onClick={() => setPrivacyOpen(true)}
          className="font-medium text-slate-400 transition-colors hover:text-slate-100"
        >
          Privacy &amp; Data Controls
        </button>
      </footer>

      <ApplicationTrackerModal
        open={trackerOpen}
        onClose={() => setTrackerOpen(false)}
      />

      <WebhookModal
        open={webhookOpen}
        onClose={() => setWebhookOpen(false)}
        telegramConfigured={telegramConfigured}
      />

      <PrivacyControlsModal
        open={privacyOpen}
        onClose={() => setPrivacyOpen(false)}
        onCvDeleted={() => setClearCvSignal((n) => n + 1)}
        onAllDataDeleted={() => {
          savedJobIdsRef.current = new Set();
          setJobs([]);
          setSummary(null);
          setClearAllSignal((n) => n + 1);
        }}
      />
    </div>
  );
}
