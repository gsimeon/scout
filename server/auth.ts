import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export interface VerifiedRequestUser {
  uid: string;
  email?: string;
  emailVerified: boolean;
  authMethod: 'firebase' | 'access_token';
  role: 'user' | 'extension_service';
}

declare global {
  namespace Express {
    interface Request {
      user?: VerifiedRequestUser;
    }
  }
}

let cachedProjectId: string | null = null;
let cachedApp: App | null = null;

function resolveFirebaseProjectId(): string | null {
  const envProjectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.GCLOUD_PROJECT?.trim() ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim();
  if (envProjectId) {
    cachedProjectId = envProjectId;
    return cachedProjectId;
  }

  if (cachedProjectId) return cachedProjectId;

  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId?.trim()) {
        cachedProjectId = parsed.projectId.trim();
        return cachedProjectId;
      }
    }
  } catch (err) {
    console.warn('Unable to read firebase-applet-config.json:', err instanceof Error ? err.message : err);
  }

  return null;
}

export function resolveFirebaseDatabaseId(): string | null {
  const envDbId = process.env.FIREBASE_DATABASE_ID?.trim();
  if (envDbId && envDbId !== '(default)') return envDbId;

  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        firestoreDatabaseId?: string;
      };
      const dbId = parsed.firestoreDatabaseId?.trim();
      if (dbId && dbId !== '(default)') return dbId;
    }
  } catch (err) {
    console.warn(
      'Unable to read firestoreDatabaseId from firebase-applet-config.json:',
      err instanceof Error ? err.message : err
    );
  }

  return null;
}

export function isFirebaseAuthConfigured(): boolean {
  return Boolean(resolveFirebaseProjectId());
}

export function getFirebaseAdminApp(): App | null {
  if (cachedApp) return cachedApp;
  const projectId = resolveFirebaseProjectId();
  if (!projectId) return null;

  cachedApp = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  return cachedApp;
}

export function timingSafeEqualString(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Verifies a Firebase ID token using firebase-admin/auth verifyIdToken(token).
 * Note: We intentionally do NOT pass checkRevoked=true, which requires IAM privileges
 * not available on Starter Tier projects.
 */
export async function verifyFirebaseIdToken(
  token: string
): Promise<VerifiedRequestUser | null> {
  if (!token) return null;
  const app = getFirebaseAdminApp();
  if (!app) {
    console.error('Firebase Admin projectId is not configured; cannot verify ID token.');
    return null;
  }
  try {
    const decoded = await getAuth(app).verifyIdToken(token);
    if (!decoded?.uid) return null;
    return {
      uid: decoded.uid,
      email: decoded.email,
      emailVerified: Boolean(decoded.email_verified),
      authMethod: 'firebase',
      role: 'user',
    };
  } catch {
    return null;
  }
}

export function extractAccessTokenFromRequest(req: express.Request): string {
  const custom = req.header('x-scout-token')?.trim();
  if (custom) return custom;
  const authHeader = req.header('authorization')?.trim() ?? '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? '';
}

export function verifyConfiguredAccessToken(
  req: express.Request,
  configuredToken?: string
): boolean {
  const configured = (configuredToken ?? process.env.SCOUT_ACCESS_TOKEN)?.trim();
  if (!configured) return false;
  const candidate = extractAccessTokenFromRequest(req);
  if (!candidate) return false;
  return timingSafeEqualString(configured, candidate);
}

/**
 * Strictly requires an individual verified Firebase ID token.
 * Rejects shared SCOUT_ACCESS_TOKEN service credentials with 403 so personal user
 * endpoints can never be shared across multiple people via one token.
 */
export const requireFirebaseUser: express.RequestHandler = async (req, res, next) => {
  if (verifyConfiguredAccessToken(req)) {
    res.status(403).json({
      error:
        'Shared SCOUT_ACCESS_TOKEN is restricted to extension sync endpoints. Sign in with Google to access personal user endpoints.',
    });
    return;
  }

  const authHeader = req.header('authorization')?.trim() ?? '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const bearerToken = match?.[1]?.trim() ?? '';

  if (!bearerToken) {
    res.status(401).json({
      error: 'Authentication required. Please sign in with Google.',
    });
    return;
  }

  const verified = await verifyFirebaseIdToken(bearerToken);
  if (!verified) {
    res.status(401).json({
      error: 'Invalid or expired authentication token. Please sign in again.',
    });
    return;
  }

  req.user = verified;
  next();
};

/**
 * Allows either an individual verified Firebase ID token OR an explicitly configured
 * SCOUT_ACCESS_TOKEN scoped strictly to the extension_service identity (never mixed with
 * personal Firebase user UIDs). Use ONLY on extension sync endpoints.
 */
export const requireAuthenticatedUser: express.RequestHandler = async (req, res, next) => {
  if (verifyConfiguredAccessToken(req)) {
    req.user = {
      uid: 'service:extension',
      emailVerified: true,
      authMethod: 'access_token',
      role: 'extension_service',
    };
    next();
    return;
  }

  const authHeader = req.header('authorization')?.trim() ?? '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const bearerToken = match?.[1]?.trim() ?? '';

  if (!bearerToken) {
    res.status(401).json({
      error: 'Authentication required. Please sign in with Google or provide a valid extension sync token.',
    });
    return;
  }

  const verified = await verifyFirebaseIdToken(bearerToken);
  if (!verified) {
    res.status(401).json({
      error: 'Invalid or expired authentication token. Please sign in again.',
    });
    return;
  }

  req.user = verified;
  next();
};
