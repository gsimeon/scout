import type { NextFunction, Request, Response } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  message?: string;
  keyPrefix?: string;
  maxClients?: number;
  keyGenerator?: (req: Request) => string;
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

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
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
  };
}
