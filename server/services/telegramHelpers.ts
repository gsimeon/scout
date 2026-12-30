import type { AlertPreferences, JobRecord, WorkModePreference } from '../../shared/types.ts';

export function extractFirstHttpUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>()"']+/i);
  if (!match) return null;
  const cleaned = match[0].replace(/[.,;:!?]+$/, '');
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function getDirectFormUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return rawUrl;
    if (parsed.hostname.endsWith('lever.co')) {
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (!cleanPath.endsWith('/apply') && cleanPath.split('/').filter(Boolean).length >= 2) {
        parsed.pathname = `${cleanPath}/apply`;
      }
      return parsed.toString();
    }
    if (parsed.hostname.endsWith('greenhouse.io') && !parsed.hash) {
      parsed.hash = 'app';
      return parsed.toString();
    }
    if (parsed.hostname.endsWith('ashbyhq.com')) {
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (!cleanPath.endsWith('/application') && cleanPath.split('/').filter(Boolean).length >= 2) {
        parsed.pathname = `${cleanPath}/application`;
      }
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function normalizeCommand(raw: string): string {
  const firstToken = raw.trim().split(/\s+/)[0] ?? '';
  if (!firstToken.startsWith('/')) return '';
  return firstToken
    .toLowerCase()
    .replace(/[.,!?;:]+$/g, '')
    .replace(/@[a-z0-9_]+$/i, '');
}

export function sanitizeErrorMessage(err: unknown, botToken?: string): string {
  const token = (botToken ?? process.env.TELEGRAM_BOT_TOKEN)?.trim();
  let msg = err instanceof Error ? err.message : String(err);
  if (token) {
    msg = msg.replaceAll(token, '[REDACTED]');
  }
  return msg.slice(0, 220);
}

export function formatAlertStatusText(
  prefs: AlertPreferences,
  workModePreference: WorkModePreference
): string {
  return [
    `Instant Job Alerts: ${prefs.enabled ? 'ON ✅' : 'OFF'}`,
    `• Work mode: ${workModePreference}`,
    `• Keyword filter: ${prefs.query || '(any matching role)'}`,
    `• Greenhouse boards: ${prefs.greenhouseSlugs || '(none)'}`,
    `• Lever boards: ${prefs.leverSlugs || '(none)'}`,
    `• Ashby boards: ${prefs.ashbySlugs || '(none)'}`,
    `• Last alert check: ${prefs.lastAlertAt ? new Date(prefs.lastAlertAt).toUTCString() : 'Not yet'}`,
    '',
    'Commands:',
    '/alerts on  — turn on alerts',
    '/alerts off — pause alerts',
    '/alerts boards greenhouse monzo,linear',
    '/alerts query typescript remote',
    '/alerts test — run a live check right now',
  ].join('\n');
}

export function filterAlertJobs(
  jobs: JobRecord[],
  options: {
    prefs: AlertPreferences;
    workModePreference: WorkModePreference;
    includeRestricted: boolean;
    limit?: number;
  }
): JobRecord[] {
  const { prefs, workModePreference, includeRestricted, limit = 5 } = options;
  const seen = new Set(prefs.seenJobIds ?? []);
  const keywords = prefs.query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  return jobs
    .filter((job) => job.active && job.is_safe && !seen.has(job.id))
    .filter((job) => {
      if (workModePreference === 'remote') {
        if (job.work_mode !== 'remote') return false;
        if (job.eligibility_scope === 'restricted_remote' && !includeRestricted) {
          return false;
        }
        return true;
      }
      if (workModePreference === 'hybrid') {
        return job.work_mode === 'hybrid' || job.work_mode === 'onsite';
      }
      return true;
    })
    .filter((job) => {
      if (keywords.length === 0) return true;
      const hay = `${job.title} ${job.company} ${job.clean_summary} ${job.location}`.toLowerCase();
      return keywords.some((kw) => hay.includes(kw));
    })
    .sort((a, b) => {
      const atsRank = (s: string) =>
        s === 'greenhouse' || s === 'lever' || s === 'ashby' ? 0 : 1;
      return atsRank(a.source) - atsRank(b.source);
    })
    .slice(0, limit);
}
