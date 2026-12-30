import { beforeEach, describe, expect, it } from 'vitest';
import {
  _resetStoreForTests,
  deleteUserBackendData,
  getAllJobs,
  getApplyPackById,
  getApplyPackQueue,
  getJobById,
  getLastHuntSummary,
  getLatestApplyPack,
  hasDedupeKey,
  markApplyPackApplied,
  recordApplyPack,
  setLastHuntSummary,
  upsertJobs,
} from '../server/store.ts';
import type { ApplyPackResponse, HuntSummary, JobRecord } from '../shared/types.ts';

function makeJob(id: string, dedupeKey: string, title: string): JobRecord {
  return {
    id,
    dedupeKey,
    source: 'greenhouse',
    company: 'Acme Corp',
    title,
    location: 'Remote',
    url: `https://boards.greenhouse.io/acme/jobs/${id}`,
    description: 'TypeScript engineering role.',
    publishedAt: null,
    compensation: null,
    is_safe: true,
    scam_reason: null,
    work_mode: 'remote',
    eligibility_scope: 'global_remote',
    location_zone: null,
    clean_summary: `${title} at Acme Corp.`,
    verification_status: 'ai_screened',
    screenedAt: new Date().toISOString(),
    active: true,
  };
}

function makePack(title: string): ApplyPackResponse {
  return {
    tailored_cv: {
      fullName: 'Ada Tester',
      contactLine: 'ada@example.com',
      headline: title,
      summary: 'Experienced engineer.',
      skills: ['TypeScript'],
      experience: [],
      education: [],
    },
    cover_note: `Cover note for ${title}.`,
  };
}

describe('backend store multi-user isolation', () => {
  beforeEach(() => {
    _resetStoreForTests();
  });

  it('isolates jobs, dedupe checks, and hunt summaries per ownerId', () => {
    const jobA = makeJob('job_a', 'greenhouse:acme:1', 'Engineer for User A');
    const jobB = makeJob('job_b', 'greenhouse:acme:1', 'Engineer for User B');

    upsertJobs([jobA], 'user_a');
    expect(hasDedupeKey('greenhouse:acme:1', 'user_a')).toBe(true);
    expect(hasDedupeKey('greenhouse:acme:1', 'user_b')).toBe(false);

    upsertJobs([jobB], 'user_b');

    expect(getAllJobs('user_a').map((j) => j.id)).toEqual(['job_a']);
    expect(getAllJobs('user_b').map((j) => j.id)).toEqual(['job_b']);
    expect(getJobById('job_a', 'user_b')).toBeUndefined();
    expect(getJobById('job_b', 'user_a')).toBeUndefined();

    const summaryA: HuntSummary = {
      totalFetched: 12,
      newScreened: 1,
      safeVerified: 1,
      flaggedOrRestricted: 0,
      scamCount: 0,
      restrictedRemoteCount: 0,
      totalInPool: 1,
      sources: [],
      lastHuntAt: new Date().toISOString(),
    };
    setLastHuntSummary(summaryA, 'user_a');
    expect(getLastHuntSummary('user_a')?.totalFetched).toBe(12);
    expect(getLastHuntSummary('user_b')).toBeNull();
  });

  it('returns empty results when ownerId is blank', () => {
    upsertJobs([makeJob('job_x', 'k:1', 'Private Role')], 'user_a');
    expect(getAllJobs('')).toEqual([]);
    expect(getJobById('job_x', '')).toBeUndefined();
    expect(getApplyPackQueue('')).toEqual([]);
    expect(getLatestApplyPack('')).toBeNull();
  });

  it('isolates apply packs and prevents cross-user reads or mark-applied mutations', () => {
    const packA = recordApplyPack({
      ownerId: 'user_a',
      jobId: 'job_a',
      source: 'web',
      status: 'ready',
      jobTitle: 'Senior Engineer',
      company: 'Monzo',
      jobUrl: 'https://example.com/a',
      pack: makePack('Senior Engineer'),
      createdAt: new Date().toISOString(),
    });

    const packB = recordApplyPack({
      ownerId: 'telegram:999',
      jobId: 'job_b',
      chatId: '999',
      source: 'telegram',
      status: 'ready',
      jobTitle: 'Product Designer',
      company: 'Linear',
      jobUrl: 'https://example.com/b',
      pack: makePack('Product Designer'),
      createdAt: new Date().toISOString(),
    });

    expect(getLatestApplyPack('user_a')?.id).toBe(packA.id);
    expect(getLatestApplyPack('telegram:999')?.id).toBe(packB.id);
    expect(getLatestApplyPack('user_c')).toBeNull();

    expect(getApplyPackQueue('user_a').map((p) => p.id)).toEqual([packA.id]);
    expect(getApplyPackQueue('telegram:999').map((p) => p.id)).toEqual([packB.id]);

    expect(getApplyPackById(packA.id!, 'user_b')).toBeUndefined();
    expect(markApplyPackApplied(packA.id!, 'user_b')).toBeNull();
    expect(getApplyPackById(packA.id!, 'user_a')?.status).toBe('ready');

    const marked = markApplyPackApplied(packA.id!, 'user_a');
    expect(marked?.status).toBe('applied');
    expect(getApplyPackById(packB.id!, 'telegram:999')?.status).toBe('ready');
  });

  it('requires an explicit ownerId when recording an apply pack', () => {
    expect(() =>
      recordApplyPack({
        jobTitle: 'Orphan Role',
        company: 'NoOwner',
        jobUrl: 'https://example.com/orphan',
        pack: makePack('Orphan Role'),
        createdAt: new Date().toISOString(),
      })
    ).toThrow(/ownerId/);
  });

  it('deletes only the specified owner records during account cleanup', () => {
    upsertJobs([makeJob('job_a', 'gh:1', 'Role A')], 'user_a');
    upsertJobs([makeJob('job_b', 'gh:2', 'Role B')], 'user_b');
    recordApplyPack({
      ownerId: 'user_a',
      source: 'web',
      status: 'ready',
      jobTitle: 'Role A',
      company: 'Acme',
      jobUrl: 'https://example.com/a',
      pack: makePack('Role A'),
      createdAt: new Date().toISOString(),
    });
    recordApplyPack({
      ownerId: 'user_b',
      source: 'web',
      status: 'ready',
      jobTitle: 'Role B',
      company: 'Beta',
      jobUrl: 'https://example.com/b',
      pack: makePack('Role B'),
      createdAt: new Date().toISOString(),
    });
    const summary: HuntSummary = {
      totalFetched: 2,
      newScreened: 2,
      safeVerified: 2,
      flaggedOrRestricted: 0,
      scamCount: 0,
      restrictedRemoteCount: 0,
      totalInPool: 1,
      sources: [],
      lastHuntAt: new Date().toISOString(),
    };
    setLastHuntSummary(summary, 'user_a');
    setLastHuntSummary(summary, 'user_b');

    const result = deleteUserBackendData('user_a');
    expect(result).toEqual({
      deletedJobs: 1,
      deletedPacks: 1,
      deletedSummary: true,
    });

    expect(getAllJobs('user_a')).toEqual([]);
    expect(getApplyPackQueue('user_a')).toEqual([]);
    expect(getLastHuntSummary('user_a')).toBeNull();

    // User B remains completely intact
    expect(getAllJobs('user_b').map((j) => j.id)).toEqual(['job_b']);
    expect(getApplyPackQueue('user_b')).toHaveLength(1);
    expect(getLastHuntSummary('user_b')?.totalFetched).toBe(2);
  });
});
