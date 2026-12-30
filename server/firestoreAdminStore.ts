import crypto from 'node:crypto';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import type { HuntSummary } from '../shared/types.ts';
import { getFirebaseAdminApp, resolveFirebaseDatabaseId } from './auth.ts';
import type {
  CachedScreeningEntry,
  LatestApplyPack,
  StoredJobRecord,
  TelegramSession,
} from './store.ts';

export type AdminFirestoreStatus =
  | 'ready'
  | 'permission_denied'
  | 'unconfigured'
  | 'error'
  | 'checking';

let cachedDb: Firestore | null = null;
let status: AdminFirestoreStatus = 'checking';
let loggedPermissionHint = false;
let initPromise: Promise<AdminFirestoreStatus> | null = null;

function docIdHash(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 48);
}

function safeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || docIdHash(raw);
}

function getDb(): Firestore | null {
  if (cachedDb) return cachedDb;
  const app = getFirebaseAdminApp();
  if (!app) {
    status = 'unconfigured';
    return null;
  }
  const databaseId = resolveFirebaseDatabaseId();
  // CRITICAL: Pass the explicit Enterprise firestoreDatabaseId when set and not (default).
  cachedDb = databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  return cachedDb;
}

function handleAdminError(err: unknown, context: string): void {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: number | string })?.code;
  if (
    code === 7 ||
    code === 'permission-denied' ||
    /PERMISSION_DENIED|insufficient permissions/i.test(msg)
  ) {
    status = 'permission_denied';
    if (!loggedPermissionHint) {
      loggedPermissionHint = true;
      console.warn(
        `Firestore Admin SDK (${context}) returned PERMISSION_DENIED. Grant roles/datastore.user to the runtime service account on this Firebase project to enable durable backend persistence.`
      );
    }
    return;
  }
  status = 'error';
  console.warn(`Firestore Admin SDK (${context}) warning:`, msg);
}

export function getAdminFirestoreStatus(): AdminFirestoreStatus {
  if (process.env.VITEST) return 'unconfigured';
  return status;
}

export async function probeAdminFirestore(): Promise<AdminFirestoreStatus> {
  if (process.env.VITEST) {
    status = 'unconfigured';
    return status;
  }
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const db = getDb();
    if (!db) {
      status = 'unconfigured';
      return status;
    }
    try {
      await db.collection('serverMeta').doc('health').get();
      status = 'ready';
      return status;
    } catch (err) {
      handleAdminError(err, 'startup probe');
      return status;
    }
  })();
  return initPromise;
}

export interface HydratedBackendSnapshot {
  jobs: Record<string, StoredJobRecord>;
  lastHuntSummariesByOwner: Record<string, HuntSummary>;
  telegramSessions: Record<string, TelegramSession>;
  applyPackQueue: LatestApplyPack[];
  screeningCache: Record<string, CachedScreeningEntry>;
}

/**
 * Loads durable backend records from Firestore collections (blocked from clients by
 * default-deny firestore.rules). All authorization for these records is enforced on the
 * server by ownerId checks before returning any data.
 */
export async function hydrateFromAdminFirestore(): Promise<HydratedBackendSnapshot | null> {
  const ready = await probeAdminFirestore();
  if (ready !== 'ready') return null;
  const db = getDb();
  if (!db) return null;

  try {
    const [sessionsSnap, packsSnap, summariesSnap, jobsSnap, cacheSnap] = await Promise.all([
      db.collection('serverTelegramSessions').limit(200).get(),
      db.collection('serverApplyPacks').orderBy('createdAt', 'desc').limit(150).get(),
      db.collection('serverHuntSummaries').limit(200).get(),
      db.collection('serverJobs').orderBy('screenedAt', 'desc').limit(400).get(),
      db.collection('serverScreeningCache').limit(300).get(),
    ]);

    const telegramSessions: Record<string, TelegramSession> = {};
    for (const d of sessionsSnap.docs) {
      const data = d.data() as TelegramSession;
      if (data?.chatId) telegramSessions[data.chatId] = data;
    }

    const applyPackQueue: LatestApplyPack[] = [];
    for (const d of packsSnap.docs) {
      const data = d.data() as LatestApplyPack;
      if (data?.ownerId && data?.jobTitle) applyPackQueue.push(data);
    }

    const lastHuntSummariesByOwner: Record<string, HuntSummary> = {};
    for (const d of summariesSnap.docs) {
      const data = d.data() as { ownerId?: string; summary?: HuntSummary };
      if (data?.ownerId && data?.summary) {
        lastHuntSummariesByOwner[data.ownerId] = data.summary;
      }
    }

    const jobs: Record<string, StoredJobRecord> = {};
    for (const d of jobsSnap.docs) {
      const data = d.data() as StoredJobRecord & { _scopedKey?: string };
      if (data?.ownerId && data?.dedupeKey) {
        const key = data._scopedKey || `${data.ownerId}::${data.dedupeKey}`;
        const { _scopedKey: _ignored, ...clean } = data;
        jobs[key] = clean;
      }
    }

    const screeningCache: Record<string, CachedScreeningEntry> = {};
    for (const d of cacheSnap.docs) {
      const data = d.data() as CachedScreeningEntry & { _fingerprint?: string };
      if (data?._fingerprint && data?.screening) {
        screeningCache[data._fingerprint] = {
          screening: data.screening,
          cachedAt: data.cachedAt,
        };
      }
    }

    return {
      jobs,
      lastHuntSummariesByOwner,
      telegramSessions,
      applyPackQueue,
      screeningCache,
    };
  } catch (err) {
    handleAdminError(err, 'hydrate');
    return null;
  }
}

