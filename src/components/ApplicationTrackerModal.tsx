import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  RefreshCw,
  X,
} from 'lucide-react';

interface TrackerPackEntry {
  id?: string;
  jobId?: string;
  source?: 'telegram' | 'web' | 'extension';
  status?: 'ready' | 'applied';
  appliedAt?: string;
  jobTitle: string;
  company: string;
  jobUrl: string;
  createdAt: string;
}

interface ApplicationTrackerModalProps {
  open: boolean;
  onClose: () => void;
}

type TrackerFilter = 'all' | 'ready' | 'applied';

function formatDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function getSafeExternalUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function ApplicationTrackerModal({ open, onClose }: ApplicationTrackerModalProps) {
  const [packs, setPacks] = useState<TrackerPackEntry[]>([]);
  const [filter, setFilter] = useState<TrackerFilter>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const loadPacks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/packs');
      const data = (await res.json()) as { queue?: TrackerPackEntry[]; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Unable to load prepared applications.');
      }
      setPacks(Array.isArray(data.queue) ? data.queue : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load application tracker.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadPacks();
  }, [open, loadPacks]);

  const counts = useMemo(() => {
    let ready = 0;
    let applied = 0;
    for (const p of packs) {
      if (p.status === 'applied') applied++;
      else ready++;
    }
    return { all: packs.length, ready, applied };
  }, [packs]);

  const visiblePacks = useMemo(() => {
    if (filter === 'ready') return packs.filter((p) => p.status !== 'applied');
    if (filter === 'applied') return packs.filter((p) => p.status === 'applied');
    return packs;
  }, [packs, filter]);

  const handleMarkApplied = async (entry: TrackerPackEntry) => {
    if (!entry.id || entry.status === 'applied') return;
    setUpdatingId(entry.id);
    setError(null);
    try {
      const res = await fetch('/api/packs/mark-applied', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packId: entry.id }),
      });
      const data = (await res.json()) as { pack?: TrackerPackEntry; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Unable to mark application as applied.');
      }
      const updated = data.pack;
      setPacks((prev) =>
        prev.map((item) =>
          item.id === entry.id
            ? updated ?? { ...item, status: 'applied', appliedAt: new Date().toISOString() }
            : item
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update application status.');
    } finally {
      setUpdatingId(null);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tracker-modal-title"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#111827] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <ClipboardCheck className="h-4 w-4 text-emerald-400" />
            <div>
              <h2 id="tracker-modal-title" className="text-base font-semibold text-slate-100">
                Application Tracker
              </h2>
              <p className="text-xs text-slate-400">
                Prepared application packs across Web, Telegram, and Chrome extension.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadPacks()}
              disabled={loading}
              className="rounded-lg border border-slate-700 bg-slate-800/80 p-1.5 text-slate-300 transition-colors hover:bg-slate-700 hover:text-slate-100 disabled:opacity-50"
              aria-label="Refresh applications"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
              aria-label="Close tracker"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 border-b border-slate-800/80 bg-[#0d1422] px-6 py-3">
          {(['all', 'ready', 'applied'] as TrackerFilter[]).map((key) => {
            const active = filter === key;
            const label = key === 'all' ? 'All' : key === 'ready' ? 'Ready' : 'Applied';
            return (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                    : 'border border-transparent text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                }`}
              >
                {label} <span className="ml-1 font-mono text-[11px] tabular-nums">{counts[key]}</span>
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
          {error && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              {error}
            </div>
          )}

          {loading && packs.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-400">Loading prepared applications...</p>
          ) : visiblePacks.length === 0 ? (
            <div className="rounded-lg border border-slate-800 bg-slate-900/50 px-5 py-10 text-center">
              <p className="text-sm font-medium text-slate-300">
                {filter === 'all'
                  ? 'No prepared application packs yet'
                  : `No ${filter} applications`}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Prepare a pack in the Bot Simulator, via Telegram (/apply or paste a job link), or from the Chrome extension.
              </p>
            </div>
          ) : (
            visiblePacks.map((entry) => {
              const isApplied = entry.status === 'applied';
              const externalUrl = getSafeExternalUrl(entry.jobUrl);
              const sourceLabel =
                entry.source === 'telegram'
                  ? 'Telegram'
                  : entry.source === 'extension'
                    ? 'Extension'
                    : 'Web';
              const key = entry.id || `${entry.company}-${entry.jobTitle}-${entry.createdAt}`;
              return (
                <div
                  key={key}
                  className="flex flex-col gap-3 rounded-lg border border-slate-800 bg-[#0f172a] p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-semibold text-slate-100">
                        {entry.jobTitle}
                      </p>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-300">
                        {sourceLabel}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                          isApplied
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-sky-500/15 text-sky-300'
                        }`}
                      >
                        {isApplied ? 'Applied' : 'Ready'}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-slate-400">
                      {entry.company}
                      {entry.createdAt ? ` · Prepared ${formatDate(entry.createdAt)}` : ''}
                      {isApplied && entry.appliedAt ? ` · Applied ${formatDate(entry.appliedAt)}` : ''}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {externalUrl && (
                      <a
                        href={externalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700 whitespace-nowrap"
                      >
                        Role Link
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {isApplied ? (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 whitespace-nowrap">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Applied
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={!entry.id || updatingId === entry.id}
                        onClick={() => void handleMarkApplied(entry)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-60 whitespace-nowrap"
                      >
                        {updatingId === entry.id ? 'Saving...' : 'Mark Applied'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-end border-t border-slate-800 px-6 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
