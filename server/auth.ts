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
  if (cachedProjectId) return cachedProjectId;

  const envProjectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.GCLOUD_PROJECT?.trim() ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim();
  if (envProjectId) {
    cachedProjectId = envProjectId;
    return cachedProjectId;
  }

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

function getFirebaseAdminApp(): App | null {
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
 * Protects backend API routes by requiring either:
 * 1) A valid Firebase ID token in Authorization: Bearer <idToken>, OR
 * 2) An explicitly configured SCOUT_ACCESS_TOKEN in Authorization or X-Scout-Token
 *    (used by the Chrome extension or headless automation).
 */
export const requireAuthenticatedUser: express.RequestHandler = async (req, res, next) => {
  // Allow explicitly configured SCOUT_ACCESS_TOKEN (extension/automation)
  if (verifyConfiguredAccessToken(req)) {
    req.user = {
      uid: 'access-token-client',
      emailVerified: true,
      authMethod: 'access_token',
    };
    next();
    return;
  }

  const authHeader = req.header('authorization')?.trim() ?? '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const bearerToken = match?.[1]?.trim() ?? '';

  if (!bearerToken) {
    res.status(401).json({
      error: 'Authentication required. Please sign in with Google or provide a valid access token.',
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
