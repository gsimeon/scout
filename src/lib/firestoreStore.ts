import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import type {
  ApplicationStatus,
  EligibilityScope,
  JobRecord,
  JobSource,
  VerificationStatus,
  WorkMode,
  WorkModePreference,
} from '../../shared/types';
import { db, handleFirestoreError, OperationType } from './firebase';

const VALID_SOURCES = new Set<JobSource>([
  'greenhouse',
  'lever',
  'ashby',
  'remotive',
  'weworkremotely',
  'jobicy',
  'remoteok',
  'arbeitnow',
  'manual',
  'web_search',
]);

const VALID_WORK_MODES = new Set<WorkMode>(['remote', 'hybrid', 'onsite']);
const VALID_ELIGIBILITY = new Set<EligibilityScope>([
  'global_remote',
  'africa_friendly',
  'restricted_remote',
  'local',
]);
const VALID_APP_STATUSES = new Set<ApplicationStatus>([
  'saved',
  'ready',
  'applied',
  'interview',
  'offer',
  'rejected',
]);

export interface StoredPrivateProfile {
  ownerId: string;
  email?: string;
  cvText: string;
  cvLabel?: string;
  workModePreference: WorkModePreference;
  includeRestricted: boolean;
  translationTargetLanguage: string;
  rejectionReasons: string[];
  updatedAt?: Timestamp;
}

export interface StoredApplicationRecord {
  id: string;
  ownerId: string;
  jobId?: string;
  jobTitle: string;
  company: string;
  jobUrl: string;
  source: 'web' | 'telegram' | 'extension';
  status: ApplicationStatus;
  headline?: string;
  coverNote?: string;
  notes?: string;
  appliedAt?: string;
  interviewDate?: string;
  followUpDate?: string;
  createdAt?: string;
  updatedAt?: string;
}

export function toSafeFirestoreId(raw: string, fallbackPrefix = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 120);
  if (cleaned.length >= 1) return cleaned;
  return `${fallbackPrefix}_${Date.now()}`;
}

function clampStr(value: string | undefined | null, maxLen: number): string {
  return (value ?? '').trim().slice(0, maxLen);
}

