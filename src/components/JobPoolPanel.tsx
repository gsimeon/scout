import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  Link2,
  Loader2,
  MapPin,
  Radar,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  EligibilityScope,
  HuntSummary,
  JobCategory,
  JobRecord,
  ManualJobResponse,
  RegionFocus,
  WebSearchCitation,
  WebSearchResponse,
  WorkMode,
} from '../../shared/types.ts';
import { apiFetch } from '../lib/apiClient.ts';

interface JobPoolPanelProps {
  jobs: JobRecord[];
  summary: HuntSummary | null;
  hunting: boolean;
  huntError: string | null;
  greenhouseSlugs: string;
  leverSlugs: string;
  ashbySlugs: string;
  searchQuery: string;
  category: JobCategory;
  regionFocus: RegionFocus;
  onChangeGreenhouse: (value: string) => void;
  onChangeLever: (value: string) => void;
  onChangeAshby: (value: string) => void;
  onChangeSearchQuery: (value: string) => void;
  onChangeCategory: (value: JobCategory) => void;
  onChangeRegionFocus: (value: RegionFocus) => void;
  onHunt: () => void;
  onJobAdded: (job: JobRecord) => void;
  onJobsMerged: (newJobs: JobRecord[]) => void;
  onPreparePackForJob: (job: JobRecord) => void;
}

type FilterMode = 'all' | 'safe' | 'flagged' | 'global_africa';
type DrawerMode = 'none' | 'manual' | 'ats';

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

const REGION_OPTIONS: Array<{ value: RegionFocus; label: string }> = [
  { value: 'nigeria_west_africa', label: 'Nigeria / West Africa' },
  { value: 'all_africa', label: 'All Africa' },
  { value: 'africa_friendly_remote', label: 'Africa-Friendly Remote' },
  { value: 'worldwide', label: 'Worldwide' },
];

const CATEGORY_OPTIONS: Array<{ value: JobCategory; label: string }> = [
  { value: 'all', label: 'All Roles' },
  { value: 'software-dev', label: 'Software Dev' },
  { value: 'design', label: 'Design' },
  { value: 'writing', label: 'Writing / Content' },
  { value: 'customer-support', label: 'Customer Support' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'sales', label: 'Sales' },
  { value: 'product', label: 'Product' },
  { value: 'data', label: 'Data / Analytics' },
  { value: 'ops', label: 'DevOps / Ops' },
];

function getSafeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function formatScreenedDate(iso: string | undefined | null): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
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
  searchQuery,
  category,
  regionFocus,
  onChangeGreenhouse,
  onChangeLever,
  onChangeAshby,
  onChangeSearchQuery,
  onChangeCategory,
  onChangeRegionFocus,
  onHunt,
  onJobAdded,
  onJobsMerged,
  onPreparePackForJob,
}: JobPoolPanelProps) {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [localFilterQuery, setLocalFilterQuery] = useState('');
  const [drawer, setDrawer] = useState<DrawerMode>('none');

  // Manual URL / Description form state
  const [manualUrl, setManualUrl] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualCompany, setManualCompany] = useState('');
  const [manualLocation, setManualLocation] = useState('');
  const [manualDescription, setManualDescription] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualFeedback, setManualFeedback] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Gemini Web Search Grounding state
  const [webSearching, setWebSearching] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);
  const [webCitations, setWebCitations] = useState<WebSearchCitation[]>([]);
  const [webNote, setWebNote] = useState<string | null>(null);

  const counts = useMemo(() => {
    let safe = 0;
    let flagged = 0;
    let globalAfrica = 0;
    for (const job of jobs) {
      if (!job.is_safe || job.eligibility_scope === 'restricted_remote') {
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
    const q = localFilterQuery.trim().toLowerCase();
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
  }, [jobs, filter, localFilterQuery]);

  const handleManualSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (manualBusy) return;
    setManualBusy(true);
    setManualFeedback(null);
    try {
      const res = await apiFetch('/api/hunt/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: manualUrl.trim() || undefined,
          title: manualTitle.trim() || undefined,
          company: manualCompany.trim() || undefined,
          location: manualLocation.trim() || undefined,
          description: manualDescription.trim() || undefined,
        }),
      });
      const data = (await res.json()) as ManualJobResponse & { error?: string };
      if (!res.ok || !data.job) {
        throw new Error(data.error || 'Could not screen that job listing.');
      }
      onJobAdded(data.job);
      setManualUrl('');
      setManualTitle('');
      setManualCompany('');
      setManualLocation('');
      setManualDescription('');
      setManualFeedback({
        tone: 'ok',
        text: `Added & screened "${data.job.title}" (${data.job.company}).${data.warning ? ` Note: ${data.warning}` : ' Ready to Prepare Pack.'}`,
      });
    } catch (err) {
      setManualFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Unable to add job listing.',
      });
    } finally {
      setManualBusy(false);
    }
  };

  const handleWebSearch = async () => {
    const q = searchQuery.trim();
    if (!q || q.length < 2) {
      setWebError('Enter a role or keyword above (e.g. "React developer" or "Copywriter") before running Web Search.');
      return;
    }
    if (webSearching) return;
    setWebSearching(true);
    setWebError(null);
    setWebNote(null);
    try {
      const res = await apiFetch('/api/hunt/web-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: q,
          regionFocus,
          category,
        }),
      });
      const data = (await res.json()) as WebSearchResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Web job search failed.');
      }
      if (Array.isArray(data.jobs) && data.jobs.length > 0) {
        onJobsMerged(data.jobs);
      }
      setWebCitations(Array.isArray(data.sources) ? data.sources : []);
      setWebNote(
        data.note ||
          `Added ${data.addedCount} web-discovered role${data.addedCount === 1 ? '' : 's'} for "${data.query}".`
      );
    } catch (err) {
      setWebError(err instanceof Error ? err.message : 'Unable to run web search right now.');
    } finally {
      setWebSearching(false);
    }
  };

  return (
    <section
      id="job-pool"
      className="flex flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-[#111827] lg:h-[calc(100vh-104px)] lg:min-h-[680px]"
    >
      {/* Top Engine Controls */}
      <div className="space-y-3 border-b border-slate-800/90 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-slate-100">
              Scout Engine &amp; Verified Job Pool
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              Search 8 live sources, add any external job URL, or run Nigeria/Africa web search.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleWebSearch}
              disabled={webSearching || hunting}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-200 transition-colors hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
            >
              {webSearching ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Searching Web...
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  Search Web
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onHunt}
              disabled={hunting || webSearching}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
            >
              {hunting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Hunting...
                </>
              ) : (
                <>
                  <Radar className="h-3.5 w-3.5" />
                  Hunt Live Jobs
                </>
              )}
            </button>
          </div>
        </div>

        {/* Keyword + Region + Category Row */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
          <div className="relative sm:col-span-5">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onChangeSearchQuery(e.target.value)}
              placeholder="Role or keyword (e.g. React, Copywriter)"
              aria-label="Search role or keyword"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/75 py-2 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
            />
          </div>
          <div className="sm:col-span-4">
            <select
              value={regionFocus}
              onChange={(e) => onChangeRegionFocus(e.target.value as RegionFocus)}
              aria-label="Region focus"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/75 px-2.5 py-2 text-xs text-slate-100 focus:border-emerald-500/70 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
            >
              {REGION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-3">
            <select
              value={category}
              onChange={(e) => onChangeCategory(e.target.value as JobCategory)}
              aria-label="Job category"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/75 px-2.5 py-2 text-xs text-slate-100 focus:border-emerald-500/70 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
            >
              {CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Toggle Buttons for Manual Job URL & ATS Boards */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setDrawer((prev) => (prev === 'manual' ? 'none' : 'manual'))}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              drawer === 'manual'
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-800 bg-slate-950/50 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Link2 className="h-3 w-3" />
            Paste Job URL / Text
            {drawer === 'manual' ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setDrawer((prev) => (prev === 'ats' ? 'none' : 'ats'))}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              drawer === 'ats'
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-800 bg-slate-950/50 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Globe className="h-3 w-3" />
            Custom ATS Boards
            {drawer === 'ats' ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
        </div>

        {/* Manual Job URL / Description Drawer */}
        {drawer === 'manual' && (
          <form
            onSubmit={handleManualSubmit}
            className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-3"
          >
            <p className="text-[11px] text-slate-400">
              Paste any listing from <span className="text-slate-200">Jobberman, MyJobMag, LinkedIn, HotNigerianJobs</span>, or a company career page. If the site blocks automated reading, paste the description text below.
            </p>
            <input
              type="url"
              value={manualUrl}
              onChange={(e) => setManualUrl(e.target.value)}
              placeholder="Job posting URL (https://...)"
              className="w-full rounded-md border border-slate-800 bg-[#0f172a] px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none"
            />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="text"
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
                placeholder="Role title (optional)"
                className="rounded-md border border-slate-800 bg-[#0f172a] px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none"
              />
              <input
                type="text"
                value={manualCompany}
                onChange={(e) => setManualCompany(e.target.value)}
                placeholder="Company (optional)"
                className="rounded-md border border-slate-800 bg-[#0f172a] px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none"
              />
              <input
                type="text"
                value={manualLocation}
                onChange={(e) => setManualLocation(e.target.value)}
                placeholder="Location (e.g. Lagos / Remote)"
                className="rounded-md border border-slate-800 bg-[#0f172a] px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none"
              />
            </div>
            <textarea
              value={manualDescription}
              onChange={(e) => setManualDescription(e.target.value)}
              rows={3}
              placeholder="Paste job description text here (optional if URL is readable)"
              className="w-full resize-y rounded-md border border-slate-800 bg-[#0f172a] px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="submit"
                disabled={manualBusy || (!manualUrl.trim() && manualDescription.trim().length < 40)}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {manualBusy ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Screening...
                  </>
                ) : (
                  'Screen & Add Job'
                )}
              </button>
              {manualFeedback && (
                <span
                  className={`text-[11px] ${
                    manualFeedback.tone === 'ok' ? 'text-emerald-300' : 'text-red-300'
                  }`}
                >
                  {manualFeedback.text}
                </span>
              )}
            </div>
          </form>
        )}

        {/* Custom ATS Boards Drawer */}
        {drawer === 'ats' && (
          <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor="greenhouse-slugs"
                className="mb-1 block text-[11px] font-medium text-slate-400"
              >
                Greenhouse (slug or URL)
              </label>
              <input
                id="greenhouse-slugs"
                type="text"
                value={greenhouseSlugs}
                onChange={(e) => onChangeGreenhouse(e.target.value)}
                placeholder="monzo,stripe"
                className="w-full rounded-md border border-slate-800 bg-[#0f172a] px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/70 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="lever-slugs"
                className="mb-1 block text-[11px] font-medium text-slate-400"
              >
                Lever (slug or URL)
              </label>
              <input
                id="lever-slugs"
                type="text"
                value={leverSlugs}
                onChange={(e) => onChangeLever(e.target.value)}
                placeholder="unlimit"
                className="w-full rounded-md border border-slate-800 bg-[#0f172a] px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/70 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="ashby-slugs"
                className="mb-1 block text-[11px] font-medium text-slate-400"
              >
                Ashby (slug or URL)
              </label>
              <input
                id="ashby-slugs"
                type="text"
                value={ashbySlugs}
                onChange={(e) => onChangeAshby(e.target.value)}
                placeholder="linear"
                className="w-full rounded-md border border-slate-800 bg-[#0f172a] px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/70 focus:outline-none"
              />
            </div>
          </div>
        )}

        {/* Summary Counters Row */}
        <div className="grid grid-cols-3 divide-x divide-slate-800/90 rounded-lg border border-slate-800/90 bg-slate-950/45">
          <div className="px-4 py-2.5">
            <p className="text-[11px] text-slate-400">Total Fetched</p>
            <p className="mt-0.5 font-mono text-lg font-semibold text-slate-100 tabular-nums">
              {counts.totalFetched}
            </p>
          </div>
          <div className="px-4 py-2.5">
            <p className="text-[11px] text-slate-400">Safe &amp; Screened</p>
            <p className="mt-0.5 font-mono text-lg font-semibold text-emerald-400 tabular-nums">
              {counts.safeVerified}
            </p>
          </div>
          <div className="px-4 py-2.5">
            <p className="text-[11px] text-slate-400">Flagged / Restricted</p>
            <p className="mt-0.5 font-mono text-lg font-semibold text-amber-400 tabular-nums">
              {counts.flaggedOrRestricted}
            </p>
          </div>
        </div>
        <p className="text-[11px] text-slate-500">
          AI-Screened indicates automated risk screening only, not independent employer verification. Always confirm the official company domain before sharing sensitive documents.
        </p>

        {/* Source Feedback Line */}
        {summary?.sources && summary.sources.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-400">
            <span className="text-slate-500">Sources:</span>
            {summary.sources.map((src) => (
              <span key={src.source} className="inline-flex items-center gap-0.5 whitespace-nowrap">
                <span className={src.ok ? 'text-slate-300' : 'text-amber-400'}>
                  {src.label}
                </span>
                <span className="font-mono text-slate-500 tabular-nums">({src.fetched})</span>
              </span>
            ))}
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="tabular-nums">{summary.newScreened} newly screened</span>
          </div>
        )}

        {/* Grounded Web Search Feedback & Citation Links */}
        {(webNote || webError) && (
          <div
            role={webError ? 'alert' : 'status'}
            className={`space-y-1.5 rounded-lg border px-3 py-2 text-xs ${
              webError
                ? 'border-red-500/30 bg-red-500/10 text-red-200'
                : 'border-sky-500/30 bg-sky-500/10 text-sky-100'
            }`}
          >
            <p>{webError || webNote}</p>
            {webCitations.length > 0 && !webError && (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-sky-300/80">Grounded sources:</span>
                {webCitations.slice(0, 5).map((cit) => {
                  const href = getSafeHref(cit.url);
                  if (!href) return null;
                  let label = cit.title || '';
                  if (!label) {
                    try {
                      label = new URL(href).hostname.replace(/^www\./, '');
                    } catch {
                      label = 'Source';
                    }
                  }
                  return (
                    <a
                      key={href}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded bg-slate-900/70 px-1.5 py-0.5 text-sky-300 hover:text-sky-100"
                    >
                      <span className="max-w-[160px] truncate">{label}</span>
                      <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                    </a>
                  );
                })}
              </div>
            )}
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

        {/* Filter Bar + Local Filter */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-950/70 p-1">
            {(
              [
                { id: 'all', label: `All (${jobs.length})` },
                { id: 'safe', label: `Safe (${counts.safeVerified})` },
                { id: 'flagged', label: `Flagged (${counts.flaggedOrRestricted})` },
                { id: 'global_africa', label: `Global / Africa (${counts.globalAfrica})` },
              ] as Array<{ id: FilterMode; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  filter === tab.id
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[150px] flex-1 sm:max-w-[200px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={localFilterQuery}
              onChange={(e) => setLocalFilterQuery(e.target.value)}
              placeholder="Filter loaded list"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/70 py-1 pl-7 pr-2.5 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/70 focus:outline-none"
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
          <div className="flex h-full min-h-[240px] flex-col items-center justify-center px-6 py-10 text-center">
            <Radar className="mb-3 h-8 w-8 text-slate-600" />
            <h2 className="text-sm font-semibold text-slate-200">
              {jobs.length === 0 ? 'No jobs screened yet' : 'No jobs match this filter'}
            </h2>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-400">
              {jobs.length === 0
                ? 'Type a role and pick Nigeria / Africa above, then click "Hunt Live Jobs", "Search Web", or paste any job URL.'
                : 'Try switching tabs or clearing your filter text to view the rest of the pool.'}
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
              const isIncompleteScreening =
                job.verification_status === 'unverified_flagged' &&
                /incomplete|unavailable|not screened|manual review/i.test(job.scam_reason ?? '');
              const isUnverified = isIncompleteScreening;
              const isFlagged = (!job.is_safe || job.verification_status === 'unverified_flagged') && !isUnverified;
              const isBlocked = isUnverified || isFlagged;
              const isServerVerified = !isBlocked && job.verification_status === 'verified';
              const isRestricted =
                !isBlocked && job.eligibility_scope === 'restricted_remote';
              const checkedLabel = formatScreenedDate(job.screenedAt);

              return (
                <li
                  key={job.id}
                  className="px-5 py-4 transition-colors hover:bg-slate-800/30"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h3 className="text-sm font-semibold text-slate-100">{job.title}</h3>
                        <span
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                            isFlagged
                              ? 'bg-red-500/15 text-red-300'
                              : isUnverified
                                ? 'bg-slate-700/50 text-slate-200'
                                : isRestricted
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : isServerVerified
                                    ? 'bg-emerald-500/20 text-emerald-200'
                                    : 'bg-sky-500/15 text-sky-300'
                          }`}
                        >
                          {isFlagged ? (
                            <>
                              <ShieldAlert className="h-3 w-3" />
                              Flagged
                            </>
                          ) : isUnverified ? (
                            <>
                              <AlertTriangle className="h-3 w-3" />
                              Unverified
                            </>
                          ) : isRestricted ? (
                            <>
                              <AlertTriangle className="h-3 w-3" />
                              Restricted Remote
                            </>
                          ) : isServerVerified ? (
                            <>
                              <ShieldCheck className="h-3 w-3" />
                              Verified
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="h-3 w-3" />
                              AI-Screened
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
                          {job.source.replace('_', ' ')}
                        </span>
                        {checkedLabel && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[11px] text-slate-500">
                              Checked {checkedLabel}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {!isBlocked && (
                        <button
                          type="button"
                          onClick={() => onPreparePackForJob(job)}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/25 whitespace-nowrap"
                        >
                          Prepare Pack
                        </button>
                      )}
                      {safeHref && (
                        <a
                          href={safeHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-slate-800 px-2.5 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100 whitespace-nowrap"
                        >
                          Open
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-slate-300/95">
                    {job.clean_summary}
                  </p>

                  {isBlocked && job.scam_reason && (
                    <p
                      className={`mt-2 rounded-md border px-2.5 py-1.5 text-xs ${
                        isUnverified
                          ? 'border-slate-700 bg-slate-800/60 text-slate-200'
                          : 'border-red-500/20 bg-red-500/10 text-red-200'
                      }`}
                    >
                      <span
                        className={`font-medium ${
                          isUnverified ? 'text-slate-100' : 'text-red-300'
                        }`}
                      >
                        {isUnverified ? 'Screening notice:' : 'Scam Shield note:'}
                      </span>{' '}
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
