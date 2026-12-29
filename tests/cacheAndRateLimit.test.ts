import type { NextFunction, Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRateLimiter } from '../server/middleware/rateLimit.ts';
import {
  clearFetchCache,
  fetchAllSources,
  isPrivateOrLocalHostname,
  parseSlugs,
} from '../server/services/fetcher.ts';

function createMockReq(ip: string, forwardedFor?: string): Request {
  return {
    ip,
    socket: { remoteAddress: ip },
    header: (name: string) => {
      if (name.toLowerCase() === 'x-forwarded-for') return forwardedFor;
      return undefined;
    },
  } as unknown as Request;
}

function createMockRes() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let body: unknown = null;
  const res = {
    setHeader(key: string, value: string) {
      headers.set(key.toLowerCase(), value);
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  };
  return {
    res: res as unknown as Response,
    getStatus: () => statusCode,
    getBody: () => body as Record<string, unknown>,
    getHeader: (key: string) => headers.get(key.toLowerCase()),
  };
}

describe('createRateLimiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows requests up to max, then returns 429 with Retry-After header', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, keyPrefix: 'test' });
    const req = createMockReq('203.0.113.10');
    const next = vi.fn() as unknown as NextFunction;

    const r1 = createMockRes();
    limiter(req, r1.res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(r1.getHeader('x-ratelimit-remaining')).toBe('1');

    const r2 = createMockRes();
    limiter(req, r2.res, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(r2.getHeader('x-ratelimit-remaining')).toBe('0');

    const r3 = createMockRes();
    limiter(req, r3.res, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(r3.getStatus()).toBe(429);
    expect(Number(r3.getHeader('retry-after'))).toBeGreaterThan(0);
    expect(r3.getBody().retryAfterSeconds).toBeGreaterThan(0);

    // Advance past window — client should be allowed again
    vi.advanceTimersByTime(60_001);
    const r4 = createMockRes();
    limiter(req, r4.res, next);
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('tracks clients independently via x-forwarded-for first IP', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, keyPrefix: 'ip-test' });
    const next = vi.fn() as unknown as NextFunction;

    limiter(createMockReq('10.0.0.1', '198.51.100.1, 10.0.0.1'), createMockRes().res, next);
    limiter(createMockReq('10.0.0.1', '198.51.100.2, 10.0.0.1'), createMockRes().res, next);
    expect(next).toHaveBeenCalledTimes(2);

    const blocked = createMockRes();
    limiter(createMockReq('10.0.0.1', '198.51.100.1, 10.0.0.1'), blocked.res, next);
    expect(blocked.getStatus()).toBe(429);
  });
});

describe('fetchAllSources caching', () => {
  beforeEach(() => {
    clearFetchCache();
    process.env.JOB_FETCH_CACHE_TTL_MS = '60000';
  });

  afterEach(() => {
    clearFetchCache();
    delete process.env.JOB_FETCH_CACHE_TTL_MS;
    vi.unstubAllGlobals();
  });

  function mockUpstreamFetch() {
    return vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('boards-api.greenhouse.io')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                title: 'Senior Engineer',
                absolute_url: 'https://boards.greenhouse.io/acme/jobs/1',
                location: { name: 'Remote' },
                content: '<p>Build TypeScript services.</p>',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('weworkremotely.com')) {
        return new Response('<rss><channel></channel></rss>', {
          status: 200,
          headers: { 'Content-Type': 'application/xml' },
        });
      }
      if (url.includes('api.lever.co')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('remoteok.com')) {
        return new Response(JSON.stringify([{ legal: 'notice' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('arbeitnow.com')) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('jobicy.com')) {
        return new Response(JSON.stringify({ jobs: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ jobs: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
  }

  it('caches results across normalized slug order and bypasses when forceRefresh is true', async () => {
    const fetchMock = mockUpstreamFetch();
    vi.stubGlobal('fetch', fetchMock);

    const first = await fetchAllSources({
      greenhouseSlugs: 'beta,alpha',
      leverSlugs: 'unlimit',
      ashbySlugs: 'linear',
    });
    expect(first.fromCache).toBe(false);
    expect(first.totalFetched).toBeGreaterThan(0);
    const firstCallCount = fetchMock.mock.calls.length;

    const second = await fetchAllSources({
      greenhouseSlugs: 'alpha, beta',
      leverSlugs: 'unlimit',
      ashbySlugs: 'linear',
    });
    expect(second.fromCache).toBe(true);
    expect(fetchMock.mock.calls.length).toBe(firstCallCount);

    const refreshed = await fetchAllSources({
      greenhouseSlugs: 'alpha,beta',
      leverSlugs: 'unlimit',
      ashbySlugs: 'linear',
      forceRefresh: true,
    });
    expect(refreshed.fromCache).toBe(false);
    expect(fetchMock.mock.calls.length).toBe(firstCallCount * 2);
  });

  it('deduplicates concurrent in-flight fetches for the same key', async () => {
    const fetchMock = mockUpstreamFetch();
    vi.stubGlobal('fetch', fetchMock);

    const [a, b] = await Promise.all([
      fetchAllSources({ greenhouseSlugs: 'monzo', leverSlugs: 'unlimit', ashbySlugs: 'linear' }),
      fetchAllSources({ greenhouseSlugs: 'monzo', leverSlugs: 'unlimit', ashbySlugs: 'linear' }),
    ]);
    expect(a.totalFetched).toBe(b.totalFetched);
    // 3 ATS slugs + remotive + wwr + jobicy + remoteok + arbeitnow = 8 upstream calls shared across both callers
    expect(fetchMock.mock.calls.length).toBe(8);
  });
});

describe('ATS URL slug parsing & SSRF hostname checks', () => {
  it('extracts slugs from full Greenhouse, Lever, and Ashby board URLs', () => {
    expect(
      parseSlugs(
        'https://boards.greenhouse.io/monzo, https://jobs.lever.co/unlimit, https://jobs.ashbyhq.com/linear, stripe',
        []
      )
    ).toEqual(['monzo', 'unlimit', 'linear', 'stripe']);
  });

  it('blocks localhost, loopback, link-local metadata, and private RFC1918 addresses', () => {
    expect(isPrivateOrLocalHostname('localhost')).toBe(true);
    expect(isPrivateOrLocalHostname('127.0.0.1')).toBe(true);
    expect(isPrivateOrLocalHostname('169.254.169.254')).toBe(true);
    expect(isPrivateOrLocalHostname('192.168.1.1')).toBe(true);
    expect(isPrivateOrLocalHostname('10.0.0.5')).toBe(true);
    expect(isPrivateOrLocalHostname('::1')).toBe(true);
    expect(isPrivateOrLocalHostname('jobberman.com')).toBe(false);
    expect(isPrivateOrLocalHostname('boards.greenhouse.io')).toBe(false);
  });
});