function timestampToIso(ts: unknown): string | undefined {
  if (!ts) return undefined;
  if (typeof ts === 'string') return ts;
  if (typeof (ts as Timestamp).toDate === 'function') {
    try {
      return (ts as Timestamp).toDate().toISOString();
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function loadUserPrivateData(uid: string): Promise<StoredPrivateProfile | null> {
  const path = `users/${uid}/private/profile`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'private', 'profile'));
    if (!snap.exists()) return null;
    return snap.data() as StoredPrivateProfile;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveUserPrivateData(
  uid: string,
  patch: Partial<Omit<StoredPrivateProfile, 'ownerId' | 'updatedAt'>>
): Promise<void> {
  const path = `users/${uid}/private/profile`;
  try {
    const ref = doc(db, 'users', uid, 'private', 'profile');
    const existing = await getDoc(ref);
    const current = existing.exists() ? (existing.data() as Partial<StoredPrivateProfile>) : {};

    const reasonsSource = patch.rejectionReasons ?? current.rejectionReasons ?? [];
    const safeReasons = reasonsSource
      .map((r) => clampStr(String(r), 200))
      .filter(Boolean)
      .slice(0, 40);

    const payload: Record<string, unknown> = {
      ownerId: uid,
      cvText: clampStr(patch.cvText ?? current.cvText ?? '', 30000),
      workModePreference: (['remote', 'hybrid', 'any'].includes(
        patch.workModePreference ?? current.workModePreference ?? 'remote'
      )
        ? (patch.workModePreference ?? current.workModePreference ?? 'remote')
        : 'remote') as WorkModePreference,
      includeRestricted: Boolean(patch.includeRestricted ?? current.includeRestricted ?? false),
      translationTargetLanguage: clampStr(
        patch.translationTargetLanguage ?? current.translationTargetLanguage ?? 'English',
        60
      ) || 'English',
      rejectionReasons: safeReasons,
      updatedAt: serverTimestamp(),
    };

    const email = clampStr(patch.email ?? current.email, 254);
    if (email) payload.email = email;
    const cvLabel = clampStr(patch.cvLabel ?? current.cvLabel, 200);
    if (cvLabel) payload.cvLabel = cvLabel;

    if (!existing.exists()) {
      await setDoc(ref, payload);
    } else {
      await updateDoc(ref, {
        ...(email ? { email } : {}),
        cvText: payload.cvText,
        ...(cvLabel ? { cvLabel } : {}),
        workModePreference: payload.workModePreference,
        includeRestricted: payload.includeRestricted,
        translationTargetLanguage: payload.translationTargetLanguage,
        rejectionReasons: payload.rejectionReasons,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function listApplications(uid: string): Promise<StoredApplicationRecord[]> {
  const path = `users/${uid}/applications`;
  try {
    const q = query(
      collection(db, 'users', uid, 'applications'),
      orderBy('updatedAt', 'desc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? uid),
        jobId: typeof data.jobId === 'string' ? data.jobId : undefined,
        jobTitle: String(data.jobTitle ?? ''),
        company: String(data.company ?? ''),
        jobUrl: String(data.jobUrl ?? ''),
        source: (['web', 'telegram', 'extension'].includes(data.source) ? data.source : 'web') as
          | 'web'
          | 'telegram'
          | 'extension',
        status: (VALID_APP_STATUSES.has(data.status) ? data.status : 'ready') as ApplicationStatus,
        headline: typeof data.headline === 'string' ? data.headline : undefined,
        coverNote: typeof data.coverNote === 'string' ? data.coverNote : undefined,
        notes: typeof data.notes === 'string' ? data.notes : undefined,
        appliedAt: typeof data.appliedAt === 'string' ? data.appliedAt : undefined,
        interviewDate: typeof data.interviewDate === 'string' ? data.interviewDate : undefined,
        followUpDate: typeof data.followUpDate === 'string' ? data.followUpDate : undefined,
        createdAt: timestampToIso(data.createdAt),
        updatedAt: timestampToIso(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function upsertApplication(
  uid: string,
  input: {
    id?: string;
    jobId?: string;
    jobTitle: string;
    company: string;
    jobUrl: string;
    source: 'web' | 'telegram' | 'extension';
    status: ApplicationStatus;
    headline?: string;
    coverNote?: string;
    notes?: string;
    appliedAt?: string;
    interviewDate?: string;
    followUpDate?: string;
  }
): Promise<string> {
  const docId = toSafeFirestoreId(
    input.id || input.jobId || `${input.company}_${input.jobTitle}`,
    'app'
  );
  const path = `users/${uid}/applications/${docId}`;
  try {
    const ref = doc(db, 'users', uid, 'applications', docId);
    const existing = await getDoc(ref);

    const safeStatus: ApplicationStatus = VALID_APP_STATUSES.has(input.status)
      ? input.status
      : 'ready';
    const safeHeadline = clampStr(input.headline, 280);
    const safeCoverNote = clampStr(input.coverNote, 5000);
    const safeNotes = clampStr(input.notes, 4000);
    const safeAppliedAt = clampStr(input.appliedAt, 64);
    const safeInterviewDate = clampStr(input.interviewDate, 64);
    const safeFollowUpDate = clampStr(input.followUpDate, 64);

    if (!existing.exists()) {
      const payload: Record<string, unknown> = {
        ownerId: uid,
        jobTitle: clampStr(input.jobTitle, 220) || 'Untitled Role',
        company: clampStr(input.company, 160) || 'Unknown Company',
        jobUrl: clampStr(input.jobUrl, 1000),
        source: ['web', 'telegram', 'extension'].includes(input.source) ? input.source : 'web',
        status: safeStatus,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const safeJobId = clampStr(input.jobId, 160);
      if (safeJobId) payload.jobId = safeJobId;
      if (safeHeadline) payload.headline = safeHeadline;
      if (safeCoverNote) payload.coverNote = safeCoverNote;
      if (safeNotes) payload.notes = safeNotes;
      if (safeAppliedAt) payload.appliedAt = safeAppliedAt;
      if (safeInterviewDate) payload.interviewDate = safeInterviewDate;
      if (safeFollowUpDate) payload.followUpDate = safeFollowUpDate;
      await setDoc(ref, payload);
    } else {
      const updatePayload: Record<string, unknown> = {
        status: safeStatus,
        updatedAt: serverTimestamp(),
      };
      if (input.headline !== undefined) updatePayload.headline = safeHeadline;
      if (input.coverNote !== undefined) updatePayload.coverNote = safeCoverNote;
      if (input.notes !== undefined) updatePayload.notes = safeNotes;
      if (input.appliedAt !== undefined) updatePayload.appliedAt = safeAppliedAt;
      if (input.interviewDate !== undefined) updatePayload.interviewDate = safeInterviewDate;
      if (input.followUpDate !== undefined) updatePayload.followUpDate = safeFollowUpDate;
      await updateDoc(ref, updatePayload);
    }
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateApplication(
  uid: string,
  applicationId: string,
  patch: {
    status?: ApplicationStatus;
    notes?: string;
    appliedAt?: string;
    interviewDate?: string;
    followUpDate?: string;
    headline?: string;
    coverNote?: string;
  }
): Promise<void> {
  const docId = toSafeFirestoreId(applicationId, 'app');
  const path = `users/${uid}/applications/${docId}`;
  try {
    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (patch.status !== undefined && VALID_APP_STATUSES.has(patch.status)) {
      payload.status = patch.status;
    }
    if (patch.notes !== undefined) payload.notes = clampStr(patch.notes, 4000);
    if (patch.appliedAt !== undefined) payload.appliedAt = clampStr(patch.appliedAt, 64);
    if (patch.interviewDate !== undefined) {
      payload.interviewDate = clampStr(patch.interviewDate, 64);
    }
    if (patch.followUpDate !== undefined) {
      payload.followUpDate = clampStr(patch.followUpDate, 64);
    }
    if (patch.headline !== undefined) payload.headline = clampStr(patch.headline, 280);
    if (patch.coverNote !== undefined) payload.coverNote = clampStr(patch.coverNote, 5000);

    await updateDoc(doc(db, 'users', uid, 'applications', docId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteApplication(uid: string, applicationId: string): Promise<void> {
  const docId = toSafeFirestoreId(applicationId, 'app');
  const path = `users/${uid}/applications/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'applications', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function listSavedJobs(uid: string): Promise<JobRecord[]> {
  const path = `users/${uid}/savedJobs`;
  try {
    const q = query(
      collection(db, 'users', uid, 'savedJobs'),
      orderBy('updatedAt', 'desc'),
      limit(120)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const source = VALID_SOURCES.has(data.source) ? (data.source as JobSource) : 'manual';
      const workMode = VALID_WORK_MODES.has(data.workMode) ? (data.workMode as WorkMode) : 'remote';
      const eligibility = VALID_ELIGIBILITY.has(data.eligibilityScope)
        ? (data.eligibilityScope as EligibilityScope)
        : 'global_remote';
      const verificationStatus: VerificationStatus =
        data.verificationStatus === 'verified' ||
        data.verificationStatus === 'ai_screened' ||
        data.verificationStatus === 'unverified_flagged'
          ? data.verificationStatus
          : data.isSafe
            ? 'ai_screened'
            : 'unverified_flagged';

      return {
        id: d.id,
        dedupeKey: d.id,
        source,
        company: String(data.company ?? 'Unknown Company'),
        title: String(data.title ?? 'Untitled Role'),
        location: String(data.location ?? 'Not specified'),
        url: String(data.url ?? ''),
        description: String(data.cleanSummary ?? ''),
        clean_summary: String(data.cleanSummary ?? ''),
        work_mode: workMode,
        eligibility_scope: eligibility,
        location_zone: null,
        is_safe: Boolean(data.isSafe),
        scam_reason: typeof data.scamReason === 'string' && data.scamReason ? data.scamReason : null,
        verification_status: verificationStatus,
        publishedAt: null,
        compensation: null,
        screenedAt: timestampToIso(data.updatedAt) ?? new Date().toISOString(),
        active: true,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveJobsBatch(
  uid: string,
  jobs: JobRecord[],
  existingIds: Set<string> = new Set()
): Promise<number> {
  const toCreate = jobs
    .map((job) => ({ job, docId: toSafeFirestoreId(job.id, 'job') }))
    .filter(({ docId }) => !existingIds.has(docId))
    .slice(0, 60);

  if (toCreate.length === 0) return 0;

  const path = `users/${uid}/savedJobs`;
  try {
    const batch = writeBatch(db);
    let written = 0;
    for (const { job, docId } of toCreate) {
      const ref = doc(db, 'users', uid, 'savedJobs', docId);
      // Client SDK rules forbid setting verificationStatus == 'verified' (server-only claim).
      const rawStatus: VerificationStatus =
        job.verification_status === 'unverified_flagged' || !job.is_safe
          ? 'unverified_flagged'
          : 'ai_screened';

      const payload: Record<string, unknown> = {
        ownerId: uid,
        source: VALID_SOURCES.has(job.source) ? job.source : 'manual',
        company: clampStr(job.company, 160) || 'Unknown Company',
        title: clampStr(job.title, 220) || 'Untitled Role',
        location: clampStr(job.location, 200),
        url: clampStr(job.url, 1000),
        cleanSummary: clampStr(job.clean_summary || job.description, 1200),
        workMode: VALID_WORK_MODES.has(job.work_mode) ? job.work_mode : 'remote',
        eligibilityScope: VALID_ELIGIBILITY.has(job.eligibility_scope)
          ? job.eligibility_scope
          : 'global_remote',
        verificationStatus: rawStatus,
        isSafe: rawStatus === 'unverified_flagged' ? false : Boolean(job.is_safe),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const scamReason = clampStr(job.scam_reason, 500);
      if (scamReason) payload.scamReason = scamReason;

      batch.set(ref, payload);
      written += 1;
    }
    await batch.commit();
    return written;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteUserCvData(uid: string): Promise<void> {
  const path = `users/${uid}/private/profile`;
  try {
    const ref = doc(db, 'users', uid, 'private', 'profile');
    const existing = await getDoc(ref);
    if (!existing.exists()) return;
    await updateDoc(ref, {
      cvText: '',
      cvLabel: '',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteAllUserData(uid: string): Promise<{
  deletedProfile: boolean;
  deletedApplications: number;
  deletedSavedJobs: number;
}> {
  let deletedProfile = false;
  let deletedApplications = 0;
  let deletedSavedJobs = 0;

  const profilePath = `users/${uid}/private/profile`;
  try {
    const profileRef = doc(db, 'users', uid, 'private', 'profile');
    const profileSnap = await getDoc(profileRef);
    if (profileSnap.exists()) {
      await deleteDoc(profileRef);
      deletedProfile = true;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, profilePath);
  }

  // Delete user subcollections in bounded batches (max 5 passes each)
  for (let pass = 0; pass < 5; pass++) {
    const path = `users/${uid}/applications`;
    try {
      const snap = await getDocs(query(collection(db, 'users', uid, 'applications'), limit(100)));
      if (snap.empty) break;
      const batch = writeBatch(db);
      for (const d of snap.docs) batch.delete(d.ref);
      await batch.commit();
      deletedApplications += snap.docs.length;
      if (snap.docs.length < 100) break;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }

  for (let pass = 0; pass < 5; pass++) {
    const path = `users/${uid}/savedJobs`;
    try {
      const snap = await getDocs(query(collection(db, 'users', uid, 'savedJobs'), limit(120)));
      if (snap.empty) break;
      const batch = writeBatch(db);
      for (const d of snap.docs) batch.delete(d.ref);
      await batch.commit();
      deletedSavedJobs += snap.docs.length;
      if (snap.docs.length < 120) break;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }

  return { deletedProfile, deletedApplications, deletedSavedJobs };
}

