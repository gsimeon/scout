import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type express from 'express';
import { buildCoverLetterPdfBuffer, buildTailoredCvPdfBuffer } from '../server/services/pdf.ts';
import {
  extractFirstHttpUrl,
  filterAlertJobs,
  getDirectFormUrl,
  normalizeCommand,
  sanitizeErrorMessage,
} from '../server/services/telegramHelpers.ts';
import { requireAccessToken } from '../server/app.ts';
import { requireAuthenticatedUser, requireFirebaseUser } from '../server/auth.ts';
import { createRateLimiter } from '../server/middleware/rateLimit.ts';
import { apiErrorHandler, getRequestId } from '../server/middleware/requestContext.ts';
import { verifyTelegramSecret } from '../server/routes/telegram.ts';
import type { AlertPreferences, JobRecord, TailoredCV } from '../shared/types.ts';

function makeJob(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'job_1',
    dedupeKey: 'greenhouse:monzo:1',
    source: 'greenhouse',
    company: 'Monzo',
    title: 'Senior TypeScript Engineer',
    location: 'Remote',
    url: 'https://boards.greenhouse.io/monzo/jobs/123',
    description: 'Build reliable backend APIs with TypeScript and Node.js.',
    publishedAt: null,
    compensation: null,
    is_safe: true,
    scam_reason: null,
    work_mode: 'remote',
    eligibility_scope: 'global_remote',
    location_zone: null,
    clean_summary: 'Backend TypeScript role building banking APIs.',
    screenedAt: new Date().toISOString(),
    active: true,
    ...overrides,
  };
}

function makeMockReq(headers: Record<string, string> = {}): express.Request {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    header: (name: string) => lower[name.toLowerCase()],
  } as unknown as express.Request;
}

function makeMockRes() {
  const statusMock = vi.fn().mockReturnThis();
  const jsonMock = vi.fn().mockReturnThis();
  const setHeaderMock = vi.fn();
  return {
    res: { status: statusMock, json: jsonMock, setHeader: setHeaderMock } as unknown as express.Response,
    statusMock,
    jsonMock,
    setHeaderMock,
  };
}

