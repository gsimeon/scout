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
import {
  hydrateFromAdminFirestore,
  syncApplyPackToFirestore,
  syncHuntSummaryToFirestore,
  syncJobsToFirestore,
  syncScreeningCacheToFirestore,
  syncTelegramSessionToFirestore,
} from './firestoreAdminStore.ts';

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
  ownerId?: string;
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

export interface StoredJobRecord extends JobRecord {
  ownerId?: string;
}

export interface CachedScreeningEntry {
  screening: JobScreening;
  cachedAt: string;
}

interface StoreShape {
  jobs: Record<string, StoredJobRecord>;
  lastHuntSummary: HuntSummary | null;
  lastHuntSummariesByOwner: Record<string, HuntSummary>;
  telegramSessions: Record<string, TelegramSession>;
  latestApplyPack: LatestApplyPack | null;
  applyPackQueue: LatestApplyPack[];
  screeningCache: Record<string, CachedScreeningEntry>;
}

const DEFAULT_SCREENING_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SCREENING_CACHE_ENTRIES = 500;
const MAX_APPLY_PACK_QUEUE_PER_OWNER = 15;
const MAX_TOTAL_APPLY_PACK_QUEUE = 150;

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

function scopedJobKey(dedupeKey: string, ownerId: string): string {
  return `${ownerId}::${dedupeKey}`;
}

let state: StoreShape | null = null;

