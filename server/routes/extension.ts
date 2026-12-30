import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import type { NextFunction, Request, Response } from 'express';
import { getApplyPackQueue, getLatestApplyPack } from '../store.ts';

const EXTENSION_DIR = path.resolve(process.cwd(), 'extension');
const EXTENSION_FILES = ['manifest.json', 'popup.html', 'popup.css', 'popup.js', 'README.txt'];

export function extensionCorsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.header('origin');
  if (origin && origin.startsWith('chrome-extension://')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Scout-Token');
  }
  if (req.method === 'OPTIONS' && origin && origin.startsWith('chrome-extension://')) {
    res.status(204).end();
    return;
  }
  next();
}

function normalizeUrlForMatch(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    return `${parsed.hostname.replace(/^www\./, '').toLowerCase()}${parsed.pathname
      .replace(/\/+(apply|application)?\/?$/i, '')
      .toLowerCase()}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function handleGetLatestPack(req: Request, res: Response): void {
  const ownerId = req.user?.uid;
  if (!ownerId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const queue = getApplyPackQueue(ownerId);
  const latest = getLatestApplyPack(ownerId) ?? queue[0] ?? null;
  const tabUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  let matchedPack = null;

  if (tabUrl) {
    const targetNorm = normalizeUrlForMatch(tabUrl);
    matchedPack =
      queue.find((entry) => entry.jobUrl && normalizeUrlForMatch(entry.jobUrl) === targetNorm) ??
      null;
  }

  res.json({
    latest,
    matchedPack,
    queue,
  });
}

function resolveRequestOrigin(req: Request): string {
  const protoHeader = req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  const hostHeader = req.header('x-forwarded-host')?.split(',')[0]?.trim() || req.header('host');
  if (hostHeader) {
    const isLocal = /^localhost(?::|$)|^127\.0\.0\.1(?::|$)/.test(hostHeader);
    const proto =
      protoHeader === 'https' || protoHeader === 'http'
        ? protoHeader
        : isLocal
          ? 'http'
          : req.protocol || 'https';
    return `${proto}://${hostHeader}`;
  }
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && (envUrl.startsWith('https://') || envUrl.startsWith('http://'))) {
    try {
      return new URL(envUrl).origin;
    } catch {
      return '';
    }
  }
  return '';
}

export async function buildExtensionZipBuffer(origin: string): Promise<Buffer> {
  const zip = new JSZip();

  for (const fileName of EXTENSION_FILES) {
    const resolved = path.resolve(EXTENSION_DIR, fileName);
    if (!resolved.startsWith(EXTENSION_DIR + path.sep) || !fs.existsSync(resolved)) {
      continue;
    }
    let content = fs.readFileSync(resolved, 'utf8');
    if (fileName === 'popup.js' && origin) {
      content = content.replace(
        "const DEFAULT_SERVER_URL = '';",
        `const DEFAULT_SERVER_URL = ${JSON.stringify(origin)};`
      );
    }
    zip.file(fileName, content);
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function handleDownloadExtensionZip(req: Request, res: Response): Promise<void> {
  try {
    const origin = resolveRequestOrigin(req);
    const buffer = await buildExtensionZipBuffer(origin);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="scout-chrome-extension.zip"');
    res.send(buffer);
  } catch (err) {
    console.error('/api/extension/download error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Unable to package Chrome extension right now.' });
  }
}
