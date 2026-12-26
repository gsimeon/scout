import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import { getAllJobs, getLastHuntSummary, setLatestApplyPack } from './server/store.ts';
import { extractCvFromPdf, runApplyPack, runHunt, runMatch } from './server/services/scout.ts';
import { handleTelegramWebhook } from './server/routes/telegram.ts';
import {
  extensionCorsMiddleware,
  handleDownloadExtensionZip,
  handleGetLatestPack,
} from './server/routes/extension.ts';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const huntSchema = z.object({
  greenhouseSlugs: z.string().max(400).optional(),
  leverSlugs: z.string().max(400).optional(),
  ashbySlugs: z.string().max(400).optional(),
});

const matchSchema = z.object({
  cvText: z.string().min(40, 'Please provide your CV text (at least 40 characters).').max(30000),
  workModePreference: z.enum(['remote', 'hybrid', 'any']).default('remote'),
  rejectionReasons: z.array(z.string().max(200)).max(40).default([]),
  includeRestricted: z.boolean().optional().default(false),
});

const applyPackSchema = z.object({
  cvText: z.string().min(40).max(30000),
  job: z.object({
    title: z.string().min(1).max(220),
    company: z.string().min(1).max(160),
    location: z.string().max(200).default(''),
    clean_summary: z.string().max(1200).default(''),
    description: z.string().max(6000).default(''),
    url: z.string().max(1000).default(''),
  }),
  gapQuestion: z.string().max(600).optional(),
  gapAnswer: z.string().max(3000).optional(),
});

const parseCvSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().max(120).optional(),
  base64Data: z.string().min(1).max(12_000_000),
});

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '14mb' }));
  app.use('/api/apply-pack', extensionCorsMiddleware);
  app.use('/api/extension', extensionCorsMiddleware);

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
    });
  });

  app.get('/api/jobs', (_req, res) => {
    const jobs = getAllJobs();
    const summary = getLastHuntSummary();
    res.json({
      jobs,
      summary,
      telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
    });
  });

  app.post('/api/hunt', async (req, res) => {
    const parsed = huntSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid hunt parameters.' });
      return;
    }
    try {
      const result = await runHunt(parsed.data);
      res.json(result);
    } catch (err) {
      console.error('/api/hunt error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to hunt and screen live jobs right now.',
      });
    }
  });

  app.post('/api/match', async (req, res) => {
    const parsed = matchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || 'Invalid match request.';
      res.status(400).json({ error: msg });
      return;
    }
    try {
      const result = await runMatch(parsed.data);
      res.json(result);
    } catch (err) {
      console.error('/api/match error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to score matches right now.',
      });
    }
  });

  app.post('/api/apply-pack', async (req, res) => {
    const parsed = applyPackSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid apply pack request.' });
      return;
    }
    try {
      const result = await runApplyPack(parsed.data);
      setLatestApplyPack({
        jobTitle: parsed.data.job.title,
        company: parsed.data.job.company,
        jobUrl: parsed.data.job.url,
        pack: result,
        createdAt: new Date().toISOString(),
      });
      res.json(result);
    } catch (err) {
      console.error('/api/apply-pack error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to generate application pack right now.',
      });
    }
  });

  app.get('/api/extension/latest-pack', handleGetLatestPack);
  app.get('/api/extension/download', handleDownloadExtensionZip);

  app.post('/api/parse-cv', async (req, res) => {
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

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({ error: 'Not found' });
          return;
        }
        res.sendFile(path.resolve(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Scout server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
