import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { ScoutLogo } from './components/ScoutLogo.tsx';
import { TelegramSimulator } from './components/TelegramSimulator.tsx';
import { WebhookModal } from './components/WebhookModal.tsx';

export default function App() {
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
  const [externalJobRequest, setExternalJobRequest] = useState<{
    job: JobRecord;
    requestId: number;
  } | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/jobs');
        if (!res.ok) return;
        const data = (await res.json()) as JobsPoolResponse;
        if (!active) return;
        setJobs(Array.isArray(data.jobs) ? data.jobs : []);
        setSummary(data.summary ?? null);
        setTelegramConfigured(Boolean(data.telegramConfigured));
      } catch {
        // Initial load stays empty until user runs a hunt
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleHunt = useCallback(async () => {
    if (hunting) return;
    setHunting(true);
    setHuntError(null);
    try {
      const res = await fetch('/api/hunt', {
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
      setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      setSummary(data.summary ?? null);
    } catch (err) {
      setHuntError(
        err instanceof Error ? err.message : 'Unable to fetch and screen live jobs.'
      );
    } finally {
      setHunting(false);
    }
  }, [hunting, greenhouseSlugs, leverSlugs, ashbySlugs, searchQuery, category, regionFocus]);

  const handleMergeJobs = useCallback((incoming: JobRecord[]) => {
    if (incoming.length === 0) return;
    setJobs((prev) => {
      const map = new Map<string, JobRecord>();
      for (const j of incoming) map.set(j.id, j);
      for (const j of prev) {
        if (!map.has(j.id)) map.set(j.id, j);
      }
      return Array.from(map.values());
    });
  }, []);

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
    () => jobs.filter((job) => job.active && job.is_safe).length,
    [jobs]
  );

  return (
    <div className="min-h-screen bg-[#0b1120] text-slate-100">
      {/* Top Navigation Bar (Clean 3-Zone Contract) */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#0b1120]/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6">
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
              Webhook &amp; Extension
            </button>
          </nav>

          {/* Zone 3: Single primary action (plus mobile modal triggers) */}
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
            />
          </div>
        </div>
      </main>

      <ApplicationTrackerModal
        open={trackerOpen}
        onClose={() => setTrackerOpen(false)}
      />

      <WebhookModal
        open={webhookOpen}
        onClose={() => setWebhookOpen(false)}
        telegramConfigured={telegramConfigured}
      />
    </div>
  );
}
