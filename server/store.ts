import fs from 'node:fs';
import path from 'node:path';
import type {
  AlertPreferences,
  HuntSummary,
  InterviewMode,
  JobRecord,
  JobScreening,
  MatchItem,
  WorkModePreference,
} from '../shared/types.ts';

export interface ActiveInterviewSession {
  jobId: string;
  jobTitle: string;
  company: string;
  mode: InterviewMode;
  currentQuestion: string;
  questionNumber: number;
  totalQuestions: number;
  previousQuestions: string[];
}

export interface TelegramSession {
  chatId: string;
  cvText: string;
  workModePreference: WorkModePreference;
  includeRestricted: boolean;
  rejectionReasons: string[];
  lastMatches: MatchItem[];
  pendingApplyJobId: string | null;
  pendingGapQuestion: string | null;
  activeInterview?: ActiveInterviewSession | null;
  alertPreferences?: AlertPreferences;
  translationTargetLanguage?: string;
  updatedAt: string;
}

export interface LatestApplyPack {
  id?: string;
  jobId?: string;
  chatId?: string;
  source?: 'telegram' | 'web' | 'extension';
  status?: 'ready' | 'applied';
  appliedAt?: string;
  jobTitle: string;
  company: string;
  jobUrl: string;
  pack: import('../shared/types.ts').ApplyPackResponse;
  createdAt: string;
}

export interface CachedScreeningEntry {
  screening: JobScreening;
  cachedAt: string;
}

interface StoreShape {
  jobs: Record<string, JobRecord>;
  lastHuntSummary: HuntSummary | null;
  telegramSessions: Record<string, TelegramSession>;
  latestApplyPack: LatestApplyPack | null;
  applyPackQueue: LatestApplyPack[];
  screeningCache: Record<string, CachedScreeningEntry>;
}

const DEFAULT_SCREENING_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SCREENING_CACHE_ENTRIES = 500;
const MAX_APPLY_PACK_QUEUE = 15;

const DATA_DIR = process.env.VERCEL
  ? path.resolve('/tmp', 'scout-data')
  : path.resolve(process.cwd(), '.data');
const STORE_PATH = path.resolve(DATA_DIR, 'scout-store.json');

function ensureStorePathSafe(): void {
  if (!STORE_PATH.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Resolved store path escapes data directory.');
  }
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

let state: StoreShape | null = null;

function createEmptyStore(): StoreShape {
  return {
    jobs: {},
    lastHuntSummary: null,
    telegramSessions: {},
    latestApplyPack: null,
    applyPackQueue: [],
    screeningCache: {},
  };
}

function loadStore(): StoreShape {
  if (state) return state;
  try {
    ensureStorePathSafe();
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreShape>;
      state = {
        jobs: parsed.jobs && typeof parsed.jobs === 'object' ? parsed.jobs : {},
        lastHuntSummary: parsed.lastHuntSummary ?? null,
        telegramSessions:
          parsed.telegramSessions && typeof parsed.telegramSessions === 'object'
            ? parsed.telegramSessions
            : {},
        latestApplyPack: parsed.latestApplyPack ?? null,
        applyPackQueue: Array.isArray(parsed.applyPackQueue) ? parsed.applyPackQueue : [],
        screeningCache:
          parsed.screeningCache && typeof parsed.screeningCache === 'object'
            ? parsed.screeningCache
            : {},
      };
      return state;
    }
  } catch (err) {
    console.warn('Scout store load fallback to empty state:', err instanceof Error ? err.message : err);
  }
  state = createEmptyStore();
  return state;
}

