import { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Mic,
  Terminal,
} from 'lucide-react';
import type { ApplyPackResponse } from '../../shared/types.ts';
import { buildAutofillScript, getDirectApplyUrl } from '../lib/autofill.ts';

interface ApplyPackCardProps {
  id: string;
  jobTitle: string;
  company: string;
  jobUrl: string;
  time: string;
  pack: ApplyPackResponse;
  onPracticeInterview?: () => void;
}

export function ApplyPackCard({
  id,
  jobTitle,
  company,
  jobUrl,
  time,
  pack,
  onPracticeInterview,
}: ApplyPackCardProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showAutofill, setShowAutofill] = useState(true);
  const [downloadingPdf, setDownloadingPdf] = useState<'cv' | 'cover' | null>(null);
  const [editedCoverNote, setEditedCoverNote] = useState(pack.cover_note);

  const directUrl = getDirectApplyUrl(jobUrl);
  const fields = pack.form_fields;
  const isCoverEdited = editedCoverNote !== pack.cover_note;

  const handleDownloadCv = async () => {
    setDownloadingPdf('cv');
    try {
      const { downloadTailoredCvPdf } = await import('../lib/pdfGenerator.ts');
      downloadTailoredCvPdf(pack.tailored_cv, company);
    } finally {
      setDownloadingPdf(null);
    }
  };

  const handleDownloadCoverLetter = async () => {
    setDownloadingPdf('cover');
    try {
      const { downloadCoverLetterPdf } = await import('../lib/pdfGenerator.ts');
      downloadCoverLetterPdf({
        fullName:
          [fields?.firstName, fields?.lastName].filter(Boolean).join(' ') ||
          pack.tailored_cv.fullName,
        contactLine: pack.tailored_cv.contactLine,
        jobTitle,
        company,
        coverNote: editedCoverNote,
        whyThisRole: fields?.whyThisRole,
        smartAnswers: fields?.smartAnswers,
      });
    } finally {
      setDownloadingPdf(null);
    }
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard blocked in restricted frames
    }
  };

  const quickFields = [
    {
      key: 'name',
      label: 'Full Name',
      value:
        [fields?.firstName, fields?.lastName].filter(Boolean).join(' ') ||
        pack.tailored_cv.fullName,
    },
    { key: 'email', label: 'Email', value: fields?.email ?? '' },
    { key: 'phone', label: 'Phone', value: fields?.phone ?? '' },
    { key: 'location', label: 'Location', value: fields?.location ?? '' },
    { key: 'linkedin', label: 'LinkedIn', value: fields?.linkedinUrl ?? '' },
    { key: 'github', label: 'GitHub', value: fields?.githubUrl ?? '' },
    { key: 'portfolio', label: 'Portfolio', value: fields?.portfolioUrl ?? '' },
    { key: 'why', label: 'Why This Role', value: fields?.whyThisRole ?? '' },
  ].filter((f) => Boolean(f.value?.trim()));

  const handleCopyScript = () => {
    const script = buildAutofillScript(fields, pack.tailored_cv.fullName, editedCoverNote);
    void copyText(`${id}-script`, script);
  };

  const handleCopyPackJson = () => {
    const payload = JSON.stringify({
      jobTitle,
      company,
      jobUrl,
      pack: { ...pack, cover_note: editedCoverNote },
      createdAt: new Date().toISOString(),
    });
    void copyText(`${id}-json`, payload);
  };

  return (
    <div className="max-w-[97%] overflow-hidden rounded-xl border border-emerald-500/35 bg-[#152236] animate-msg-in">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/90 bg-[#121d2e] px-3.5 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-emerald-300">
            Application Pack Ready
          </p>
          <p className="truncate text-[11px] text-slate-400">
            {jobTitle} · {company}
          </p>
        </div>
        <span className="font-mono text-[10px] text-slate-500 tabular-nums">{time}</span>
      </div>

      <div className="space-y-3 p-3.5">
        {/* Primary Actions: Download CV PDF + Cover Letter PDF + Open Live Form + Practice Interview */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            disabled={downloadingPdf !== null}
            onClick={() => void handleDownloadCv()}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-60 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5 shrink-0" />
            {downloadingPdf === 'cv' ? 'Generating...' : 'ATS CV (PDF)'}
          </button>
          <button
            type="button"
            disabled={downloadingPdf !== null}
            onClick={() => void handleDownloadCoverLetter()}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:opacity-60 whitespace-nowrap"
          >
            <FileText className="h-3.5 w-3.5 shrink-0" />
            {downloadingPdf === 'cover' ? 'Generating...' : 'Cover Letter (PDF)'}
          </button>
          {directUrl && (
            <a
              href={directUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-200 transition-colors hover:bg-sky-500/25 whitespace-nowrap"
            >
              Open Application Form
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            </a>
          )}
          {onPracticeInterview && (
            <button
              type="button"
              onClick={onPracticeInterview}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-2 text-xs font-semibold text-violet-200 transition-colors hover:bg-violet-500/25 whitespace-nowrap"
            >
              <Mic className="h-3.5 w-3.5 shrink-0" />
              Practice Interview
            </button>
          )}
        </div>

        {/* Cover Note (Editable for Human Approval) */}
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-300">
              Cover Note (Review &amp; Edit Before Using)
            </span>
            <div className="flex items-center gap-2.5">
              {isCoverEdited && (
                <button
                  type="button"
                  onClick={() => setEditedCoverNote(pack.cover_note)}
                  className="text-[11px] font-medium text-slate-400 hover:text-slate-200"
                >
                  Reset
                </button>
              )}
              <button
                type="button"
                onClick={() => copyText(`${id}-cover`, editedCoverNote)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
              >
                {copiedKey === `${id}-cover` ? (
                  <>
                    <Check className="h-3 w-3" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>
          <textarea
            value={editedCoverNote}
            onChange={(e) => setEditedCoverNote(e.target.value)}
            rows={4}
            aria-label="Editable cover note"
            className="w-full resize-y rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-xs leading-relaxed text-slate-200 focus:border-emerald-500/70 focus:outline-none"
          />
          <p className="mt-1 text-[10px] text-slate-500">
            Verify all AI-drafted facts match your experience before exporting PDF or submitting.
          </p>
        </div>

        {/* Assisted Browser Form-Fill Kit */}
        <div className="rounded-lg border border-slate-800/90 bg-slate-950/45">
          <button
            type="button"
            onClick={() => setShowAutofill((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-900/60"
          >
            <span className="inline-flex items-center gap-1.5">
              <Terminal className="h-3.5 w-3.5 text-emerald-400" />
              Assisted Browser Auto-Fill Kit
            </span>
            {showAutofill ? (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            )}
          </button>

          {showAutofill && (
            <div className="space-y-2.5 border-t border-slate-800/80 px-3 py-2.5 text-xs">
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                <a
                  href="/api/extension/download"
                  download="scout-chrome-extension.zip"
                  className="inline-flex items-center justify-center gap-1.5 rounded-md bg-emerald-600/20 border border-emerald-500/40 px-2.5 py-2 text-[11px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-600/30 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" />
                  Extension (.zip)
                </a>
                <button
                  type="button"
                  onClick={handleCopyPackJson}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-2 text-[11px] font-medium text-slate-200 transition-colors hover:bg-slate-700 whitespace-nowrap"
                >
                  {copiedKey === `${id}-json` ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      JSON Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy Pack JSON
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleCopyScript}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-2 text-[11px] font-medium text-slate-200 transition-colors hover:bg-slate-700 whitespace-nowrap"
                >
                  {copiedKey === `${id}-script` ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      Script Copied
                    </>
                  ) : (
                    <>
                      <Terminal className="h-3.5 w-3.5" />
                      Console Script
                    </>
                  )}
                </button>
              </div>

              <p className="text-[11px] leading-relaxed text-slate-400">
                Open the employer&apos;s form, click the <strong className="text-slate-300">Scout Chrome extension</strong>, and tap{' '}
                <strong className="text-slate-300">Pull Latest Pack</strong> (or paste <strong className="text-slate-300">Copy Pack JSON</strong> if the app isn&apos;t published yet).
              </p>

              {quickFields.length > 0 && (
                <div className="divide-y divide-slate-800/70 rounded-md border border-slate-800/80 bg-[#0f172a]">
                  {quickFields.map((field) => {
                    const key = `${id}-${field.key}`;
                    return (
                      <div
                        key={field.key}
                        className="flex items-start justify-between gap-2 px-2.5 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="block text-[10px] font-medium text-slate-500">
                            {field.label}
                          </span>
                          <span className="block truncate text-[11px] text-slate-200">
                            {field.value}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => copyText(key, field.value)}
                          className="shrink-0 rounded px-1.5 py-1 text-[10px] font-medium text-emerald-400 hover:bg-slate-800 hover:text-emerald-300"
                        >
                          {copiedKey === key ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {fields?.smartAnswers && fields.smartAnswers.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[10px] font-semibold text-slate-400">
                    Tailored Form Answers
                  </p>
                  {fields.smartAnswers.map((qa, idx) => {
                    const key = `${id}-qa-${idx}`;
                    return (
                      <div
                        key={idx}
                        className="rounded-md border border-slate-800/80 bg-[#0f172a] p-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-[11px] font-medium text-slate-300">
                            {qa.question}
                          </p>
                          <button
                            type="button"
                            onClick={() => copyText(key, qa.answer)}
                            className="shrink-0 text-[10px] font-medium text-emerald-400 hover:text-emerald-300"
                          >
                            {copiedKey === key ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                          {qa.answer}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}

              <p className="text-[10px] leading-relaxed text-slate-500">
                Scout never auto-clicks Submit on third-party sites so you always control legal, visa, EEO, and CAPTCHA steps.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