export function syncTelegramSessionToFirestore(session: TelegramSession): void {
  if (process.env.VITEST || status !== 'ready') return;
  const db = getDb();
  if (!db) return;
  void db
    .collection('serverTelegramSessions')
    .doc(safeId(session.chatId))
    .set(session)
    .catch((err) => handleAdminError(err, 'syncTelegramSession'));
}

export function syncApplyPackToFirestore(pack: LatestApplyPack): void {
  if (process.env.VITEST || status !== 'ready' || !pack.id || !pack.ownerId) return;
  const db = getDb();
  if (!db) return;
  void db
    .collection('serverApplyPacks')
    .doc(safeId(pack.id))
    .set(pack)
    .catch((err) => handleAdminError(err, 'syncApplyPack'));
}

export function syncHuntSummaryToFirestore(ownerId: string, summary: HuntSummary): void {
  if (process.env.VITEST || status !== 'ready' || !ownerId) return;
  const db = getDb();
  if (!db) return;
  void db
    .collection('serverHuntSummaries')
    .doc(safeId(ownerId))
    .set({ ownerId, summary })
    .catch((err) => handleAdminError(err, 'syncHuntSummary'));
}

export function syncJobsToFirestore(jobs: StoredJobRecord[]): void {
  if (process.env.VITEST || status !== 'ready' || jobs.length === 0) return;
  const db = getDb();
  if (!db) return;
  const batch = db.batch();
  for (const job of jobs.slice(0, 60)) {
    if (!job.ownerId) continue;
    const scopedKey = `${job.ownerId}::${job.dedupeKey}`;
    const ref = db.collection('serverJobs').doc(docIdHash(scopedKey));
    batch.set(ref, { ...job, _scopedKey: scopedKey });
  }
  void batch.commit().catch((err) => handleAdminError(err, 'syncJobs'));
}

export function syncScreeningCacheToFirestore(
  entries: Array<{ fingerprint: string; entry: CachedScreeningEntry }>
): void {
  if (process.env.VITEST || status !== 'ready' || entries.length === 0) return;
  const db = getDb();
  if (!db) return;
  const batch = db.batch();
  for (const { fingerprint, entry } of entries.slice(0, 60)) {
    const ref = db.collection('serverScreeningCache').doc(docIdHash(fingerprint));
    batch.set(ref, { ...entry, _fingerprint: fingerprint });
  }
  void batch.commit().catch((err) => handleAdminError(err, 'syncScreeningCache'));
}

export async function deleteUserDataFromFirestore(ownerId: string): Promise<boolean> {
  if (process.env.VITEST || status !== 'ready' || !ownerId.trim()) return false;
  const db = getDb();
  if (!db) return false;
  try {
    const [jobsSnap, packsSnap] = await Promise.all([
      db.collection('serverJobs').where('ownerId', '==', ownerId).limit(200).get(),
      db.collection('serverApplyPacks').where('ownerId', '==', ownerId).limit(200).get(),
    ]);
    const batch = db.batch();
    for (const d of jobsSnap.docs) batch.delete(d.ref);
    for (const d of packsSnap.docs) batch.delete(d.ref);
    batch.delete(db.collection('serverHuntSummaries').doc(safeId(ownerId)));
    await batch.commit();
    return true;
  } catch (err) {
    handleAdminError(err, 'deleteUserData');
    return false;
  }
}