function persistStore(current: StoreShape): void {
  try {
    ensureStorePathSafe();
    const tmpPath = path.resolve(DATA_DIR, `scout-store.${process.pid}.${Date.now()}.tmp`);
    if (!tmpPath.startsWith(DATA_DIR + path.sep)) {
      throw new Error('Temp path escapes .data directory.');
    }
    fs.writeFileSync(tmpPath, JSON.stringify(current, null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (err) {
    console.warn('Scout store persist warning:', err instanceof Error ? err.message : err);
  }
}

export function getAllJobs(): JobRecord[] {
  const store = loadStore();
  return Object.values(store.jobs).sort((a, b) => {
    const aTime = Date.parse(a.screenedAt || '') || 0;
    const bTime = Date.parse(b.screenedAt || '') || 0;
    if (bTime !== aTime) return bTime - aTime;
    return Number(b.is_safe) - Number(a.is_safe);
  });
}

export function getJobById(id: string): JobRecord | undefined {
  const store = loadStore();
  return Object.values(store.jobs).find((job) => job.id === id);
}

export function hasDedupeKey(dedupeKey: string): boolean {
  const store = loadStore();
  return Boolean(store.jobs[dedupeKey]);
}

export function upsertJobs(newJobs: JobRecord[]): void {
  const store = loadStore();
  for (const job of newJobs) {
    store.jobs[job.dedupeKey] = job;
  }
  persistStore(store);
}

export function getLastHuntSummary(): HuntSummary | null {
  return loadStore().lastHuntSummary;
}

export function setLastHuntSummary(summary: HuntSummary): void {
  const store = loadStore();
  store.lastHuntSummary = summary;
  persistStore(store);
}

export function createDefaultAlertPreferences(): AlertPreferences {
  return {
    enabled: false,
    greenhouseSlugs: 'monzo',
    leverSlugs: 'unlimit',
    ashbySlugs: 'linear',
    query: '',
    regionFocus: 'africa_friendly_remote',
    seenJobIds: [],
    lastAlertAt: null,
  };
}

export function getTelegramSession(chatId: string): TelegramSession {
  const store = loadStore();
  const existing = store.telegramSessions[chatId];
  if (existing) {
    if (!existing.alertPreferences) {
      existing.alertPreferences = createDefaultAlertPreferences();
    }
    return existing;
  }
  const fresh: TelegramSession = {
    chatId,
    cvText: '',
    workModePreference: 'remote',
    includeRestricted: false,
    rejectionReasons: [],
    lastMatches: [],
    pendingApplyJobId: null,
    pendingGapQuestion: null,
    activeInterview: null,
    alertPreferences: createDefaultAlertPreferences(),
    updatedAt: new Date().toISOString(),
  };
  store.telegramSessions[chatId] = fresh;
  persistStore(store);
  return fresh;
}

export function getAlertSubscribedSessions(): TelegramSession[] {
  const store = loadStore();
  return Object.values(store.telegramSessions).filter(
    (s) => Boolean(s.alertPreferences?.enabled)
  );
}

export function updateTelegramSession(
  chatId: string,
  patch: Partial<Omit<TelegramSession, 'chatId'>>
): TelegramSession {
  const store = loadStore();
  const current = getTelegramSession(chatId);
  const updated: TelegramSession = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  store.telegramSessions[chatId] = updated;
  persistStore(store);
  return updated;
}

export function computePoolStats(jobs: JobRecord[]): {
  safeVerified: number;
  flaggedOrRestricted: number;
  scamCount: number;
  restrictedRemoteCount: number;
} {
  let safeVerified = 0;
  let flaggedOrRestricted = 0;
  let scamCount = 0;
  let restrictedRemoteCount = 0;

  for (const job of jobs) {
    if (!job.is_safe) {
      scamCount++;
      flaggedOrRestricted++;
    } else if (job.eligibility_scope === 'restricted_remote') {
      restrictedRemoteCount++;
      flaggedOrRestricted++;
    } else {
      safeVerified++;
    }
  }

  return { safeVerified, flaggedOrRestricted, scamCount, restrictedRemoteCount };
}

export function getLatestApplyPack(): LatestApplyPack | null {
  return loadStore().latestApplyPack ?? null;
}

export function setLatestApplyPack(entry: LatestApplyPack): void {
  recordApplyPack(entry);
}

export function recordApplyPack(entry: LatestApplyPack): LatestApplyPack {
  const store = loadStore();
  const normalized: LatestApplyPack = {
    ...entry,
    id: entry.id || `pack_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    status: entry.status ?? 'ready',
    createdAt: entry.createdAt || new Date().toISOString(),
  };
  store.latestApplyPack = normalized;
  const deduped = store.applyPackQueue.filter(
    (item) =>
      item.id !== normalized.id &&
      !(
        item.jobTitle === normalized.jobTitle &&
        item.company === normalized.company &&
        item.jobUrl === normalized.jobUrl
      )
  );
  store.applyPackQueue = [normalized, ...deduped].slice(0, MAX_APPLY_PACK_QUEUE);
  persistStore(store);
  return normalized;
}

export function getApplyPackQueue(): LatestApplyPack[] {
  const store = loadStore();
  if (store.applyPackQueue.length > 0) return store.applyPackQueue;
  return store.latestApplyPack ? [store.latestApplyPack] : [];
}

export function getApplyPackById(id: string): LatestApplyPack | undefined {
  const store = loadStore();
  return (
    store.applyPackQueue.find((item) => item.id === id) ??
    (store.latestApplyPack?.id === id ? store.latestApplyPack : undefined)
  );
}

export function markApplyPackApplied(id?: string): LatestApplyPack | null {
  const store = loadStore();
  const now = new Date().toISOString();
  let updated: LatestApplyPack | null = null;

  const targetId = id || store.latestApplyPack?.id;
  if (!targetId) return null;

  store.applyPackQueue = store.applyPackQueue.map((item) => {
    if (item.id === targetId) {
      updated = { ...item, status: 'applied', appliedAt: now };
      return updated;
    }
    return item;
  });

  if (store.latestApplyPack?.id === targetId) {
    updated = { ...store.latestApplyPack, status: 'applied', appliedAt: now };
    store.latestApplyPack = updated;
  }

  if (updated) {
    persistStore(store);
  }
  return updated;
}

export function getCachedScreening(
  fingerprint: string,
  ttlMs: number = DEFAULT_SCREENING_CACHE_TTL_MS
): JobScreening | null {
  const store = loadStore();
  const entry = store.screeningCache[fingerprint];
  if (!entry) return null;
  const ageMs = Date.now() - (Date.parse(entry.cachedAt) || 0);
  if (ageMs < 0 || ageMs > ttlMs) {
    delete store.screeningCache[fingerprint];
    return null;
  }
  return entry.screening;
}

export function setCachedScreenings(entries: Array<{ fingerprint: string; screening: JobScreening }>): void {
  if (entries.length === 0) return;
  const store = loadStore();
  const now = new Date().toISOString();
  for (const { fingerprint, screening } of entries) {
    store.screeningCache[fingerprint] = { screening, cachedAt: now };
  }
  const keys = Object.keys(store.screeningCache);
  if (keys.length > MAX_SCREENING_CACHE_ENTRIES) {
    const sorted = keys.sort(
      (a, b) =>
        (Date.parse(store.screeningCache[a]?.cachedAt ?? '') || 0) -
        (Date.parse(store.screeningCache[b]?.cachedAt ?? '') || 0)
    );
    const removeCount = keys.length - MAX_SCREENING_CACHE_ENTRIES;
    for (let i = 0; i < removeCount; i++) {
      const k = sorted[i];
      if (k) delete store.screeningCache[k];
    }
  }
  persistStore(store);
}
