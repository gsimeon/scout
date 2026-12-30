import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobRecord, JobScreening, RawJob } from '../shared/types.ts';

const mockState = vi.hoisted(() => ({
  jobs: new Map<string, JobRecord>(),
  screeningCache: new Map<string, JobScreening>(),
  lastSummary: null as unknown,
  rawJobs: [] as RawJob[],
}));

vi.mock('../server/gemini.ts', () => ({
  generateStructuredJson: vi.fn(),
  extractTextWithGeminiDocument: vi.fn(),
}));

vi.mock('../server/services/fetcher.ts', () => ({
  fetchAllSources: vi.fn(async () => ({
    jobs: mockState.rawJobs,
    sources: [
      { source: 'greenhouse', label: 'Greenhouse', fetched: mockState.rawJobs.length, ok: true },
    ],
    totalFetched: mockState.rawJobs.length,
    fromCache: false,
  })),
}));

vi.mock('../server/store.ts', () => ({
  getAllJobs: vi.fn(() => Array.from(mockState.jobs.values())),
  getLastHuntSummary: vi.fn(() => mockState.lastSummary),
  hasDedupeKey: vi.fn((key: string) => mockState.jobs.has(key)),
  upsertJobs: vi.fn((records: JobRecord[]) => {
    for (const r of records) mockState.jobs.set(r.dedupeKey, r);
  }),
  setLastHuntSummary: vi.fn((summary: unknown) => {
    mockState.lastSummary = summary;
  }),
  getCachedScreening: vi.fn((fp: string) => mockState.screeningCache.get(fp) ?? null),
  setCachedScreenings: vi.fn((entries: Array<{ fingerprint: string; screening: JobScreening }>) => {
    for (const e of entries) mockState.screeningCache.set(e.fingerprint, e.screening);
  }),
  computePoolStats: vi.fn((jobs: JobRecord[]) => {
    let safeVerified = 0;
    let flaggedOrRestricted = 0;
    let scamCount = 0;
    let restrictedRemoteCount = 0;
    for (const j of jobs) {
      if (!j.is_safe) {
        scamCount++;
        flaggedOrRestricted++;
      } else if (j.eligibility_scope === 'restricted_remote') {
        restrictedRemoteCount++;
        flaggedOrRestricted++;
      } else {
        safeVerified++;
      }
    }
    return { safeVerified, flaggedOrRestricted, scamCount, restrictedRemoteCount };
  }),
}));

import { generateStructuredJson } from '../server/gemini.ts';
import {
  buildScreeningFingerprint,
  runApplyPack,
  runHunt,
  runMatch,
} from '../server/services/scout.ts';

function makeRawJob(overrides: Partial<RawJob> = {}): RawJob {
  return {
    id: 'job_1',
    dedupeKey: 'acme|senior engineer|remote',
    source: 'greenhouse',
    company: 'Acme',
    title: 'Senior Engineer',
    location: 'Remote',
    url: 'https://boards.greenhouse.io/acme/jobs/1',
    description: 'Build reliable backend APIs with TypeScript and Node.js.',
    publishedAt: '2026-12-28T00:00:00Z',
    compensation: null,
    ...overrides,
  };
}

