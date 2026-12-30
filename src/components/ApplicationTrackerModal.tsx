import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  ClipboardCheck,
  ExternalLink,
  LogIn,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { ApplicationStatus } from '../../shared/types.ts';
import { useFirebaseAuth } from '../contexts/FirebaseContext.tsx';
import {
  deleteApplication,
  listApplications,
  updateApplication,
  type StoredApplicationRecord,
} from '../lib/firestoreStore.ts';

interface ApplicationTrackerModalProps {
  open: boolean;
  onClose: () => void;
}

type TrackerFilter = 'all' | ApplicationStatus;

const STATUS_OPTIONS: Array<{ value: ApplicationStatus; label: string; badge: string }> = [
  { value: 'saved', label: 'Saved', badge: 'bg-slate-700/60 text-slate-200' },
  { value: 'ready', label: 'Ready', badge: 'bg-sky-500/15 text-sky-300' },
  { value: 'applied', label: 'Applied', badge: 'bg-emerald-500/15 text-emerald-300' },
  { value: 'interview', label: 'Interview', badge: 'bg-violet-500/15 text-violet-300' },
  { value: 'offer', label: 'Offer', badge: 'bg-amber-500/20 text-amber-200' },
  { value: 'rejected', label: 'Rejected', badge: 'bg-rose-500/15 text-rose-300' },
];

const STATUS_META = Object.fromEntries(STATUS_OPTIONS.map((s) => [s.value, s])) as Record<
  ApplicationStatus,
  { value: ApplicationStatus; label: string; badge: string }
>;

function formatDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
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
  const { user, signInWithGoogle, signingIn } = useFirebaseAuth();

  const [applications, setApplications] = useState<StoredApplicationRecord[]>([]);
  const [filter, setFilter] = useState<TrackerFilter>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftNotes, setDraftNotes] = useState('');
  const [draftInterviewDate, setDraftInterviewDate] = useState('');
  const [draftFollowUpDate, setDraftFollowUpDate] = useState('');

  const loadApplications = useCallback(async () => {
    if (!user) {
      setApplications([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const items = await listApplications(user.uid);
      setApplications(items);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load applications from Firestore.'
      );
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!open) return;
    void loadApplications();
  }, [open, loadApplications]);

  const counts = useMemo(() => {
    const map: Record<TrackerFilter, number> = {
      all: applications.length,
      saved: 0,
      ready: 0,
      applied: 0,
      interview: 0,
      offer: 0,
      rejected: 0,
    };
    for (const app of applications) {
      map[app.status] = (map[app.status] ?? 0) + 1;
    }
    return map;
  }, [applications]);

  const visibleApps = useMemo(() => {
    if (filter === 'all') return applications;
    return applications.filter((a) => a.status === filter);
  }, [applications, filter]);

  const handleStatusChange = async (entry: StoredApplicationRecord, nextStatus: ApplicationStatus) => {
    if (!user || entry.status === nextStatus) return;
    setBusyId(entry.id);
    setError(null);
    const appliedAt =
      nextStatus === 'applied' && !entry.appliedAt ? new Date().toISOString() : entry.appliedAt;
    try {
      await updateApplication(user.uid, entry.id, {
        status: nextStatus,
        ...(appliedAt !== undefined ? { appliedAt } : {}),
      });
      setApplications((prev) =>
        prev.map((item) =>
          item.id === entry.id ? { ...item, status: nextStatus, appliedAt } : item
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update application status.');
    } finally {
      setBusyId(null);
    }
  };

  const openEditor = (entry: StoredApplicationRecord) => {
    if (editingId === entry.id) {
      setEditingId(null);
      return;
    }
    setEditingId(entry.id);
    setDraftNotes(entry.notes ?? '');
    setDraftInterviewDate(entry.interviewDate ?? '');
    setDraftFollowUpDate(entry.followUpDate ?? '');
  };

  const handleSaveDetails = async (entry: StoredApplicationRecord) => {
    if (!user) return;
    setBusyId(entry.id);
    setError(null);
    try {
      await updateApplication(user.uid, entry.id, {
        notes: draftNotes,
        interviewDate: draftInterviewDate,
        followUpDate: draftFollowUpDate,
      });
      setApplications((prev) =>
        prev.map((item) =>
          item.id === entry.id
            ? {
                ...item,
                notes: draftNotes.trim() || undefined,
                interviewDate: draftInterviewDate.trim() || undefined,
                followUpDate: draftFollowUpDate.trim() || undefined,
              }
            : item
        )
      );
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save application notes.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (entry: StoredApplicationRecord) => {
    if (!user) return;
    setBusyId(entry.id);
    setError(null);
    try {
      await deleteApplication(user.uid, entry.id);
      setApplications((prev) => prev.filter((item) => item.id !== entry.id));
      if (editingId === entry.id) setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete application.');
    } finally {
      setBusyId(null);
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
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#111827] shadow-2xl"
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
                Durable per-user pipeline synced to Firestore with statuses, interview dates, and notes.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {user && (
              <button
                type="button"
                onClick={() => void loadApplications()}
                disabled={loading}
                className="rounded-lg border border-slate-700 bg-slate-800/80 p-1.5 text-slate-300 transition-colors hover:bg-slate-700 hover:text-slate-100 disabled:opacity-50"
                aria-label="Refresh applications"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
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

        {user && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/80 bg-[#0d1422] px-6 py-3">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                filter === 'all'
                  ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                  : 'border border-transparent text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              All <span className="ml-1 font-mono text-[11px] tabular-nums">{counts.all}</span>
            </button>
            {STATUS_OPTIONS.map((opt) => {
              const active = filter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setFilter(opt.value)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                      : 'border border-transparent text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {opt.label}{' '}
                  <span className="ml-1 font-mono text-[11px] tabular-nums">
                    {counts[opt.value]}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
          {!user ? (
            <div className="rounded-lg border border-slate-800 bg-slate-900/50 px-5 py-10 text-center">
              <p className="text-sm font-medium text-slate-200">
                Sign in with Google to access your private Application Tracker
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Your applications, interview dates, and private notes are isolated to your account in Firestore.
              </p>
              <button
                type="button"
                onClick={() => void signInWithGoogle()}
                disabled={signingIn}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-60"
              >
                <LogIn className="h-3.5 w-3.5" />
                {signingIn ? 'Signing in...' : 'Sign in with Google'}
              </button>
            </div>
          ) : (
            <>
              {error && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                  {error}
                </div>
              )}

              {loading && applications.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-400">
                  Loading applications...
                </p>
              ) : visibleApps.length === 0 ? (
                <div className="rounded-lg border border-slate-800 bg-slate-900/50 px-5 py-10 text-center">
                  <p className="text-sm font-medium text-slate-300">
                    {filter === 'all'
                      ? 'No tracked applications yet'
                      : `No ${STATUS_META[filter].label.toLowerCase()} applications`}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Prepare an application pack in the Bot Simulator to save it directly into your tracker.
                  </p>
                </div>
              ) : (
                visibleApps.map((entry) => {
                  const externalUrl = getSafeExternalUrl(entry.jobUrl);
                  const isEditing = editingId === entry.id;
                  const meta = STATUS_META[entry.status];
                  const isBusy = busyId === entry.id;

                  return (
                    <div
                      key={entry.id}
                      className="rounded-lg border border-slate-800 bg-[#0f172a] p-4 space-y-3"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="truncate text-sm font-semibold text-slate-100">
                              {entry.jobTitle}
                            </p>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-300 capitalize">
                              {entry.source}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${meta.badge}`}
                            >
                              {meta.label}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-xs text-slate-400">
                            {entry.company}
                            {entry.createdAt ? ` · Saved ${formatDate(entry.createdAt)}` : ''}
                            {entry.appliedAt ? ` · Applied ${formatDate(entry.appliedAt)}` : ''}
                          </p>
                          {(entry.interviewDate || entry.followUpDate) && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                              {entry.interviewDate && (
                                <span className="inline-flex items-center gap-1 text-violet-300">
                                  <Calendar className="h-3 w-3" />
                                  Interview: {entry.interviewDate}
                                </span>
                              )}
                              {entry.followUpDate && (
                                <span className="inline-flex items-center gap-1 text-sky-300">
                                  <Calendar className="h-3 w-3" />
                                  Follow-up: {entry.followUpDate}
                                </span>
                              )}
                            </div>
                          )}
                          {entry.notes && !isEditing && (
                            <p className="mt-1.5 text-xs text-slate-300/90 whitespace-pre-wrap">
                              {entry.notes}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap shrink-0 items-center gap-2">
                          <select
                            aria-label={`Status for ${entry.jobTitle}`}
                            value={entry.status}
                            disabled={isBusy}
                            onChange={(e) =>
                              void handleStatusChange(entry, e.target.value as ApplicationStatus)
                            }
                            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
                          >
                            {STATUS_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            onClick={() => openEditor(entry)}
                            className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                          >
                            {isEditing ? 'Cancel' : 'Notes'}
                          </button>

                          {externalUrl && (
                            <a
                              href={externalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700 whitespace-nowrap"
                            >
                              Link
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDelete(entry)}
                            aria-label={`Delete ${entry.jobTitle}`}
                            className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {isEditing && (
                        <div className="space-y-2.5 border-t border-slate-800 pt-3">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <label className="text-[11px] text-slate-400">
                              Interview Date
                              <input
                                type="date"
                                value={draftInterviewDate}
                                onChange={(e) => setDraftInterviewDate(e.target.value)}
                                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                              />
                            </label>
                            <label className="text-[11px] text-slate-400">
                              Follow-up Date
                              <input
                                type="date"
                                value={draftFollowUpDate}
                                onChange={(e) => setDraftFollowUpDate(e.target.value)}
                                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                              />
                            </label>
                          </div>
                          <label className="block text-[11px] text-slate-400">
                            Private Notes
                            <textarea
                              rows={3}
                              maxLength={4000}
                              value={draftNotes}
                              onChange={(e) => setDraftNotes(e.target.value)}
                              placeholder="Recruiter name, salary expectations, interview prep notes..."
                              className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                            />
                          </label>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleSaveDetails(entry)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
                            >
                              <Save className="h-3.5 w-3.5" />
                              {isBusy ? 'Saving...' : 'Save Details'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </>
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
