import crypto from 'node:crypto';
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

const SAFE_REQUEST_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

export function getRequestId(req: Request): string {
  if (req.requestId) return req.requestId;
  const incoming = req.header('x-request-id')?.trim();
  if (incoming && SAFE_REQUEST_ID_RE.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

/**
 * Attaches a validated X-Request-Id header and emits structured JSON logs
 * for API requests without recording headers, query parameters, tokens, or request bodies.
 */
export function requestContextMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const requestId = getRequestId(req);
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();
  res.on('finish', () => {
    const cleanPath = (req.originalUrl || req.path || '').split('?')[0] || '/';
    if (!cleanPath.startsWith('/api')) return;
    if (process.env.VITEST) return;

    const status = res.statusCode;
    const entry = {
      ts: new Date().toISOString(),
      level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
      event: 'http_request',
      requestId,
      method: req.method,
      path: cleanPath,
      status,
      durationMs: Date.now() - startedAt,
      uid: req.user?.uid ?? null,
    };
    const line = JSON.stringify(entry);
    if (status >= 500) {
      console.error(line);
    } else if (status >= 400) {
      console.warn(line);
    } else {
      console.log(line);
    }
  });

  next();
}

/**
 * Final API error handler returning a consistent JSON shape without stack traces.
 */
export const apiErrorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const requestId = getRequestId(req);
  res.setHeader('X-Request-Id', requestId);

  const isJsonSyntaxError =
    err instanceof SyntaxError &&
    typeof (err as { status?: number }).status === 'number' &&
    (err as { status?: number }).status === 400;

  if (isJsonSyntaxError) {
    res.status(400).json({
      error: 'Malformed JSON request body.',
      code: 'INVALID_JSON',
      requestId,
    });
    return;
  }

  const isPayloadTooLarge = (err as { type?: string; status?: number })?.type === 'entity.too.large'
    || (err as { status?: number })?.status === 413;

  if (isPayloadTooLarge) {
    res.status(413).json({
      error: 'Request payload is too large.',
      code: 'PAYLOAD_TOO_LARGE',
      requestId,
    });
    return;
  }

  if (!process.env.VITEST) {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        event: 'unhandled_api_error',
        requestId,
        method: req.method,
        path: (req.originalUrl || req.path || '').split('?')[0] || '/',
        message: err instanceof Error ? err.message : 'Unknown error',
      })
    );
  }

  res.status(500).json({
    error: 'Internal server error. Please try again.',
    code: 'INTERNAL_ERROR',
    requestId,
  });
};