describe('Scout core services integration', () => {
  beforeEach(() => {
    mockState.jobs.clear();
    mockState.screeningCache.clear();
    mockState.lastSummary = null;
    mockState.rawJobs = [];
    vi.mocked(generateStructuredJson).mockReset();
  });

  describe('runHunt', () => {
    it('screens new jobs via Gemini, caches screening results, and skips Gemini on cache hits', async () => {
      const job = makeRawJob();
      mockState.rawJobs = [job];

      vi.mocked(generateStructuredJson).mockResolvedValueOnce({
        screenings: [
          {
            id: job.id,
            is_safe: true,
            scam_reason: '',
            work_mode: 'remote',
            eligibility_scope: 'global_remote',
            location_zone: 'Worldwide',
            clean_summary: 'Build backend APIs. Requires TypeScript experience.',
          },
        ],
      });

      const firstHunt = await runHunt({ ownerId: 'test_user' });
      expect(generateStructuredJson).toHaveBeenCalledTimes(1);
      expect(firstHunt.summary.newScreened).toBe(1);
      expect(firstHunt.summary.safeVerified).toBe(1);
      expect(mockState.screeningCache.has(buildScreeningFingerprint(job))).toBe(true);

      // Re-run with an empty job pool but identical job content — screening cache should avoid Gemini call
      mockState.jobs.clear();
      const secondHunt = await runHunt({ ownerId: 'test_user' });
      expect(generateStructuredJson).toHaveBeenCalledTimes(1);
      expect(secondHunt.summary.newScreened).toBe(1);
      expect(secondHunt.jobs[0]?.clean_summary).toBe(
        'Build backend APIs. Requires TypeScript experience.'
      );
    });

    it('skips screening completely when jobs are already present in the pool', async () => {
      const job = makeRawJob();
      mockState.rawJobs = [job];
      mockState.jobs.set(job.dedupeKey, {
        ...job,
        is_safe: true,
        scam_reason: null,
        work_mode: 'remote',
        eligibility_scope: 'global_remote',
        location_zone: 'Worldwide',
        clean_summary: 'Already screened.',
        screenedAt: '2026-12-28T00:00:00Z',
        active: true,
      });

      const hunt = await runHunt({ ownerId: 'test_user' });
      expect(generateStructuredJson).not.toHaveBeenCalled();
      expect(hunt.summary.newScreened).toBe(0);
      expect(hunt.summary.totalInPool).toBe(1);
    });
  });

  describe('runMatch', () => {
    it('filters restricted remote roles, clamps scores 0-100, and sorts descending', async () => {
      const globalJob: JobRecord = {
        ...makeRawJob({ id: 'job_global', dedupeKey: 'a|eng|global', title: 'Backend Engineer' }),
        is_safe: true,
        scam_reason: null,
        work_mode: 'remote',
        eligibility_scope: 'global_remote',
        location_zone: 'Worldwide',
        clean_summary: 'Global remote backend role.',
        screenedAt: '2026-12-28T00:00:00Z',
        active: true,
      };
      const restrictedJob: JobRecord = {
        ...makeRawJob({ id: 'job_us', dedupeKey: 'b|eng|us', title: 'US Only Engineer' }),
        is_safe: true,
        scam_reason: null,
        work_mode: 'remote',
        eligibility_scope: 'restricted_remote',
        location_zone: 'United States',
        clean_summary: 'US-only remote role.',
        screenedAt: '2026-12-28T00:00:00Z',
        active: true,
      };
      const secondGlobal: JobRecord = {
        ...makeRawJob({ id: 'job_global_2', dedupeKey: 'c|eng|global', title: 'Platform Lead' }),
        is_safe: true,
        scam_reason: null,
        work_mode: 'remote',
        eligibility_scope: 'africa_friendly',
        location_zone: 'EMEA',
        clean_summary: 'EMEA platform role.',
        screenedAt: '2026-12-28T00:00:00Z',
        active: true,
      };
      mockState.jobs.set(globalJob.dedupeKey, globalJob);
      mockState.jobs.set(restrictedJob.dedupeKey, restrictedJob);
      mockState.jobs.set(secondGlobal.dedupeKey, secondGlobal);

      vi.mocked(generateStructuredJson).mockResolvedValueOnce({
        matches: [
          {
            job_id: 'job_global',
            match_score: 72,
            why_it_fits: 'Strong Node.js background.',
            watch_out: 'Limited Go experience.',
            gap_questions: ['Have you built high-throughput APIs?'],
          },
          {
            job_id: 'job_global_2',
            match_score: 145, // should clamp to 100
            why_it_fits: 'Matches platform leadership.',
            watch_out: 'Smaller team scale.',
            gap_questions: ['Share a migration you led.'],
          },
          {
            job_id: 'job_us', // filtered out so ignored
            match_score: 99,
            why_it_fits: 'Should be skipped.',
            watch_out: 'US only.',
            gap_questions: [],
          },
        ],
      });

      const result = await runMatch({
        ownerId: 'test_user',
        cvText: 'Experienced TypeScript and Node.js backend engineer with platform leadership.',
        workModePreference: 'remote',
        rejectionReasons: ['Wrong Level (Intern)'],
      });

      expect(result.filteredOutRestricted).toBe(true);
      expect(result.evaluatedCount).toBe(2);
      expect(result.matches.map((m) => m.job_id)).toEqual(['job_global_2', 'job_global']);
      expect(result.matches[0]?.match_score).toBe(100);
      expect(result.matches[1]?.match_score).toBe(72);

      const callArg = vi.mocked(generateStructuredJson).mock.calls[0]?.[0];
      expect(String(callArg?.input)).toContain('Wrong Level (Intern)');
    });

    it('returns empty matches without calling Gemini when pool is empty', async () => {
      const result = await runMatch({
        ownerId: 'test_user',
        cvText: 'Experienced engineer with full-stack TypeScript background and cloud ops.',
        workModePreference: 'remote',
        rejectionReasons: [],
      });
      expect(result.matches).toEqual([]);
      expect(result.evaluatedCount).toBe(0);
      expect(generateStructuredJson).not.toHaveBeenCalled();
    });
  });

  describe('runApplyPack', () => {
    it('passes gap Q&A and returns tailored CV, cover note, and form_fields', async () => {
      const fakePack = {
        tailored_cv: {
          fullName: 'Ada Lovelace',
          contactLine: 'ada@example.com | London',
          headline: 'Senior Backend Engineer',
          summary: 'Backend specialist.',
          skills: ['TypeScript', 'Node.js'],
          experience: [
            {
              role: 'Lead Engineer',
              company: 'Analytical Ltd',
              dates: '2021-2026',
              bullets: ['Built reliable APIs.'],
            },
          ],
          education: [
            {
              degree: 'BSc Mathematics',
              institution: 'University of London',
              dates: '2016-2020',
            },
          ],
        },
        cover_note:
          'I build dependable backend systems with TypeScript. My work at Analytical Ltd matches this role. I led the API reliability overhaul you described. I would welcome a quick conversation.',
        form_fields: {
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          phone: '',
          location: 'London',
          linkedinUrl: 'https://linkedin.com/in/adalovelace',
          githubUrl: '',
          portfolioUrl: '',
          whyThisRole: 'I enjoy building reliable developer tooling.',
          smartAnswers: [
            { question: 'Relevant API project?', answer: 'Led our TypeScript API platform.' },
          ],
        },
      };

      vi.mocked(generateStructuredJson).mockResolvedValueOnce(fakePack);

      const job = makeRawJob();
      const result = await runApplyPack({
        cvText: 'Ada Lovelace, ada@example.com, Lead Engineer at Analytical Ltd.',
        job: {
          title: job.title,
          company: job.company,
          location: job.location,
          clean_summary: 'Backend API role.',
          description: job.description,
          url: job.url,
        },
        gapQuestion: 'Tell us about an API overhaul.',
        gapAnswer: 'Cut p95 latency by 45%.',
      });

      expect(result).toEqual(fakePack);
      const callArg = vi.mocked(generateStructuredJson).mock.calls[0]?.[0];
      expect(String(callArg?.input)).toContain('Cut p95 latency by 45%.');
      expect(String(callArg?.input)).toContain('Ada Lovelace');
    });
  });
});
