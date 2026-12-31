import crypto from 'node:crypto';
import express, { type Express } from 'express';
import {
  deleteUserBackendData,
  getAllJobs,
  getApplyPackQueue,
  getLastHuntSummary,
  initBackendStoreHydration,
  markApplyPackApplied,
  recordApplyPack,
} from './store.ts';
import {
  deleteUserDataFromFirestore,
  getAdminFirestoreStatus,
} from './firestoreAdminStore.ts';
import {
  evaluateInterviewAnswer,
  extractCvFromPdf,
  runApplyPack,
  runHunt,
  runManualJob,
  runMatch,
  runWebSearch,
  startInterviewSession,
  translateVoiceNote,
} from './services/scout.ts';
import {
  getTelegramPollingStatus,
  handleTelegramWebhook,
  runInstantJobAlerts,
  sendTelegramNotice,
  startTelegramPolling,
  stopTelegramPolling,
} from './routes/telegram.ts';
import {
  extensionCorsMiddleware,
  handleDownloadExtensionZip,
  handleGetLatestPack,
} from './routes/extension.ts';
import {
  applyPackSchema,
  huntSchema,
  interviewAnswerSchema,
  interviewStartSchema,
  manualJobSchema,
  markAppliedSchema,
  matchSchema,
  parseCvSchema,
  voiceTranslateSchema,
  webSearchSchema,
} from './schemas.ts';
import { createRateLimiter, getRateLimitMode } from './middleware/rateLimit.ts';
import {
  apiErrorHandler,
  requestContextMiddleware,
} from './middleware/requestContext.ts';
import {
  isFirebaseAuthConfigured,
  requireAuthenticatedUser,
  requireFirebaseUser,
} from './auth.ts';

const huntLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 5,
  keyPrefix: 'hunt',
  message: 'Hunt rate limit reached (max 5 hunts per 5 minutes). Please wait before hunting again.',
});

const matchLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 12,
  keyPrefix: 'match',
  message: 'Match rate limit reached. Please wait a minute before scoring again.',
});

const applyPackLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 10,
  keyPrefix: 'apply-pack',
  message: 'Application pack rate limit reached. Please wait a moment before generating another pack.',
});

const parseCvLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 10,
  keyPrefix: 'parse-cv',
  message: 'CV parsing rate limit reached. Please wait a moment before uploading another file.',
});

const manualJobLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 10,
  keyPrefix: 'manual-job',
  message: 'Manual job screening limit reached. Please wait a minute before adding more links.',
});

const webSearchLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 5,
  keyPrefix: 'web-search',
  message: 'Web search limit reached (max 5 searches per 5 minutes). Please wait before searching again.',
});

const interviewLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 24,
  keyPrefix: 'interview',
  message: 'Interview coach rate limit reached. Please wait a minute before sending more answers.',
});

const voiceTranslateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 20,
  keyPrefix: 'voice-translate',
  message: 'Voice translation rate limit reached. Please wait a minute before sending more voice notes.',
});