describe('Shared PDF builders', () => {
  it('generates valid ATS CV PDF buffer with sanitized filename', () => {
    const cv: TailoredCV = {
      fullName: 'Ada Lovelace!',
      contactLine: 'ada@example.com · Lagos, Nigeria',
      headline: 'Senior Software Engineer',
      summary: 'Experienced engineer building scalable web platforms.',
      skills: ['TypeScript', 'Node.js', 'React'],
      experience: [
        {
          role: 'Staff Engineer',
          company: 'Acme Ltd',
          dates: '2022 - Present',
          location: 'Remote',
          bullets: ['Reduced API latency by 45% across payment endpoints.'],
        },
      ],
      education: [
        {
          degree: 'B.Sc. Computer Science',
          institution: 'University of Lagos',
          dates: '2018',
        },
      ],
    };
    const { buffer, fileName } = buildTailoredCvPdfBuffer(cv, 'Monzo / UK');
    expect(buffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(buffer.length).toBeGreaterThan(1000);
    expect(fileName).toBe('Ada_Lovelace_Monzo_UK_ATS_CV.pdf');
  });

  it('generates valid Cover Letter PDF buffer with Q&A appendix', () => {
    const { buffer, fileName } = buildCoverLetterPdfBuffer({
      fullName: 'Ada Lovelace',
      contactLine: 'ada@example.com · Remote',
      jobTitle: 'Backend Engineer',
      company: 'Linear Inc.',
      coverNote: 'I am excited to contribute to Linear with my TypeScript and API architecture experience.',
      whyThisRole: 'Linear sets the standard for fast, thoughtful product engineering.',
      smartAnswers: [
        {
          question: 'Describe a performance bottleneck you solved.',
          answer: 'Cut webhook processing p95 from 900ms to 140ms via batching.',
        },
      ],
    });
    expect(buffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(buffer.length).toBeGreaterThan(1000);
    expect(fileName).toBe('Ada_Lovelace_Linear_Inc_Cover_Letter.pdf');
  });
});

describe('Telegram pure helpers', () => {
  it('extracts first valid http/https URL and strips trailing punctuation', () => {
    expect(extractFirstHttpUrl('Check this role: https://jobs.lever.co/unlimit/abc-123.')).toBe(
      'https://jobs.lever.co/unlimit/abc-123'
    );
    expect(extractFirstHttpUrl('Not a link ftp://example.com/file')).toBeNull();
    expect(extractFirstHttpUrl('No URL here')).toBeNull();
  });

  it('normalizes direct application form URLs for Lever, Greenhouse, and Ashby', () => {
    expect(getDirectFormUrl('https://jobs.lever.co/unlimit/role-1')).toBe(
      'https://jobs.lever.co/unlimit/role-1/apply'
    );
    expect(getDirectFormUrl('https://boards.greenhouse.io/monzo/jobs/42')).toBe(
      'https://boards.greenhouse.io/monzo/jobs/42#app'
    );
    expect(getDirectFormUrl('https://jobs.ashbyhq.com/linear/role-9')).toBe(
      'https://jobs.ashbyhq.com/linear/role-9/application'
    );
    expect(getDirectFormUrl('https://example.com/careers')).toBe('https://example.com/careers');
  });

  it('normalizes bot commands with @botname suffix and punctuation', () => {
    expect(normalizeCommand('/MATCHES@ScoutJobBot, args')).toBe('/matches');
    expect(normalizeCommand('/prep! 123')).toBe('/prep');
    expect(normalizeCommand('hello world')).toBe('');
  });

  it('redacts Telegram bot token from error messages', () => {
    const token = '123456:TEST_TOKEN_SECRET';
    const msg = sanitizeErrorMessage(new Error(`Failed POST https://api.telegram.org/bot${token}/sendMessage`), token);
    expect(msg).not.toContain(token);
    expect(msg).toContain('[REDACTED]');
  });

  it('filters alert jobs by safety, seen IDs, work mode, restricted scope, keywords, and ranks ATS first', () => {
    const prefs: AlertPreferences = {
      enabled: true,
      greenhouseSlugs: 'monzo',
      leverSlugs: 'unlimit',
      ashbySlugs: 'linear',
      query: 'typescript',
      regionFocus: 'africa_friendly_remote',
      seenJobIds: ['seen_1'],
      lastAlertAt: null,
    };

    const jobs: JobRecord[] = [
      makeJob({ id: 'seen_1' }),
      makeJob({ id: 'scam_1', is_safe: false }),
      makeJob({ id: 'hybrid_1', work_mode: 'hybrid' }),
      makeJob({ id: 'restricted_1', eligibility_scope: 'restricted_remote' }),
      makeJob({ id: 'wrong_kw', title: 'Account Executive', clean_summary: 'Enterprise sales role.' }),
      makeJob({ id: 'remoteok_1', source: 'remoteok', title: 'TypeScript Developer' }),
      makeJob({ id: 'gh_1', source: 'greenhouse', title: 'TypeScript Engineer' }),
    ];

    const filtered = filterAlertJobs(jobs, {
      prefs,
      workModePreference: 'remote',
      includeRestricted: false,
      limit: 5,
    });
    expect(filtered.map((j) => j.id)).toEqual(['gh_1', 'remoteok_1']);

    const withRestricted = filterAlertJobs(jobs, {
      prefs,
      workModePreference: 'remote',
      includeRestricted: true,
      limit: 5,
    });
    expect(withRestricted.map((j) => j.id)).toContain('restricted_1');
  });
});

describe('SCOUT_ACCESS_TOKEN middleware', () => {
  const originalToken = process.env.SCOUT_ACCESS_TOKEN;

  afterEach(() => {
    if (originalToken === undefined) {
      delete process.env.SCOUT_ACCESS_TOKEN;
    } else {
      process.env.SCOUT_ACCESS_TOKEN = originalToken;
    }
  });

  it('allows requests when SCOUT_ACCESS_TOKEN is unset', () => {
    delete process.env.SCOUT_ACCESS_TOKEN;
    const next = vi.fn();
    const { res, statusMock } = makeMockRes();
    requireAccessToken(makeMockReq(), res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(statusMock).not.toHaveBeenCalled();
  });

  it('rejects missing or wrong token with 401 when SCOUT_ACCESS_TOKEN is set', () => {
    process.env.SCOUT_ACCESS_TOKEN = 'secret-access-token';
    const next = vi.fn();

    const missing = makeMockRes();
    requireAccessToken(makeMockReq(), missing.res, next);
    expect(missing.statusMock).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();

    const wrong = makeMockRes();
    requireAccessToken(makeMockReq({ authorization: 'Bearer wrong-token' }), wrong.res, next);
    expect(wrong.statusMock).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('accepts valid token via Authorization Bearer or X-Scout-Token header', () => {
    process.env.SCOUT_ACCESS_TOKEN = 'secret-access-token';
    const nextBearer = vi.fn();
    const resBearer = makeMockRes();
    requireAccessToken(
      makeMockReq({ authorization: 'Bearer secret-access-token' }),
      resBearer.res,
      nextBearer
    );
    expect(nextBearer).toHaveBeenCalledTimes(1);

    const nextHeader = vi.fn();
    const resHeader = makeMockRes();
    requireAccessToken(
      makeMockReq({ 'x-scout-token': 'secret-access-token' }),
      resHeader.res,
      nextHeader
    );
    expect(nextHeader).toHaveBeenCalledTimes(1);
  });
});

describe('production security safeguards', () => {
  const originalWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const originalVercel = process.env.VERCEL;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAccessToken = process.env.SCOUT_ACCESS_TOKEN;

  afterEach(() => {
    if (originalWebhookSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = originalWebhookSecret;
    if (originalVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = originalVercel;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalAccessToken === undefined) delete process.env.SCOUT_ACCESS_TOKEN;
    else process.env.SCOUT_ACCESS_TOKEN = originalAccessToken;
  });

  it('fails closed when TELEGRAM_WEBHOOK_SECRET is unset in production', () => {
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    process.env.VERCEL = '1';
    expect(verifyTelegramSecret(makeMockReq())).toBe('missing_secret');
  });

  it('rejects wrong or missing Telegram webhook secret header and accepts matching token', () => {
    process.env.TELEGRAM_WEBHOOK_SECRET = 'tg-secret-123';
    process.env.NODE_ENV = 'production';
    expect(verifyTelegramSecret(makeMockReq())).toBe('invalid');
    expect(
      verifyTelegramSecret(makeMockReq({ 'x-telegram-bot-api-secret-token': 'wrong' }))
    ).toBe('invalid');
    expect(
      verifyTelegramSecret(makeMockReq({ 'x-telegram-bot-api-secret-token': 'tg-secret-123' }))
    ).toBe('ok');
  });

  it('rejects unauthenticated requests on requireAuthenticatedUser when no token is provided', async () => {
    delete process.env.SCOUT_ACCESS_TOKEN;
    const next = vi.fn();
    const { res, statusMock } = makeMockRes();
    await requireAuthenticatedUser(makeMockReq(), res, next);
    expect(statusMock).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('assigns scoped extension_service identity for SCOUT_ACCESS_TOKEN on requireAuthenticatedUser', async () => {
    process.env.SCOUT_ACCESS_TOKEN = 'ext-sync-token';
    const next = vi.fn();
    const { res, statusMock } = makeMockRes();
    const req = makeMockReq({ 'x-scout-token': 'ext-sync-token' });
    await requireAuthenticatedUser(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(statusMock).not.toHaveBeenCalled();
    expect(req.user).toEqual({
      uid: 'service:extension',
      emailVerified: true,
      authMethod: 'access_token',
      role: 'extension_service',
    });
  });

  it('rejects shared SCOUT_ACCESS_TOKEN with 403 on personal requireFirebaseUser endpoints', async () => {
    process.env.SCOUT_ACCESS_TOKEN = 'ext-sync-token';
    const next = vi.fn();
    const { res, statusMock } = makeMockRes();
    await requireFirebaseUser(makeMockReq({ 'x-scout-token': 'ext-sync-token' }), res, next);
    expect(statusMock).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('isolates rate limit quotas per authenticated user uid even behind the same IP', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, keyPrefix: 'test-user' });
    const reqUserA = makeMockReq({ 'x-forwarded-for': '203.0.113.10' });
    reqUserA.user = { uid: 'uid_a', emailVerified: true, authMethod: 'firebase', role: 'user' };
    const reqUserB = makeMockReq({ 'x-forwarded-for': '203.0.113.10' });
    reqUserB.user = { uid: 'uid_b', emailVerified: true, authMethod: 'firebase', role: 'user' };

    const nextA1 = vi.fn();
    limiter(reqUserA, makeMockRes().res, nextA1);
    expect(nextA1).toHaveBeenCalledTimes(1);

    const resA2 = makeMockRes();
    const nextA2 = vi.fn();
    limiter(reqUserA, resA2.res, nextA2);
    expect(resA2.statusMock).toHaveBeenCalledWith(429);
    expect(nextA2).not.toHaveBeenCalled();

    const nextB1 = vi.fn();
    limiter(reqUserB, makeMockRes().res, nextB1);
    expect(nextB1).toHaveBeenCalledTimes(1);
  });

  it('keeps missing-screening fallbacks fail-closed in server/services/scout.ts', () => {
    const scoutCode = fs.readFileSync(
      path.resolve(process.cwd(), 'server/services/scout.ts'),
      'utf8'
    );
    expect(scoutCode).not.toMatch(/if\s*\(!screening\)\s*\{[\s\S]{0,200}is_safe:\s*true/);
    expect(scoutCode).toContain("verification_status: 'unverified_flagged'");
    expect(scoutCode).toContain("verification_status: s.is_safe ? 'ai_screened' : 'unverified_flagged'");
  });

  it('sanitizes X-Request-Id and returns consistent JSON without stack traces from apiErrorHandler', () => {
    const validReq = makeMockReq({ 'x-request-id': 'req_abc12345' });
    expect(getRequestId(validReq)).toBe('req_abc12345');

    const unsafeReq = makeMockReq({ 'x-request-id': 'bad\ninjected-header' });
    const generated = getRequestId(unsafeReq);
    expect(generated).not.toContain('\n');
    expect(generated.length).toBeGreaterThanOrEqual(8);

    const next = vi.fn();
    const { res, statusMock, jsonMock, setHeaderMock } = makeMockRes();
    apiErrorHandler(new Error('Internal DB detail should not leak'), validReq, res, next);
    expect(setHeaderMock).toHaveBeenCalledWith('X-Request-Id', 'req_abc12345');
    expect(statusMock).toHaveBeenCalledWith(500);
    expect(jsonMock).toHaveBeenCalledWith({
      error: 'Internal server error. Please try again.',
      code: 'INTERNAL_ERROR',
      requestId: 'req_abc12345',
    });
  });
});