function createEmptyStore(): StoreShape {
  return {
    jobs: {},
    lastHuntSummary: null,
    lastHuntSummariesByOwner: {},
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
        lastHuntSummariesByOwner:
          parsed.lastHuntSummariesByOwner && typeof parsed.lastHuntSummariesByOwner === 'object'
            ? parsed.lastHuntSummariesByOwner
            : {},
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

export function getAllJobs(ownerId: string): JobRecord[] {
  if (!ownerId) return [];
  const store = loadStore();
  return Object.values(store.jobs)
    .filter((job) => job.ownerId === ownerId)
    .map(({ ownerId: _ignored, ...job }) => job)
    .sort((a, b) => {
      const aTime = Date.parse(a.screenedAt || '') || 0;
      const bTime = Date.parse(b.screenedAt || '') || 0;
      if (bTime !== aTime) return bTime - aTime;
      return Number(b.is_safe) - Number(a.is_safe);
    });
}

export function getJobById(id: string, ownerId: string): JobRecord | undefined {
  if (!ownerId) return undefined;
  const store = loadStore();
  const found = Object.values(store.jobs).find(
    (job) => job.ownerId === ownerId && job.id === id
  );
  if (!found) return undefined;
  const { ownerId: _ignored, ...clean } = found;
  return clean;
}

export function hasDedupeKey(dedupeKey: string, ownerId: string): boolean {
  if (!ownerId) return false;
  const store = loadStore();
  return Boolean(store.jobs[scopedJobKey(dedupeKey, ownerId)]);
}

let hydrationStarted = false;

/**
 * Hydrates durable backend records from Firestore Admin SDK once on startup when IAM
 * access (`roles/datastore.user`) is granted. Safely falls back to the local owner-scoped
 * store when running tests or before IAM is configured.
 */
export function initBackendStoreHydration(): void {
  if (hydrationStarted || process.env.VITEST) return;
  hydrationStarted = true;
  void hydrateFromAdminFirestore()
    .then((snapshot) => {
      if (!snapshot) return;
      const store = loadStore();
      store.jobs = { ...store.jobs, ...snapshot.jobs };
      store.lastHuntSummariesByOwner = {
        ...store.lastHuntSummariesByOwner,
        ...snapshot.lastHuntSummariesByOwner,
      };
      store.telegramSessions = {
        ...store.telegramSessions,
        ...snapshot.telegramSessions,
      };
      if (snapshot.applyPackQueue.length > 0) {
        const seenIds = new Set(snapshot.applyPackQueue.map((p) => p.id));
        store.applyPackQueue = [
          ...snapshot.applyPackQueue,
          ...store.applyPackQueue.filter((p) => !seenIds.has(p.id)),
        ].slice(0, MAX_TOTAL_APPLY_PACK_QUEUE);
        store.latestApplyPack = store.applyPackQueue[0] ?? store.latestApplyPack;
      }
      store.screeningCache = { ...store.screeningCache, ...snapshot.screeningCache };
      persistStore(store);
      console.log(
        `Hydrated backend store from Firestore (${Object.keys(snapshot.telegramSessions).length} Telegram sessions, ${snapshot.applyPackQueue.length} packs, ${Object.keys(snapshot.jobs).length} jobs).`
      );
    })
    .catch((err) => {
      console.warn('Firestore backend hydration warning:', err instanceof Error ? err.message : err);
    });
}

export function upsertJobs(newJobs: JobRecord[], ownerId: string): void {
  if (!ownerId || newJobs.length === 0) return;
  const store = loadStore();
  const stored: StoredJobRecord[] = [];
  for (const job of newJobs) {
    const rec: StoredJobRecord = { ...job, ownerId };
    store.jobs[scopedJobKey(job.dedupeKey, ownerId)] = rec;
    stored.push(rec);
  }
  persistStore(store);
  syncJobsToFirestore(stored);
}

export function getLastHuntSummary(ownerId: string): HuntSummary | null {
  if (!ownerId) return null;
  return loadStore().lastHuntSummariesByOwner[ownerId] ?? null;
}

export function setLastHuntSummary(summary: HuntSummary, ownerId: string): void {
  if (!ownerId) return;
  const store = loadStore();
  store.lastHuntSummariesByOwner[ownerId] = summary;
  persistStore(store);
  syncHuntSummaryToFirestore(ownerId, summary);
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
  syncTelegramSessionToFirestore(updated);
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

export function getLatestApplyPack(ownerId: string): LatestApplyPack | null {
  if (!ownerId) return null;
  const store = loadStore();
  const owned = store.applyPackQueue.find((item) => item.ownerId === ownerId);
  if (owned) return owned;
  if (store.latestApplyPack?.ownerId === ownerId) return store.latestApplyPack;
  return null;
}

export function setLatestApplyPack(entry: LatestApplyPack): void {
  recordApplyPack(entry);
}

export function recordApplyPack(entry: LatestApplyPack): LatestApplyPack {
  const ownerId = entry.ownerId?.trim();
  if (!ownerId) {
    throw new Error('recordApplyPack requires an ownerId for user isolation.');
  }
  const store = loadStore();
  const normalized: LatestApplyPack = {
    ...entry,
    ownerId,
    id: entry.id || `pack_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    status: entry.status ?? 'ready',
    createdAt: entry.createdAt || new Date().toISOString(),
  };
  store.latestApplyPack = normalized;

  const sameOwnerDeduped = store.applyPackQueue.filter(
    (item) =>
      item.ownerId === ownerId &&
      item.id !== normalized.id &&
      !(
        item.jobTitle === normalized.jobTitle &&
        item.company === normalized.company &&
        item.jobUrl === normalized.jobUrl
      )
  );
  const otherOwners = store.applyPackQueue.filter((item) => item.ownerId !== ownerId);

  const boundedOwnerQueue = [normalized, ...sameOwnerDeduped].slice(
    0,
    MAX_APPLY_PACK_QUEUE_PER_OWNER
  );
  store.applyPackQueue = [...boundedOwnerQueue, ...otherOwners].slice(
    0,
    MAX_TOTAL_APPLY_PACK_QUEUE
  );
  persistStore(store);
  syncApplyPackToFirestore(normalized);
  return normalized;
}

export function getApplyPackQueue(ownerId: string): LatestApplyPack[] {
  if (!ownerId) return [];
  const store = loadStore();
  const owned = store.applyPackQueue.filter((item) => item.ownerId === ownerId);
  if (owned.length > 0) return owned;
  if (store.latestApplyPack?.ownerId === ownerId) return [store.latestApplyPack];
  return [];
}

export function getApplyPackById(id: string, ownerId: string): LatestApplyPack | undefined {
  if (!ownerId) return undefined;
  const store = loadStore();
  return (
    store.applyPackQueue.find((item) => item.ownerId === ownerId && item.id === id) ??
    (store.latestApplyPack?.ownerId === ownerId && store.latestApplyPack?.id === id
      ? store.latestApplyPack
      : undefined)
  );
}

export function markApplyPackApplied(
  id: string | undefined,
  ownerId: string
): LatestApplyPack | null {
  if (!ownerId) return null;
  const store = loadStore();
  const now = new Date().toISOString();
  let updated: LatestApplyPack | null = null;

  const latestOwned = getLatestApplyPack(ownerId);
  const targetId = id || latestOwned?.id;
  if (!targetId) return null;

  store.applyPackQueue = store.applyPackQueue.map((item) => {
    if (item.ownerId === ownerId && item.id === targetId) {
      updated = { ...item, status: 'applied', appliedAt: now };
      return updated;
    }
    return item;
  });

  if (store.latestApplyPack?.ownerId === ownerId && store.latestApplyPack?.id === targetId) {
    updated = { ...store.latestApplyPack, status: 'applied', appliedAt: now };
    store.latestApplyPack = updated;
  }

  if (updated) {
    persistStore(store);
    syncApplyPackToFirestore(updated);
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
  const syncEntries: Array<{ fingerprint: string; entry: CachedScreeningEntry }> = [];
  for (const { fingerprint, screening } of entries) {
    const entry: CachedScreeningEntry = { screening, cachedAt: now };
    store.screeningCache[fingerprint] = entry;
    syncEntries.push({ fingerprint, entry });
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
  syncScreeningCacheToFirestore(syncEntries);
}

/**
 * Deletes backend job pool records, hunt summary, and apply packs owned by a single user.
 * Never affects other users' records.
 */
export function deleteUserBackendData(ownerId: string): {
  deletedJobs: number;
  deletedPacks: number;
  deletedSummary: boolean;
} {
  const cleanOwner = ownerId?.trim();
  if (!cleanOwner) {
    return { deletedJobs: 0, deletedPacks: 0, deletedSummary: false };
  }
  const store = loadStore();

  let deletedJobs = 0;
  for (const [key, job] of Object.entries(store.jobs)) {
    if (job.ownerId === cleanOwner) {
      delete store.jobs[key];
      deletedJobs += 1;
    }
  }

  const prevPackCount = store.applyPackQueue.length;
  store.applyPackQueue = store.applyPackQueue.filter((p) => p.ownerId !== cleanOwner);
  const deletedPacks = prevPackCount - store.applyPackQueue.length;

  if (store.latestApplyPack?.ownerId === cleanOwner) {
    store.latestApplyPack = store.applyPackQueue[0] ?? null;
  }

  let deletedSummary = false;
  if (cleanOwner in store.lastHuntSummariesByOwner) {
    delete store.lastHuntSummariesByOwner[cleanOwner];
    deletedSummary = true;
  }

  if (deletedJobs > 0 || deletedPacks > 0 || deletedSummary) {
    persistStore(store);
  }
  return { deletedJobs, deletedPacks, deletedSummary };
}

/** Test-only helper to reset in-memory store state between isolation unit tests. */
export function _resetStoreForTests(): void {
  state = createEmptyStore();
}

