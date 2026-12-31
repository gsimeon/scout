import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const PROJECT_ID = 'demo-scout-rules-test';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');

let testEnv: RulesTestEnvironment;

function makePrivateProfile(ownerId: string, overrides: Record<string, unknown> = {}) {
  return {
    ownerId,
    email: `${ownerId}@example.com`,
    cvText: 'Senior TypeScript engineer with React and Node.js experience.',
    cvLabel: 'Resume.pdf',
    workModePreference: 'remote',
    includeRestricted: false,
    translationTargetLanguage: 'English',
    rejectionReasons: ['Wrong Level'],
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function makeApplication(ownerId: string, overrides: Record<string, unknown> = {}) {
  return {
    ownerId,
    jobTitle: 'Backend Engineer',
    company: 'Acme Corp',
    jobUrl: 'https://boards.greenhouse.io/acme/jobs/123',
    source: 'web',
    status: 'ready',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function makeSavedJob(ownerId: string, overrides: Record<string, unknown> = {}) {
  return {
    ownerId,
    source: 'greenhouse',
    company: 'Acme Corp',
    title: 'Backend Engineer',
    location: 'Remote',
    url: 'https://boards.greenhouse.io/acme/jobs/123',
    cleanSummary: 'Build scalable APIs.',
    workMode: 'remote',
    eligibilityScope: 'global_remote',
    verificationStatus: 'ai_screened',
    isSafe: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

describe('firestore.rules emulator adversarial suite', () => {
  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: fs.readFileSync(RULES_PATH, 'utf8'),
        host: '127.0.0.1',
        port: 8080,
      },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  it('denies all unauthenticated reads, lists, and writes', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonDb, 'users', 'user_a')));
    await assertFails(getDoc(doc(anonDb, 'users', 'user_a', 'private', 'profile')));
    await assertFails(getDocs(collection(anonDb, 'users', 'user_a', 'applications')));
    await assertFails(getDocs(collection(anonDb, 'users', 'user_a', 'savedJobs')));
    await assertFails(
      setDoc(doc(anonDb, 'users', 'user_a', 'private', 'profile'), makePrivateProfile('user_a'))
    );
  });

  it('allows verified owners to CRUD their own profile, applications, and savedJobs', async () => {
    const aliceDb = testEnv
      .authenticatedContext('user_a', { email: 'alice@example.com', email_verified: true })
      .firestore();

    await assertSucceeds(
      setDoc(doc(aliceDb, 'users', 'user_a'), {
        ownerId: 'user_a',
        displayName: 'Alice',
        role: 'user',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(aliceDb, 'users', 'user_a')));
    // Deleting /users/{uid} directly is disallowed
    await assertFails(deleteDoc(doc(aliceDb, 'users', 'user_a')));

    await assertSucceeds(
      setDoc(doc(aliceDb, 'users', 'user_a', 'private', 'profile'), makePrivateProfile('user_a'))
    );
    await assertSucceeds(getDoc(doc(aliceDb, 'users', 'user_a', 'private', 'profile')));

    await assertSucceeds(
      setDoc(doc(aliceDb, 'users', 'user_a', 'applications', 'app_1'), makeApplication('user_a'))
    );
    const apps = await assertSucceeds(getDocs(collection(aliceDb, 'users', 'user_a', 'applications')));
    expect(apps.size).toBe(1);

    await assertSucceeds(
      updateDoc(doc(aliceDb, 'users', 'user_a', 'applications', 'app_1'), {
        status: 'applied',
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(deleteDoc(doc(aliceDb, 'users', 'user_a', 'applications', 'app_1')));

    await assertSucceeds(
      setDoc(doc(aliceDb, 'users', 'user_a', 'savedJobs', 'job_1'), makeSavedJob('user_a'))
    );
    const saved = await assertSucceeds(getDocs(collection(aliceDb, 'users', 'user_a', 'savedJobs')));
    expect(saved.size).toBe(1);
    await assertSucceeds(deleteDoc(doc(aliceDb, 'users', 'user_a', 'savedJobs', 'job_1')));
    await assertSucceeds(deleteDoc(doc(aliceDb, 'users', 'user_a', 'private', 'profile')));
  });

  it('blocks cross-user reads, lists, updates, and deletes', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'users', 'user_a', 'private', 'profile'), makePrivateProfile('user_a'));
      await setDoc(doc(db, 'users', 'user_a', 'applications', 'app_1'), makeApplication('user_a'));
      await setDoc(doc(db, 'users', 'user_a', 'savedJobs', 'job_1'), makeSavedJob('user_a'));
    });

    const bobDb = testEnv
      .authenticatedContext('user_b', { email: 'bob@example.com', email_verified: true })
      .firestore();

    await assertFails(getDoc(doc(bobDb, 'users', 'user_a', 'private', 'profile')));
    await assertFails(getDocs(collection(bobDb, 'users', 'user_a', 'applications')));
    await assertFails(getDocs(collection(bobDb, 'users', 'user_a', 'savedJobs')));
    await assertFails(
      updateDoc(doc(bobDb, 'users', 'user_a', 'applications', 'app_1'), {
        status: 'rejected',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(deleteDoc(doc(bobDb, 'users', 'user_a', 'applications', 'app_1')));
    await assertFails(deleteDoc(doc(bobDb, 'users', 'user_a', 'savedJobs', 'job_1')));
    await assertFails(deleteDoc(doc(bobDb, 'users', 'user_a', 'private', 'profile')));
  });

  it('blocks writes when email_verified is false', async () => {
    const unverifiedDb = testEnv
      .authenticatedContext('user_u', { email: 'unverified@example.com', email_verified: false })
      .firestore();

    await assertFails(
      setDoc(doc(unverifiedDb, 'users', 'user_u', 'private', 'profile'), makePrivateProfile('user_u'))
    );
    await assertFails(
      setDoc(doc(unverifiedDb, 'users', 'user_u', 'applications', 'app_1'), makeApplication('user_u'))
    );
    await assertFails(
      setDoc(doc(unverifiedDb, 'users', 'user_u', 'savedJobs', 'job_1'), makeSavedJob('user_u'))
    );
  });

  it('prevents privilege escalation, forged verification badges, and oversized/extra fields', async () => {
    const aliceDb = testEnv
      .authenticatedContext('user_a', { email: 'alice@example.com', email_verified: true })
      .firestore();

    // Cannot create admin doc or escalate role
    await assertFails(setDoc(doc(aliceDb, 'admins', 'user_a'), { active: true }));
    await assertFails(
      setDoc(doc(aliceDb, 'users', 'user_a'), {
        ownerId: 'user_a',
        displayName: 'Alice',
        role: 'admin',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Cannot forge server-verified badge on create
    await assertFails(
      setDoc(
        doc(aliceDb, 'users', 'user_a', 'savedJobs', 'forged_job'),
        makeSavedJob('user_a', { verificationStatus: 'verified' })
      )
    );

    // Create valid ai_screened job, then verify client cannot flip verificationStatus or isSafe
    await assertSucceeds(
      setDoc(doc(aliceDb, 'users', 'user_a', 'savedJobs', 'job_1'), makeSavedJob('user_a'))
    );
    await assertFails(
      updateDoc(doc(aliceDb, 'users', 'user_a', 'savedJobs', 'job_1'), {
        verificationStatus: 'verified',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(aliceDb, 'users', 'user_a', 'savedJobs', 'job_1'), {
        isSafe: false,
        updatedAt: serverTimestamp(),
      })
    );

    // Oversized CV (>30,000 chars) and unexpected fields are rejected
    await assertFails(
      setDoc(
        doc(aliceDb, 'users', 'user_a', 'private', 'profile'),
        makePrivateProfile('user_a', { cvText: 'x'.repeat(30_001) })
      )
    );
    await assertFails(
      setDoc(
        doc(aliceDb, 'users', 'user_a', 'private', 'profile'),
        makePrivateProfile('user_a', { unexpectedField: 'boom' })
      )
    );
  });

  it('denies all client access to server-only backend collections', async () => {
    const aliceDb = testEnv
      .authenticatedContext('user_a', { email: 'alice@example.com', email_verified: true })
      .firestore();

    for (const col of [
      'serverJobs',
      'serverApplyPacks',
      'serverTelegramSessions',
      'serverHuntSummaries',
      'serverScreeningCache',
    ]) {
      await assertFails(getDoc(doc(aliceDb, col, 'doc_1')));
      await assertFails(getDocs(collection(aliceDb, col)));
      await assertFails(setDoc(doc(aliceDb, col, 'doc_1'), { ownerId: 'user_a' }));
    }
  });
});
