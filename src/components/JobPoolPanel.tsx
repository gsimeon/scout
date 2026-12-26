import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Globe,
  Loader2,
  MapPin,
  Radar,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { EligibilityScope, HuntSummary, JobRecord, WorkMode } from '../../shared/types.ts';

interface JobPoolPanelProps {
  jobs: JobRecord[];
  summary: HuntSummary | null;
  hunting: boolean;
  huntError: string | null;
  greenhouseSlugs: string;
  leverSlugs: string;
  ashbySlugs: string;
  onChangeGreenhouse: (value: string) => void;
  onChangeLever: (value: string) => void;
  onChangeAshby: (value: string) => void;
  onHunt: () => void;
}

type FilterMode = 'all' | 'safe' | 'flagged' | 'global_africa';

const ELIGIBILITY_LABEL: Record<EligibilityScope, string> = {
  global_remote: 'Global Remote',
  africa_friendly: 'Africa Friendly',
  restricted_remote: 'Restricted Remote',
  local: 'Local',
};

const WORK_MODE_LABEL: Record<WorkMode, string> = {
  remote: 'Remote',
  hybrid: 'Hybrid',
  onsite: 'Onsite',
};

function getSafeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function JobPoolPanel({
  jobs,
  summary,
  hunting,
  huntError,
  greenhouseSlugs,
  leverSlugs,
  ashbySlugs,
  onChangeGreenhouse,
  onChangeLever,
  onChangeAshby,
  onHunt,
}: JobPoolPanelProps) {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');

  const counts = useMemo(() => {
    let safe = 0;
    let flagged = 0;
    let globalAfrica = 0;
    for (const job of jobs) {
      if (!job.is_safe) {
        flagged++;
      } else if (job.eligibility_scope === 'restricted_remote') {
        flagged++;
      } else {
        safe++;
      }
      if (
        job.is_safe &&
        (job.eligibility_scope === 'global_remote' || job.eligibility_scope === 'africa_friendly')
      ) {
        globalAfrica++;
      }
    }
    return {
      totalFetched: summary?.totalFetched ?? jobs.length,
      safeVerified: safe,
      flaggedOrRestricted: flagged,
      globalAfrica,
    };
  }, [jobs, summary]);

  const filteredJobs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return jobs.filter((job) => {
      if (filter === 'safe' && (!job.is_safe || job.eligibility_scope === 'restricted_remote')) {
        return false;
      }
      if (filter === 'flagged' && job.is_safe && job.eligibility_scope !== 'restricted_remote') {
        return false;
      }
      if (
        filter === 'global_africa' &&
        (!job.is_safe ||
          (job.eligibility_scope !== 'global_remote' &&
            job.eligibility_scope !== 'africa_friendly'))
      ) {
        return false;
      }
      if (!q) return true;
      return (
        job.title.toLowerCase().includes(q) ||
        job.company.toLowerCase().includes(q) ||
        job.location.toLowerCase().includes(q) ||
        job.clean_summary.toLowerCase().includes(q) ||
        job.source.toLowerCase().includes(q)
      );
    });
  }, [jobs, filter, query]);

  return (
    <section
      id="job-pool"
      className="flex flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-[#111827] lg:h-[calc(100vh-104px)] lg:min-h-[680px]"
    >
      {/* Top Engine Controls */}
      <div className="space-y-4 border-b border-slate-800/90 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-slate-100">
              Scout Engine &amp; Verified Job Pool
            </h1>
            <p className="mt-0.5 text-sm text-slate-400">
              Pull live listings from public boards, then screen for scams and location eligibility.
            </p>
          </div>
          <button
            type="button"
            onClick={onHunt}
            disabled={hunting}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
          >
            {hunting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Hunting &amp; Screening...
              </>
            ) : (
              <>
                <Radar className="h-4 w-4" />
                Hunt Live Jobs Now
              </>
            )}
          </button>
        </div>

        {/* Editable Source Slugs */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label
              htmlFor="greenhouse-slugs"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Greenhouse Slugs
            </label>
            <input
              id="greenhouse-slugs"
              type="text"
              value={greenhouseSlugs}
              onChange={(e) => onChangeGreenhouse(e.target.value)}
              placeholder="paystack,flutterwave,monzo"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/70 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
            />
          </div>
          <div>
            <label
              htmlFor="lever-slugs"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Lever Slugs
            </label>
            <input
              id="lever-slugs"
              type="text"
              value={leverSlugs}
              onChange={(e) => onChangeLever(e.target.value)}
              placeholder="unlimit"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/70 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
            />
          </div>
          <div>
            <label
              htmlFor="ashby-slugs"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Ashby Slugs
            </label>
            <input
              id="ashby-slugs"
              type="text"
              value={ashbySlugs}
              onChange={(e) => onChangeAshby(e.target.value)}
              placeholder="linear"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/70 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
            />
          </div>
        </div>

        {/* Summary Counters Row */}
        <div className="grid grid-cols-3 divide-x divide-slate-800/90 rounded-lg border border-slate-800/90 bg-slate-950/45">
          <div className="px-4 py-3">
            <p className="text-xs text-slate-400">Total Fetched</p>
            <p className="mt-1 font-mono text-xl font-semibold text-slate-100 tabular-nums">
              {counts.totalFetched}
            </p>
          </div>
          <div className="px-4 py-3">
            <p className="text-xs text-slate-400">Safe &amp; Verified</p>
            <p className="mt-1 font-mono text-xl font-semibold text-emerald-400 tabular-nums">
              {counts.safeVerified}
            </p>
          </div>
          <div className="px-4 py-3">
            <p className="text-xs text-slate-400">Scam / Restricted</p>
            <p className="mt-1 font-mono text-xl font-semibold text-amber-400 tabular-nums">
              {counts.flaggedOrRestricted}
            </p>
          </div>
        </div>

        {/* Source Feedback Line */}
        {summary?.sources && summary.sources.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
            <span className="text-slate-500">Last run:</span>
            {summary.sources.map((src) => (
              <span key={src.source} className="inline-flex items-center gap-1 whitespace-nowrap">
                <span className={src.ok ? 'text-slate-300' : 'text-amber-400'}>
                  {src.label}
                </span>
                <span className="font-mono text-slate-500 tabular-nums">({src.fetched})</span>
              </span>
            ))}
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-slate-400 tabular-nums">
              {summary.newScreened} newly screened
            </span>
          </div>
        )}

        {huntError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
            <span>{huntError}</span>
          </div>
        )}

        {/* Filter Bar + Search */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-950/70 p-1">
            {(
              [
                { id: 'all', label: `All (${jobs.length})` },
                { id: 'safe', label: `Verified (${counts.safeVerified})` },
                { id: 'flagged', label: `Flagged (${counts.flaggedOrRestricted})` },
                { id: 'global_africa', label: `Global / Africa (${counts.globalAfrica})` },
              ] as Array<{ id: FilterMode; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  filter === tab.id
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[180px] flex-1 sm:max-w-[230px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter role or company"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/70 py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Scrollable Job List */}
      <div className="flex-1 overflow-y-auto">
        {hunting && jobs.length === 0 ? (
          <div className="divide-y divide-slate-800/70">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="space-y-2.5 px-5 py-4 animate-pulse">
                <div className="flex items-center justify-between gap-4">
                  <div className="h-4 w-56 rounded bg-slate-800" />
                  <div className="h-4 w-20 rounded bg-slate-800" />
                </div>
                <div className="h-3 w-72 rounded bg-slate-800/70" />
                <div className="h-3 w-full rounded bg-slate-800/50" />
                <div className="h-3 w-4/5 rounded bg-slate-800/50" />
              </div>
            ))}
          </div>
        ) : filteredJobs.length === 0 ? (
          <div className="flex h-full min-h-[260px] flex-col items-center justify-center px-6 py-12 text-center">
            <Radar className="mb-3 h-8 w-8 text-slate-600" />
            <h2 className="text-sm font-semibold text-slate-200">
              {jobs.length === 0 ? 'No jobs screened yet' : 'No jobs match this filter'}
            </h2>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-400">
              {jobs.length === 0
                ? 'Click "Hunt Live Jobs Now" to fetch from Greenhouse, Lever, Ashby, Remotive, and WeWorkRemotely, then run the Scam Shield and eligibility check.'
                : 'Try switching tabs or clearing your search query to view the rest of the pool.'}
            </p>
            {jobs.length === 0 && (
              <button
                type="button"
                onClick={onHunt}
                disabled={hunting}
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-60"
              >
                <Radar className="h-3.5 w-3.5" />
                Run First Hunt
              </button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-slate-800/75">
            {filteredJobs.map((job) => {
              const safeHref = getSafeHref(job.url);
              const isScam = !job.is_safe;
              const isRestricted = job.is_safe && job.eligibility_scope === 'restricted_remote';

              return (
                <li
                  key={job.id}
                  className="px-5 py-4 transition-colors hover:bg-slate-800/30"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <h3 className="text-sm font-semibold text-slate-100">{job.title}</h3>
                        <span
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                            isScam
                              ? 'bg-red-500/15 text-red-300'
                              : isRestricted
                                ? 'bg-amber-500/15 text-amber-300'
                                : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {isScam ? (
                            <>
                              <ShieldAlert className="h-3 w-3" />
                              Flagged
                            </>
                          ) : isRestricted ? (
                            <>
                              <AlertTriangle className="h-3 w-3" />
                              Restricted Remote
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="h-3 w-3" />
                              Verified Safe
                            </>
                          )}
                        </span>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                        <span className="font-medium text-slate-200">{job.company}</span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1">
                          <Globe className="h-3 w-3 text-slate-500" />
                          {WORK_MODE_LABEL[job.work_mode]}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{ELIGIBILITY_LABEL[job.eligibility_scope]}</span>
                        {(job.location_zone || job.location) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="h-3 w-3 text-slate-500" />
                              {job.location_zone || job.location}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[11px] uppercase text-slate-500">
                          {job.source}
                        </span>
                      </div>
                    </div>

                    {safeHref && (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-800 px-2.5 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100 whitespace-nowrap"
                      >
                        Open
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-slate-300/95">
                    {job.clean_summary}
                  </p>

                  {isScam && job.scam_reason && (
                    <p className="mt-2 rounded-md border border-red-500/20 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-200">
                      <span className="font-medium text-red-300">Scam Shield note:</span>{' '}
                      {job.scam_reason}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
