import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  message?: string;
  keyPrefix?: string;
  maxClients?: number;
  keyGenerator?: (req: Request) => string;
}

export type RateLimitMode = 'redis' | 'in_memory';

const UPSTASH_TIMEOUT_MS = 2500;
let loggedUpstashFallback = false;

function getUpstashConfig(): { url: string; token: string } | null {
  const rawUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!rawUrl || !token) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const normalized = rawUrl.replace(/\/+$/, '');
    return { url: normalized, token };
  } catch {
    return null;
  }
}

export function isUpstashConfigured(): boolean {
  return getUpstashConfig() !== null;
}

export function getRateLimitMode(): RateLimitMode {
  return isUpstashConfigured() ? 'redis' : 'in_memory';
}

function defaultKeyGenerator(req: Request): string {
  const userId = req.user?.uid?.trim();
  if (userId) {
    return `user:${userId}`;
  }
  const forwarded = req.header('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return `ip:${first}`;
  }
  return `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
}

function hashKeySegment(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 32);
}

interface UpstashPipelineItem {
  result?: unknown;
  error?: string;
}

async function consumeUpstashBucket(
  cfg: { url: string; token: string },
  keyPrefix: string,
  rawKey: string,
  windowMs: number
): Promise<{ count: number; retryAfterSec: number }> {
  const now = Date.now();
  const bucket = Math.floor(now / windowMs);
  const redisKey = `scout:rl:${keyPrefix}:${hashKeySegment(rawKey)}:${bucket}`;
  const ttlMs = windowMs + 1000;

  const response = await fetch(`${cfg.url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify([
      ['INCR', redisKey],
      ['PEXPIRE', redisKey, String(ttlMs)],
    ]),
    signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Upstash HTTP ${response.status}`);
  }

  const data = (await response.json()) as UpstashPipelineItem[];
  const incrItem = data?.[0];
  if (!incrItem || incrItem.error || typeof incrItem.result !== 'number') {
    throw new Error('Unexpected Upstash pipeline response');
  }

  const retryAfterSec = Math.max(1, Math.ceil(((bucket + 1) * windowMs - now) / 1000));
  return { count: incrItem.result, retryAfterSec };
}

export function createRateLimiter(options: RateLimitOptions) {
  const {
    windowMs,
    max,
    message = 'Too many requests. Please wait a moment and try again.',
    keyPrefix = 'api',
    maxClients = 1000,
    keyGenerator = defaultKeyGenerator,
  } = options;

  const hits = new Map<string, number[]>();

  function checkInMemory(req: Request, res: Response, next: NextFunction): void {
    const now = Date.now();
    const cutoff = now - windowMs;
    const rawKey = keyGenerator(req);
    const key = `${keyPrefix}:${rawKey}`;

    // Periodic bounded cleanup so rotated client keys never grow memory indefinitely
    if (hits.size > maxClients) {
      for (const [k, timestamps] of hits) {
        const recent = timestamps.filter((t) => t > cutoff);
        if (recent.length === 0) {
          hits.delete(k);
        } else {
          hits.set(k, recent);
        }
      }
      if (hits.size > maxClients) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey !== undefined) hits.delete(oldestKey);
      }
    }

    const recent = (hits.get(key) ?? []).filter((t) => t > cutoff);

    if (recent.length >= max) {
      const oldest = recent[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.status(429).json({
        error: message,
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    recent.push(now);
    hits.set(key, recent);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - recent.length)));
    next();
  }

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    const upstash = getUpstashConfig();
    if (!upstash) {
      checkInMemory(req, res, next);
      return;
    }

    const rawKey = keyGenerator(req);
    void consumeUpstashBucket(upstash, keyPrefix, rawKey, windowMs)
      .then(({ count, retryAfterSec }) => {
        if (count > max) {
          res.setHeader('Retry-After', String(retryAfterSec));
          res.setHeader('X-RateLimit-Limit', String(max));
          res.setHeader('X-RateLimit-Remaining', '0');
          res.status(429).json({
            error: message,
            retryAfterSeconds: retryAfterSec,
          });
          return;
        }
        res.setHeader('X-RateLimit-Limit', String(max));
        res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - count)));
        next();
      })
      .catch((err) => {
        if (!loggedUpstashFallback && !process.env.VITEST) {
          loggedUpstashFallback = true;
          console.warn(
            'Upstash Redis rate limiter unavailable — falling back to in-memory limiter:',
            err instanceof Error ? err.message : 'Unknown error'
          );
        }
        checkInMemory(req, res, next);
      });
  };
}

/** Test-only helper to reset the one-time fallback warning flag. */
export function _resetRateLimitWarningsForTests(): void {
  loggedUpstashFallback = false;
}
