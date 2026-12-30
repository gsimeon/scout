import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Webhook, X } from 'lucide-react';
import { apiFetch } from '../lib/apiClient.ts';

interface WebhookModalProps {
  open: boolean;
  onClose: () => void;
  telegramConfigured: boolean;
}

interface PollingStatus {
  running: boolean;
  startedAt: string | null;
  lastPollAt: string | null;
  lastError: string | null;
  processedCount: number;
}

export function WebhookModal({ open, onClose, telegramConfigured }: WebhookModalProps) {
  const [copiedKey, setCopiedKey] = useState<'url' | 'curl' | null>(null);
  const [polling, setPolling] = useState<PollingStatus | null>(null);
  const [webhookSecretConfigured, setWebhookSecretConfigured] = useState<boolean | null>(null);
  const [accessTokenConfigured, setAccessTokenConfigured] = useState<boolean | null>(null);
  const [toggling, setToggling] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const loadStatus = async () => {
      try {
        const res = await fetch('/api/telegram/status');
        if (!res.ok) return;
        const data = (await res.json()) as {
          polling?: PollingStatus;
          webhookSecretConfigured?: boolean;
          accessTokenConfigured?: boolean;
        };
        if (!active) return;
        if (data.polling) setPolling(data.polling);
        if (typeof data.webhookSecretConfigured === 'boolean') {
          setWebhookSecretConfigured(data.webhookSecretConfigured);
        }
        if (typeof data.accessTokenConfigured === 'boolean') {
          setAccessTokenConfigured(data.accessTokenConfigured);
        }
      } catch {
        // Ignore transient status fetch failure
      }
    };
    void loadStatus();
    const timer = window.setInterval(() => void loadStatus(), 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open]);

  if (!open) return null;

  const webhookUrl = `${window.location.origin}/api/telegram`;
  const curlSnippet = `curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \\
  -H "Content-Type: application/json" \\
  -d '{"url": "${webhookUrl}", "secret_token": "<TELEGRAM_WEBHOOK_SECRET>"}'`;

  const copyText = async (value: string, key: 'url' | 'curl') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard API unavailable in restricted frames
    }
  };

  const togglePolling = async (action: 'start' | 'stop') => {
    setToggling(true);
    try {
      const res = await apiFetch('/api/telegram/polling', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as { polling?: PollingStatus };
      if (data.polling) setPolling(data.polling);
    } finally {
      setToggling(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="webhook-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-800 bg-[#111827] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-800 bg-[#111827] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Webhook className="h-4 w-4 text-emerald-400" />
            <h2 id="webhook-modal-title" className="text-base font-semibold text-slate-100">
              Live Telegram &amp; Extension
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-6 py-5 text-sm text-slate-300">
          <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-slate-300">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-emerald-100">Scout Auto-Fill Chrome Extension</p>
              <a
                href="/api/extension/download"
                download="scout-chrome-extension.zip"
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 whitespace-nowrap"
              >
                Download .zip
              </a>
            </div>
            <p className="text-slate-300/90">
              On desktop Chrome: unzip the file, open <span className="font-mono text-emerald-200">chrome://extensions</span>, turn on{' '}
              <span className="text-slate-100">Developer mode</span>, and click{' '}
              <span className="text-slate-100">Load unpacked</span>. If this preview blocks downloads, send{' '}
              <span className="font-mono text-emerald-200">/extension</span> in Telegram to receive the .zip directly.
            </p>
          </div>

          <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800 bg-slate-900/70">
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-slate-300">Bot Token Status</span>
              <span
                className={`font-mono text-xs font-medium ${
                  telegramConfigured ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {telegramConfigured ? 'TELEGRAM_BOT_TOKEN detected' : 'Not configured yet'}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-slate-300">Webhook Secret</span>
              <span
                className={`font-mono text-xs font-medium ${
                  webhookSecretConfigured ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {webhookSecretConfigured === null
                  ? 'Checking...'
                  : webhookSecretConfigured
                    ? 'TELEGRAM_WEBHOOK_SECRET set'
                    : 'Required in production'}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-slate-300">Personal Access Token</span>
              <span
                className={`font-mono text-xs font-medium ${
                  accessTokenConfigured ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {accessTokenConfigured === null
                  ? 'Checking...'
                  : accessTokenConfigured
                    ? 'SCOUT_ACCESS_TOKEN set'
                    : 'Open (optional)'}
              </span>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-4 py-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-slate-100">
                  Preview Long Polling (No Publishing Needed)
                </p>
                <p className="text-[11px] text-slate-400">
                  {polling?.running
                    ? `Active · ${polling.processedCount} update(s) handled`
                    : 'Stopped — start polling to reply to your Telegram bot while preview is open'}
                </p>
              </div>
              <button
                type="button"
                disabled={!telegramConfigured || toggling}
                onClick={() => togglePolling(polling?.running ? 'stop' : 'start')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap ${
                  polling?.running
                    ? 'border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                    : 'bg-emerald-600 text-white hover:bg-emerald-500'
                }`}
              >
                {toggling
                  ? 'Updating...'
                  : polling?.running
                    ? 'Stop Polling'
                    : 'Start Polling'}
              </button>
            </div>
            {polling?.lastError && (
              <p className="text-[11px] text-amber-300">{polling.lastError}</p>
            )}
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-400">
              Webhook Endpoint URL
            </label>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-emerald-300">
                {webhookUrl}
              </code>
              <button
                type="button"
                onClick={() => copyText(webhookUrl, 'url')}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-100 transition-colors hover:bg-slate-700 whitespace-nowrap"
              >
                {copiedKey === 'url' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-slate-400">
                Register With Telegram Bot API
              </label>
              <button
                type="button"
                onClick={() => copyText(curlSnippet, 'curl')}
                className="inline-flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300"
              >
                {copiedKey === 'curl' ? (
                  <>
                    <Check className="h-3 w-3" />
                    Copied command
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy curl
                  </>
                )}
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
              {curlSnippet}
            </pre>
          </div>

          <div className="space-y-1.5 border-t border-slate-800 pt-4 text-xs text-slate-400">
            <p className="font-medium text-slate-200">Supported commands &amp; callbacks</p>
            <p>
              Commands: <span className="font-mono text-slate-300">/start</span>,{' '}
              <span className="font-mono text-slate-300">/hunt</span>,{' '}
              <span className="font-mono text-slate-300">/matches</span>,{' '}
              <span className="font-mono text-slate-300">/apply</span>,{' '}
              <span className="font-mono text-slate-300">/autofill</span>,{' '}
              <span className="font-mono text-slate-300">/packjson</span>,{' '}
              <span className="font-mono text-slate-300">/prep</span>,{' '}
              <span className="font-mono text-slate-300">/stopprep</span>,{' '}
              <span className="font-mono text-slate-300">/translate</span>,{' '}
              <span className="font-mono text-slate-300">/alerts</span>,{' '}
              <span className="font-mono text-slate-300">/extension</span>.
            </p>
            <p>
              Inputs: pasted job URLs (instant Cover Letter PDF), PDF/TXT/text CVs, and voice notes (interview coaching during <span className="font-mono text-slate-300">/prep</span>, or global multilingual transcription &amp; translation otherwise).
            </p>
            <p>
              Inline callbacks: <span className="font-mono text-slate-300">mode:*</span>,{' '}
              <span className="font-mono text-slate-300">apply:*</span>,{' '}
              <span className="font-mono text-slate-300">applied:*</span>,{' '}
              <span className="font-mono text-slate-300">prep:*</span>,{' '}
              <span className="font-mono text-slate-300">prepmode:*</span>,{' '}
              <span className="font-mono text-slate-300">lang:*</span>,{' '}
              <span className="font-mono text-slate-300">alerts:*</span>,{' '}
              <span className="font-mono text-slate-300">reject:*</span>,{' '}
              <span className="font-mono text-slate-300">reason:*</span>.
            </p>
            <p className="pt-1">
              Configure <span className="font-mono text-slate-200">TELEGRAM_BOT_TOKEN</span>,{' '}
              <span className="font-mono text-slate-200">TELEGRAM_WEBHOOK_SECRET</span>, and optional{' '}
              <span className="font-mono text-slate-200">SCOUT_ACCESS_TOKEN</span> in{' '}
              <span className="text-slate-200">Settings &gt; Secrets</span> or Vercel environment variables.
            </p>
          </div>

          <div className="flex items-center justify-end gap-3 pt-1">
            <a
              href="https://core.telegram.org/bots/api#setwebhook"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 transition-colors hover:text-slate-200"
            >
              Telegram Docs
              <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 whitespace-nowrap"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
