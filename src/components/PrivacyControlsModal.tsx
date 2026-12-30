import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, Shield, Trash2, X } from 'lucide-react';
import { useFirebaseAuth } from '../contexts/FirebaseContext.tsx';
import { apiFetch } from '../lib/apiClient.ts';
import { deleteAllUserData, deleteUserCvData } from '../lib/firestoreStore.ts';

interface PrivacyControlsModalProps {
  open: boolean;
  onClose: () => void;
  onCvDeleted: () => void;
  onAllDataDeleted: () => void;
}

export function PrivacyControlsModal({
  open,
  onClose,
  onCvDeleted,
  onAllDataDeleted,
}: PrivacyControlsModalProps) {
  const { user } = useFirebaseAuth();
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [busyAction, setBusyAction] = useState<'none' | 'cv' | 'all'>('none');
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmDeleteAll(false);
      setFeedback(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleDeleteCvOnly = async () => {
    if (!user || busyAction !== 'none') return;
    setBusyAction('cv');
    setFeedback(null);
    try {
      await deleteUserCvData(user.uid);
      onCvDeleted();
      setFeedback({
        tone: 'ok',
        text: 'Your saved CV text has been permanently removed from your private profile.',
      });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Unable to clear your saved CV right now.',
      });
    } finally {
      setBusyAction('none');
    }
  };

  const handleDeleteAllData = async () => {
    if (!user || busyAction !== 'none') return;
    setBusyAction('all');
    setFeedback(null);
    try {
      const firestoreStats = await deleteAllUserData(user.uid);
      let serverNote = '';
      try {
        const res = await apiFetch('/api/account/cleanup', { method: 'POST' });
        if (res.ok) {
          const serverData = (await res.json()) as {
            deletedJobs?: number;
            deletedPacks?: number;
          };
          serverNote = ` Cleared ${serverData.deletedJobs ?? 0} cached job(s) and ${serverData.deletedPacks ?? 0} pack(s) from the server.`;
        }
      } catch {
        serverNote = ' Server cache cleanup could not finish — retry later if needed.';
      }
      onAllDataDeleted();
      setConfirmDeleteAll(false);
      setFeedback({
        tone: 'ok',
        text: `Deleted ${firestoreStats.deletedProfile ? 'profile, ' : ''}${firestoreStats.deletedApplications} application(s), and ${firestoreStats.deletedSavedJobs} saved job(s).${serverNote}`,
      });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Unable to delete your saved data right now.',
      });
    } finally {
      setBusyAction('none');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-800 bg-[#0f172a] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Shield className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 id="privacy-modal-title" className="text-base font-semibold text-slate-100">
                Privacy &amp; Data Controls
              </h2>
              <p className="text-xs text-slate-400">
                How Scout stores your CV, matches, and application history.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close privacy controls"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs leading-relaxed text-slate-300">
          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/50 p-3.5">
            <p className="font-semibold text-slate-100">What Scout Stores</p>
            <ul className="list-disc space-y-1 pl-4 text-slate-400">
              <li>
                <strong className="text-slate-200">Private Profile:</strong> Your uploaded CV text, work-mode preferences, translation language, and feedback reasons are stored privately under your account and are never visible to other users.
              </li>
              <li>
                <strong className="text-slate-200">Saved Jobs &amp; Tracker:</strong> Screened job summaries, generated cover notes, interview dates, and application notes belong solely to your signed-in account.
              </li>
              <li>
                <strong className="text-slate-200">AI Processing:</strong> When you match jobs, build a pack, practice an interview, or translate a voice note, only the content needed for that request is sent to the server for processing.
              </li>
              <li>
                <strong className="text-slate-200">Human Control:</strong> AI-Screened badges reflect automated risk screening only — not independent employer verification. Scout never auto-submits applications.
              </li>
            </ul>
          </div>

          {!user ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3.5 text-slate-400">
              Sign in with Google to clear your saved CV or permanently delete your stored Scout data.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/40 p-3.5">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-100">Remove Saved CV</p>
                  <p className="text-[11px] text-slate-400">
                    Wipes your stored CV text and filename while keeping your job tracker history.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyAction !== 'none'}
                  onClick={() => void handleDeleteCvOnly()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-50"
                >
                  {busyAction === 'cv' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  Clear CV
                </button>
              </div>

              <div className="rounded-xl border border-red-500/25 bg-red-500/5 p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-red-200">Delete All My Saved Data</p>
                    <p className="text-[11px] text-slate-400">
                      Permanently deletes your private profile, CV, saved jobs, tracker entries, and cached server packs for <span className="text-slate-200">{user.email}</span>.
                    </p>
                  </div>
                  {!confirmDeleteAll ? (
                    <button
                      type="button"
                      disabled={busyAction !== 'none'}
                      onClick={() => setConfirmDeleteAll(true)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2 text-xs font-semibold text-red-200 transition-colors hover:bg-red-500/25 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete Data
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyAction !== 'none'}
                        onClick={() => setConfirmDeleteAll(false)}
                        className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== 'none'}
                        onClick={() => void handleDeleteAllData()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-500 disabled:opacity-50"
                      >
                        {busyAction === 'all' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5" />
                        )}
                        Confirm Delete
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {feedback && (
            <div
              role={feedback.tone === 'err' ? 'alert' : 'status'}
              className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs ${
                feedback.tone === 'ok'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-red-500/30 bg-red-500/10 text-red-200'
              }`}
            >
              {feedback.tone === 'ok' ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