function timingSafeEqualString(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyCronSecret(req: express.Request): boolean {
  const configured = process.env.CRON_SECRET?.trim();
  if (!configured) return false;
  const bearer = req.header('authorization')?.replace(/^Bearer\s+/i, '').trim() ?? '';
  const header = req.header('x-cron-secret')?.trim() || bearer;
  return timingSafeEqualString(configured, header);
}

export function verifyAccessToken(req: express.Request, configuredToken?: string): boolean {
  const configured = (configuredToken ?? process.env.SCOUT_ACCESS_TOKEN)?.trim();
  if (!configured) return true;
  const bearer = req.header('authorization')?.replace(/^Bearer\s+/i, '').trim() ?? '';
  const header = req.header('x-scout-token')?.trim() || bearer;
  if (!header) return false;
  return timingSafeEqualString(configured, header);
}

export const requireAccessToken: express.RequestHandler = (req, res, next) => {
  if (!verifyAccessToken(req)) {
    res.status(401).json({
      error: 'Valid SCOUT_ACCESS_TOKEN required. Provide it via Authorization: Bearer <token> or X-Scout-Token.',
    });
    return;
  }
  next();
};

export function createApiApp(): Express {
  initBackendStoreHydration();
  const app = express();
  app.disable('x-powered-by');
  app.use(requestContextMiddleware);
  app.use(express.json({ limit: '14mb' }));
  app.use('/api/apply-pack', extensionCorsMiddleware);
  app.use('/api/extension', extensionCorsMiddleware);

  app.get('/api/health', (_req, res) => {
    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
    const firebaseAuthConfigured = isFirebaseAuthConfigured();
    const telegramConfigured = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
    const webhookSecretConfigured = Boolean(process.env.TELEGRAM_WEBHOOK_SECRET?.trim());
    const cronSecretConfigured = Boolean(process.env.CRON_SECRET?.trim());
    const accessTokenConfigured = Boolean(process.env.SCOUT_ACCESS_TOKEN?.trim());
    const firestoreAdminStatus = getAdminFirestoreStatus();
    const storeMode =
      firestoreAdminStatus === 'ready'
        ? 'firestore'
        : process.env.VERCEL
          ? 'ephemeral_tmp_fallback'
          : 'local_disk_fallback';
    res.json({
      ok: true,
      geminiConfigured,
      firebaseAuthConfigured,
      firestoreAdminStatus,
      telegramConfigured,
      webhookSecretConfigured,
      cronSecretConfigured,
      accessTokenConfigured,
      runtime: process.env.VERCEL ? 'vercel-serverless' : 'node',
      storeMode,
      rateLimitMode: getRateLimitMode(),
      requestId: _req.requestId ?? null,
    });
  });

  app.get('/api/health/ready', (_req, res) => {
    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
    const firebaseAuthConfigured = isFirebaseAuthConfigured();
    const firestoreAdminStatus = getAdminFirestoreStatus();
    const isProd = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
    const webhookOk = !isProd || Boolean(process.env.TELEGRAM_WEBHOOK_SECRET?.trim());
    const ready = geminiConfigured && firebaseAuthConfigured && webhookOk;
    res.status(ready ? 200 : 503).json({
      ready,
      geminiConfigured,
      firebaseAuthConfigured,
      webhookSecretConfigured: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET?.trim()),
      firestoreAdminStatus,
      durableStoreReady: firestoreAdminStatus === 'ready',
      rateLimitMode: getRateLimitMode(),
    });
  });

  app.get('/api/jobs', requireFirebaseUser, (req, res) => {
    const ownerId = req.user!.uid;
    const jobs = getAllJobs(ownerId);
    const summary = getLastHuntSummary(ownerId);
    res.json({
      jobs,
      summary,
      telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
    });
  });

  app.post('/api/hunt', requireFirebaseUser, huntLimiter, async (req, res) => {
    const parsed = huntSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid hunt parameters.' });
      return;
    }
    try {
      const result = await runHunt({ ...parsed.data, ownerId: req.user!.uid });
      res.json(result);
    } catch (err) {
      console.error('/api/hunt error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to hunt and screen live jobs right now.',
      });
    }
  });

  app.post('/api/hunt/manual', requireFirebaseUser, manualJobLimiter, async (req, res) => {
    const parsed = manualJobSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid manual job submission.';
      res.status(400).json({ error: msg });
      return;
    }
    try {
      const result = await runManualJob({ ...parsed.data, ownerId: req.user!.uid });
      res.json(result);
    } catch (err) {
      console.error('/api/hunt/manual error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to fetch or screen that job listing.',
      });
    }
  });

  app.post('/api/hunt/web-search', requireFirebaseUser, webSearchLimiter, async (req, res) => {
    const parsed = webSearchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid web search request.';
      res.status(400).json({ error: msg });
      return;
    }
    try {
      const result = await runWebSearch({ ...parsed.data, ownerId: req.user!.uid });
      res.json(result);
    } catch (err) {
      console.error('/api/hunt/web-search error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to run web job search right now.',
      });
    }
  });

  app.post('/api/match', requireFirebaseUser, matchLimiter, async (req, res) => {
    const parsed = matchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid match request.';
      res.status(400).json({ error: msg });
      return;
    }
    try {
      const result = await runMatch({ ...parsed.data, ownerId: req.user!.uid });
      res.json(result);
    } catch (err) {
      console.error('/api/match error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to score matches right now.',
      });
    }
  });

  app.post('/api/apply-pack', requireAuthenticatedUser, applyPackLimiter, async (req, res) => {
    const parsed = applyPackSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid apply pack request.' });
      return;
    }
    try {
      const result = await runApplyPack(parsed.data);
      const isExtensionOrigin = Boolean(req.header('origin')?.startsWith('chrome-extension://'));
      const saved = recordApplyPack({
        ownerId: req.user!.uid,
        source: isExtensionOrigin ? 'extension' : 'web',
        status: 'ready',
        jobTitle: parsed.data.job.title,
        company: parsed.data.job.company,
        jobUrl: parsed.data.job.url,
        pack: result,
        createdAt: new Date().toISOString(),
      });
      res.json({ ...result, _packMeta: { id: saved.id, status: saved.status, source: saved.source } });
    } catch (err) {
      console.error('/api/apply-pack error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to generate application pack right now.',
      });
    }
  });

  const handleMarkApplied: express.RequestHandler = async (req, res) => {
    const parsed = markAppliedSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid pack confirmation payload.' });
      return;
    }
    const updated = markApplyPackApplied(parsed.data.packId, req.user!.uid);
    if (!updated) {
      res.status(404).json({ error: 'No matching apply pack found for your account.' });
      return;
    }
    let telegramNotified = false;
    if (updated.chatId && process.env.TELEGRAM_BOT_TOKEN?.trim()) {
      try {
        await sendTelegramNotice(
          updated.chatId,
          `✅ Confirmed Applied: ${updated.jobTitle} at ${updated.company}. Great work — send /matches whenever you're ready for the next role.`
        );
        telegramNotified = true;
      } catch (err) {
        console.warn('Mark-applied Telegram notice warning:', err instanceof Error ? err.message : err);
      }
    }
    res.json({ pack: updated, telegramNotified });
  };

  app.get('/api/packs', requireFirebaseUser, (req, res) => {
    res.json({ queue: getApplyPackQueue(req.user!.uid) });
  });
  app.post('/api/packs/mark-applied', requireFirebaseUser, handleMarkApplied);

  app.get('/api/extension/latest-pack', requireAuthenticatedUser, handleGetLatestPack);
  app.get('/api/extension/download', handleDownloadExtensionZip);
  app.post('/api/extension/mark-applied', requireAuthenticatedUser, handleMarkApplied);

  app.post('/api/parse-cv', requireFirebaseUser, parseCvLimiter, async (req, res) => {
    const parsed = parseCvSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid CV file payload.' });
      return;
    }
    const lowerName = parsed.data.fileName.toLowerCase();
    const mime = (parsed.data.mimeType ?? '').toLowerCase();
    try {
      if (mime === 'application/pdf' || lowerName.endsWith('.pdf')) {
        const text = await extractCvFromPdf(parsed.data.base64Data);
        res.json({ text, source: 'pdf' });
        return;
      }
      if (mime.startsWith('text/') || lowerName.endsWith('.txt')) {
        const text = Buffer.from(parsed.data.base64Data, 'base64').toString('utf8').trim();
        if (!text) {
          res.status(400).json({ error: 'The uploaded text file is empty.' });
          return;
        }
        res.json({ text: text.slice(0, 30000), source: 'txt' });
        return;
      }
      res.status(400).json({ error: 'Please upload a .pdf or .txt CV file.' });
    } catch (err) {
      console.error('/api/parse-cv error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to extract text from CV file.',
      });
    }
  });

  app.post('/api/telegram', handleTelegramWebhook);

  app.get('/api/telegram/status', (_req, res) => {
    res.json({
      telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
      webhookSecretConfigured: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET?.trim()),
      accessTokenConfigured: Boolean(process.env.SCOUT_ACCESS_TOKEN?.trim()),
      polling: getTelegramPollingStatus(),
      serverless: Boolean(process.env.VERCEL),
    });
  });

  app.post('/api/telegram/polling', requireFirebaseUser, async (req, res) => {
    const action = req.body?.action;
    if (action === 'stop') {
      res.json({ polling: stopTelegramPolling() });
      return;
    }
    if (action === 'start') {
      const status = await startTelegramPolling({ force: true });
      res.json({ polling: status });
      return;
    }
    res.status(400).json({ error: 'Use action "start" or "stop".' });
  });

  app.post('/api/interview/start', requireFirebaseUser, interviewLimiter, async (req, res) => {
    const parsed = interviewStartSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid interview start request.';
      res.status(400).json({ error: msg });
      return;
    }
    try {
      const started = await startInterviewSession(parsed.data);
      res.json(started);
    } catch (err) {
      console.error('/api/interview/start error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to start interview coach right now.',
      });
    }
  });

  app.post('/api/interview/answer', requireFirebaseUser, interviewLimiter, async (req, res) => {
    const parsed = interviewAnswerSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid interview answer payload.';
      res.status(400).json({ error: msg });
      return;
    }
    try {
      const feedback = await evaluateInterviewAnswer(parsed.data);
      res.json(feedback);
    } catch (err) {
      console.error('/api/interview/answer error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to evaluate interview answer right now.',
      });
    }
  });

  app.post('/api/voice/translate', requireFirebaseUser, voiceTranslateLimiter, async (req, res) => {
    const parsed = voiceTranslateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid voice translation payload.';
      res.status(400).json({ error: msg });
      return;
    }
    try {
      const result = await translateVoiceNote(parsed.data);
      res.json(result);
    } catch (err) {
      console.error('/api/voice/translate error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to transcribe and translate that voice note right now.',
      });
    }
  });

  const handleCronAlerts: express.RequestHandler = async (req, res) => {
    if (!process.env.CRON_SECRET?.trim()) {
      res.status(503).json({ error: 'CRON_SECRET is not configured on the server.' });
      return;
    }
    if (!verifyCronSecret(req)) {
      res.status(401).json({ error: 'Unauthorized cron trigger.' });
      return;
    }
    try {
      const result = await runInstantJobAlerts();
      res.json({ ok: true, ...result });
    } catch (err) {
      console.error('/api/cron/alerts error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to execute job alerts check.',
      });
    }
  };
  app.get('/api/cron/alerts', handleCronAlerts);
  app.post('/api/cron/alerts', handleCronAlerts);

  app.post('/api/account/cleanup', requireFirebaseUser, async (req, res) => {
    const ownerId = req.user!.uid;
    try {
      const localResult = deleteUserBackendData(ownerId);
      const firestoreSynced = await deleteUserDataFromFirestore(ownerId);
      res.json({
        ok: true,
        ...localResult,
        firestoreSynced,
        requestId: req.requestId ?? null,
      });
    } catch (err) {
      console.error('/api/account/cleanup error:', err instanceof Error ? err.message : err);
      res.status(500).json({
        error: 'Unable to clear server-side cached records right now.',
        code: 'CLEANUP_ERROR',
        requestId: req.requestId ?? null,
      });
    }
  });

  app.use(apiErrorHandler);

  return app;
}
