import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { ApplyPackResponse, WorkModePreference } from '../../shared/types.ts';
import {
  getJobById,
  getLatestApplyPack,
  getTelegramSession,
  markApplyPackApplied,
  recordApplyPack,
  updateTelegramSession,
} from '../store.ts';
import { extractCvFromPdf, runApplyPack, runHunt, runMatch } from '../services/scout.ts';
import { buildTailoredCvPdfBuffer } from '../services/pdf.ts';
import { buildExtensionZipBuffer } from './extension.ts';

interface TelegramMessage {
  message_id: number;
  chat: { id: number | string; type?: string };
  text?: string;
  caption?: string;
  document?: {
    file_id: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
}

interface TelegramCallbackQuery {
  id: string;
  data?: string;
  message?: TelegramMessage;
}

interface TelegramUpdate {
  update_id?: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

const REASON_LABELS: Record<string, string> = {
  industry: 'Wrong Industry',
  location_pay: 'Location / Pay',
  level: 'Wrong Level',
};

const TELEGRAM_HUNT_COOLDOWN_MS = 60 * 1000;
const lastTelegramHuntByChat = new Map<string, number>();

function verifyTelegramSecret(req: Request): boolean {
  const configured = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!configured) return true;
  const header = req.header('x-telegram-bot-api-secret-token')?.trim() ?? '';
  const a = Buffer.from(configured, 'utf8');
  const b = Buffer.from(header, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function telegramApiCall(method: string, body: Record<string, unknown>): Promise<unknown> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return null;

  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Telegram ${method} failed (${response.status}): ${errText.slice(0, 200)}`);
  }
  return response.json();
}

async function downloadTelegramFileBase64(fileId: string): Promise<{ base64: string; text?: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured.');
  }
  const infoRes = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!infoRes.ok) throw new Error('Unable to resolve Telegram file.');
  const info = (await infoRes.json()) as { ok: boolean; result?: { file_path?: string } };
  const filePath = info.result?.file_path;
  if (!info.ok || !filePath || !/^[a-zA-Z0-9/_.-]+$/.test(filePath) || filePath.includes('..')) {
    throw new Error('Telegram file path missing or invalid.');
  }

  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const fileRes = await fetch(`https://api.telegram.org/file/bot${token}/${encodedPath}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!fileRes.ok) throw new Error('Unable to download Telegram file.');
  const buffer = Buffer.from(await fileRes.arrayBuffer());
  if (buffer.length > 8 * 1024 * 1024) {
    throw new Error('File exceeds 8MB limit.');
  }
  return {
    base64: buffer.toString('base64'),
    text: buffer.toString('utf8'),
  };
}

async function sendText(
  chatId: string,
  text: string,
  replyMarkup?: Record<string, unknown>
): Promise<void> {
  const maxLen = 3800;
  if (text.length <= maxLen) {
    await telegramApiCall('sendMessage', {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    return;
  }

  let remaining = text;
  while (remaining.length > 0) {
    let chunk = remaining.slice(0, maxLen);
    if (remaining.length > maxLen) {
      const splitAt = chunk.lastIndexOf('\n');
      if (splitAt > 1200) chunk = remaining.slice(0, splitAt);
    }
    remaining = remaining.slice(chunk.length).trimStart();
    await telegramApiCall('sendMessage', {
      chat_id: chatId,
      text: chunk,
      disable_web_page_preview: true,
      ...(remaining.length === 0 && replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }
}

export async function sendTelegramNotice(chatId: string, text: string): Promise<void> {
  await sendText(chatId, text);
}

async function sendTelegramDocument(
  chatId: string,
  buffer: Buffer,
  fileName: string,
  mimeType: string,
  caption: string
): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return;
  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('caption', caption.slice(0, 900));
  form.append('document', new Blob([new Uint8Array(buffer)], { type: mimeType }), fileName);

  const response = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Telegram sendDocument failed (${response.status}): ${errText.slice(0, 160)}`);
  }
}

async function sendPdfDocument(
  chatId: string,
  buffer: Buffer,
  fileName: string,
  caption: string
): Promise<void> {
  await sendTelegramDocument(chatId, buffer, fileName, 'application/pdf', caption);
}

function getDirectFormUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return rawUrl;
    if (parsed.hostname.endsWith('lever.co')) {
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (!cleanPath.endsWith('/apply') && cleanPath.split('/').filter(Boolean).length >= 2) {
        parsed.pathname = `${cleanPath}/apply`;
      }
      return parsed.toString();
    }
    if (parsed.hostname.endsWith('greenhouse.io') && !parsed.hash) {
      parsed.hash = 'app';
      return parsed.toString();
    }
    if (parsed.hostname.endsWith('ashbyhq.com')) {
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (!cleanPath.endsWith('/application') && cleanPath.split('/').filter(Boolean).length >= 2) {
        parsed.pathname = `${cleanPath}/application`;
      }
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

async function sendApplyPackToTelegram(
  chatId: string,
  jobTitle: string,
  company: string,
  jobUrl: string,
  pack: ApplyPackResponse,
  packId?: string
): Promise<void> {
  const applyLink = getDirectFormUrl(jobUrl);
  const f = pack.form_fields;
  const fullName =
    [f?.firstName, f?.lastName].filter(Boolean).join(' ') || pack.tailored_cv.fullName || '';

  // 1) Crisp Cover Note message (easy single-tap copy on mobile)
  await sendText(
    chatId,
    `Cover Note for ${jobTitle} at ${company}:\n\n${pack.cover_note}`
  );

  // 2) Full Auto-Fill Kit message with every extracted form field + tailored Q&A
  const fieldLines = [
    fullName ? `Full Name: ${fullName}` : '',
    f?.firstName ? `First Name: ${f.firstName}` : '',
    f?.lastName ? `Last Name: ${f.lastName}` : '',
    f?.email ? `Email: ${f.email}` : '',
    f?.phone ? `Phone: ${f.phone}` : '',
    f?.location ? `Location: ${f.location}` : '',
    f?.linkedinUrl ? `LinkedIn: ${f.linkedinUrl}` : '',
    f?.githubUrl ? `GitHub: ${f.githubUrl}` : '',
    f?.portfolioUrl ? `Portfolio: ${f.portfolioUrl}` : '',
  ].filter(Boolean);

  const qaLines = (f?.smartAnswers ?? [])
    .filter((qa) => qa.question && qa.answer)
    .map((qa) => `Q: ${qa.question}\nA: ${qa.answer}`)
    .join('\n\n');

  const autofillMsg = [
    `Auto-Fill Kit · ${company}`,
    fieldLines.length > 0 ? fieldLines.join('\n') : 'No contact details found in your CV.',
    f?.whyThisRole ? `\nWhy This Role:\n${f.whyThisRole}` : '',
    qaLines ? `\nTailored Form Answers:\n${qaLines}` : '',
    applyLink ? `\nDirect Application Form:\n${applyLink}` : '',
    '\nDesktop Chrome Extension: open the application form, click "Pull Latest Pack from Scout" to auto-fill all fields & custom Q&As, review, and click Submit yourself.\n\nSend /autofill anytime or /packjson for a JSON file.',
  ]
    .filter(Boolean)
    .join('\n');

  const keyboardRows: Array<Array<Record<string, string>>> = [];
  if (applyLink && (applyLink.startsWith('https://') || applyLink.startsWith('http://'))) {
    keyboardRows.push([{ text: '🚀 Open Application Form', url: applyLink }]);
  }
  if (packId) {
    keyboardRows.push([{ text: '✅ Mark Applied', callback_data: `applied:${packId}` }]);
  }

  await sendText(
    chatId,
    autofillMsg,
    keyboardRows.length > 0 ? { inline_keyboard: keyboardRows } : undefined
  );

  // 3) Deliver the tailored ATS CV as a real downloadable PDF inside Telegram
  try {
    const { buffer, fileName } = buildTailoredCvPdfBuffer(pack.tailored_cv, company);
    await sendPdfDocument(
      chatId,
      buffer,
      fileName,
      `Tailored ATS CV for ${jobTitle} at ${company}`
    );
  } catch (pdfErr) {
    console.warn('Telegram PDF delivery warning:', sanitizeErrorMessage(pdfErr));
  }
}

export interface TelegramPollingStatus {
  running: boolean;
  startedAt: string | null;
  lastPollAt: string | null;
  lastError: string | null;
  processedCount: number;
}

const pollingState: TelegramPollingStatus = {
  running: false,
  startedAt: null,
  lastPollAt: null,
  lastError: null,
  processedCount: 0,
};

let pollingAbortController: AbortController | null = null;
let pollingOffset = 0;

function sanitizeErrorMessage(err: unknown): string {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  let msg = err instanceof Error ? err.message : String(err);
  if (token) {
    msg = msg.replaceAll(token, '[REDACTED]');
  }
  return msg.slice(0, 220);
}

function normalizeCommand(raw: string): string {
  const firstToken = raw.trim().split(/\s+/)[0] ?? '';
  if (!firstToken.startsWith('/')) return '';
  return firstToken
    .toLowerCase()
    .replace(/@[a-z0-9_]+$/i, '')
    .replace(/[.,!?;:]+$/g, '');
}

function workModeKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '🌍 Remote Only', callback_data: 'mode:remote' },
        { text: '🏢 Hybrid / Onsite', callback_data: 'mode:hybrid' },
      ],
      [{ text: '✨ Either', callback_data: 'mode:any' }],
    ],
  };
}

export async function processTelegramUpdate(update: TelegramUpdate): Promise<void> {
  if (update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message?.chat?.id ? String(cq.message.chat.id) : '';
    const data = cq.data ?? '';

    await telegramApiCall('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {});
    if (!chatId) return;

    const session = getTelegramSession(chatId);

    if (data.startsWith('mode:')) {
      const mode = data.slice(5) as WorkModePreference;
      if (mode === 'remote' || mode === 'hybrid' || mode === 'any') {
        updateTelegramSession(chatId, { workModePreference: mode });
        const label = mode === 'remote' ? 'Remote Only' : mode === 'hybrid' ? 'Hybrid / Onsite' : 'Either';
        await sendText(
          chatId,
          `Got it — preference set to ${label}.\nSend your CV (PDF, TXT, or pasted text) or tap /matches to score live verified roles.`
        );
      }
    } else if (data.startsWith('reject:')) {
      const jobId = data.slice(7);
      const msgId = cq.message?.message_id;
      if (msgId) {
        await telegramApiCall('editMessageReplyMarkup', {
          chat_id: chatId,
          message_id: msgId,
          reply_markup: {
            inline_keyboard: [
              [
                { text: 'Wrong Industry', callback_data: `reason:${jobId}:industry` },
                { text: 'Location / Pay', callback_data: `reason:${jobId}:location_pay` },
                { text: 'Wrong Level', callback_data: `reason:${jobId}:level` },
              ],
            ],
          },
        }).catch(() => {});
      }
    } else if (data.startsWith('reason:')) {
      const parts = data.split(':');
      const jobId = parts[1] ?? '';
      const reasonKey = parts[2] ?? '';
      const reasonLabel = REASON_LABELS[reasonKey] ?? 'Not a fit';
      const job = getJobById(jobId);
      const entry = job ? `${reasonLabel} (${job.title} at ${job.company})` : reasonLabel;
      const nextReasons = Array.from(new Set([...session.rejectionReasons, entry])).slice(-15);
      updateTelegramSession(chatId, { rejectionReasons: nextReasons });
      await sendText(
        chatId,
        `Saved feedback: "${entry}". I'll avoid similar mismatches on your next /matches run.`
      );
    } else if (data.startsWith('apply:')) {
      const jobId = data.slice(6);
      const match = session.lastMatches.find((m) => m.job_id === jobId);
      const job = match?.job ?? getJobById(jobId);
      if (!job) {
        await sendText(
          chatId,
          'That older job is no longer in memory (the preview server may have restarted). Send /hunt to pull fresh jobs, then /matches.'
        );
      } else {
        const question =
          match?.gap_questions?.[0] ||
          `What is one project or result that best proves you can deliver as ${job.title} at ${job.company}?`;
        updateTelegramSession(chatId, {
          pendingApplyJobId: job.id,
          pendingGapQuestion: question,
        });
        await sendText(
          chatId,
          `Before I draft your tailored CV and cover note for ${job.title} at ${job.company}, quick 30-second question:\n\n${question}\n\nReply here with a sentence or two.`
        );
      }
    } else if (data.startsWith('applied:')) {
      const packId = data.slice(8).trim();
      const updated = markApplyPackApplied(packId);
      if (updated) {
        await sendText(
          chatId,
          `✅ Logged as Applied: ${updated.jobTitle} at ${updated.company}. Good luck — send /matches whenever you want to prep your next application.`
        );
      } else {
        await sendText(chatId, 'Could not find that pack in memory. It may have cleared after a server restart.');
      }
    }
    return;
  }

  const message = update.message;
  if (!message?.chat?.id) return;

  const chatId = String(message.chat.id);
  const session = getTelegramSession(chatId);
  const text = (message.text ?? '').trim();
  const cmd = normalizeCommand(text);

  if (cmd === '/start') {
    updateTelegramSession(chatId, { pendingApplyJobId: null, pendingGapQuestion: null });
    await sendText(
      chatId,
      'Welcome to Scout — your ethical, zero-noise job hunter.\n\n1. Choose your preferred work mode below.\n2. Upload your CV (.pdf / .txt) or paste it directly here.\n3. Send /hunt to pull live jobs, then /matches to score top roles.\n4. Tap Prepare / Apply for your tailored PDF CV & Auto-Fill Kit (or send /autofill anytime).',
      workModeKeyboard()
    );
  } else if (cmd === '/autofill' || cmd === '/pack') {
    const latest = getLatestApplyPack();
    if (!latest) {
      await sendText(
        chatId,
        'No Auto-Fill Kit is saved yet. Send /hunt, then /matches, tap Prepare / Apply on a role, and reply to the question to generate your kit and PDF.'
      );
    } else {
      await sendApplyPackToTelegram(
        chatId,
        latest.jobTitle,
        latest.company,
        latest.jobUrl,
        latest.pack,
        latest.id
      );
    }
  } else if (cmd === '/apply') {
    const requestedJobId = text.split(/\s+/).slice(1).join(' ').trim();
    if (!requestedJobId) {
      if (session.lastMatches.length === 0) {
        await sendText(
          chatId,
          'Usage: /apply <job_id>\nRun /hunt and /matches first to see your scored roles and tap Prepare / Apply.'
        );
      } else {
        const list = session.lastMatches
          .map((m) => `• ${m.match_score}% ${m.job.title} (${m.job.company}) — /apply ${m.job_id}`)
          .join('\n');
        await sendText(chatId, `Pick a role to prepare your Auto-Fill Kit:\n\n${list}`);
      }
    } else {
      const match = session.lastMatches.find((m) => m.job_id === requestedJobId);
      const job = match?.job ?? getJobById(requestedJobId);
      if (!job) {
        await sendText(
          chatId,
          `I couldn't find job ID "${requestedJobId}". Send /matches to refresh your list.`
        );
      } else {
        const question =
          match?.gap_questions?.[0] ||
          `What is one project or result that best proves you can deliver as ${job.title} at ${job.company}?`;
        updateTelegramSession(chatId, {
          pendingApplyJobId: job.id,
          pendingGapQuestion: question,
        });
        await sendText(
          chatId,
          `Before I draft your tailored CV and Auto-Fill Kit for ${job.title} at ${job.company}, quick 30-second question:\n\n${question}\n\nReply here with a sentence or two.`
        );
      }
    }
  } else if (cmd === '/packjson') {
    const latest = getLatestApplyPack();
    if (!latest) {
      await sendText(
        chatId,
        'No Auto-Fill Kit is saved yet. Send /hunt, then /matches, tap Prepare / Apply on a role, and reply to the question first.'
      );
    } else {
      const jsonBuffer = Buffer.from(JSON.stringify(latest, null, 2), 'utf8');
      await sendTelegramDocument(
        chatId,
        jsonBuffer,
        'scout-latest-pack.json',
        'application/json',
        `Pack JSON for ${latest.jobTitle} at ${latest.company}. Open this file, copy all text, and paste it into "Paste Pack JSON" in the Scout Chrome extension.`
      );
    }
  } else if (cmd === '/extension') {
    const rawOrigin =
      process.env.APP_URL?.trim() ||
      (process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}`
        : process.env.VERCEL_URL
          ? `https://${process.env.VERCEL_URL.trim()}`
          : '');
    let safeOrigin = '';
    if (rawOrigin && (rawOrigin.startsWith('https://') || rawOrigin.startsWith('http://'))) {
      try {
        safeOrigin = new URL(rawOrigin).origin;
      } catch {
        safeOrigin = '';
      }
    }
    const buffer = await buildExtensionZipBuffer(safeOrigin);
    await sendTelegramDocument(
      chatId,
      buffer,
      'scout-chrome-extension.zip',
      'application/zip',
      'Scout Auto-Fill Chrome Extension (.zip). On desktop Chrome: unzip, open chrome://extensions, enable Developer mode, and click Load unpacked.'
    );
  } else if (cmd === '/hunt') {
    const now = Date.now();
    const lastHunt = lastTelegramHuntByChat.get(chatId) ?? 0;
    const remainingSec = Math.ceil((lastHunt + TELEGRAM_HUNT_COOLDOWN_MS - now) / 1000);
    if (remainingSec > 0) {
      await sendText(
        chatId,
        `Cooldown active — please wait ${remainingSec}s before running /hunt again. Send /matches to score jobs already in your pool.`
      );
      return;
    }
    lastTelegramHuntByChat.set(chatId, now);
    await sendText(
      chatId,
      'Hunting live verified jobs across Greenhouse, Lever, Ashby, Remotive, WeWorkRemotely, Jobicy, RemoteOK, and Arbeitnow...'
    );
    const hunted = await runHunt({});
    await sendText(
      chatId,
      `Hunt complete.\n• Total fetched: ${hunted.summary.totalFetched}\n• Verified safe in pool: ${hunted.summary.safeVerified}\n• Flagged / restricted: ${hunted.summary.flaggedOrRestricted}\n\nSend /matches whenever your CV is uploaded.`
    );
  } else if (cmd === '/matches') {
    if (!session.cvText.trim()) {
      await sendText(
        chatId,
        'I need your CV first. Upload a .pdf or .txt file, or paste your CV text in this chat.'
      );
    } else {
      await sendText(chatId, 'Scoring verified jobs against your CV and preferences...');
      const result = await runMatch({
        cvText: session.cvText,
        workModePreference: session.workModePreference,
        rejectionReasons: session.rejectionReasons,
        includeRestricted: session.includeRestricted,
      });
      updateTelegramSession(chatId, { lastMatches: result.matches });

      if (result.matches.length === 0) {
        await sendText(
          chatId,
          'No safe matching jobs in the pool yet. Send /hunt to fetch fresh roles.'
        );
      } else {
        for (const m of result.matches) {
          const card =
            `${m.match_score}% match · ${m.job.title}\n` +
            `${m.job.company} · ${m.job.location}\n\n` +
            `Why it fits: ${m.why_it_fits}\n` +
            `Watch out: ${m.watch_out}\n\n` +
            `${m.job.url}`;
          await sendText(chatId, card, {
            inline_keyboard: [
              [
                { text: '👍 Prepare / Apply', callback_data: `apply:${m.job_id}` },
                { text: '👎 Not for me', callback_data: `reject:${m.job_id}` },
              ],
            ],
          });
        }
      }
    }
  } else if (message.document) {
    const mime = message.document.mime_type ?? '';
    const fileName = (message.document.file_name ?? '').toLowerCase();
    if (mime === 'application/pdf' || fileName.endsWith('.pdf')) {
      await sendText(chatId, 'Reading your PDF CV...');
      const downloaded = await downloadTelegramFileBase64(message.document.file_id);
      const extracted = await extractCvFromPdf(downloaded.base64);
      updateTelegramSession(chatId, { cvText: extracted });
      await sendText(
        chatId,
        `CV saved (${extracted.length} characters extracted). Choose your work mode or send /matches to score jobs.`,
        workModeKeyboard()
      );
    } else if (mime.startsWith('text/') || fileName.endsWith('.txt')) {
      const downloaded = await downloadTelegramFileBase64(message.document.file_id);
      const extracted = (downloaded.text ?? '').trim();
      updateTelegramSession(chatId, { cvText: extracted });
      await sendText(
        chatId,
        `Text CV saved (${extracted.length} characters). Send /matches to score verified roles.`,
        workModeKeyboard()
      );
    } else {
      await sendText(
        chatId,
        'Please upload a .pdf or .txt CV file, or paste your CV directly as a message.'
      );
    }
  } else if (session.pendingApplyJobId && text.length > 0) {
    const pendingId = session.pendingApplyJobId;
    const question = session.pendingGapQuestion ?? undefined;
    const job =
      session.lastMatches.find((m) => m.job_id === pendingId)?.job ?? getJobById(pendingId);

    if (!job) {
      updateTelegramSession(chatId, { pendingApplyJobId: null, pendingGapQuestion: null });
      await sendText(
        chatId,
        'That job is no longer in memory (the server may have restarted or switched serverless instances). Send /hunt to refresh jobs, then /matches.'
      );
    } else if (!session.cvText.trim()) {
      await sendText(
        chatId,
        'I lost your saved CV after a server restart. Please upload your .pdf/.txt CV (or paste it here), then reply again to draft your Auto-Fill Kit.'
      );
    } else {
      await sendText(
        chatId,
        `Drafting your Cover Note, Auto-Fill Kit, and tailored PDF CV for ${job.title} at ${job.company}...`
      );
      const pack = await runApplyPack({
        cvText: session.cvText,
        job,
        gapQuestion: question,
        gapAnswer: text,
      });
      // Only clear pendingApplyJobId after generation succeeds
      updateTelegramSession(chatId, { pendingApplyJobId: null, pendingGapQuestion: null });
      const saved = recordApplyPack({
        jobId: job.id,
        chatId,
        source: 'telegram',
        status: 'ready',
        jobTitle: job.title,
        company: job.company,
        jobUrl: job.url,
        pack,
        createdAt: new Date().toISOString(),
      });
      await sendApplyPackToTelegram(chatId, job.title, job.company, job.url, pack, saved.id);
    }
  } else if (text.length >= 120) {
    updateTelegramSession(chatId, { cvText: text });
    await sendText(
      chatId,
      `CV text saved (${text.length} characters). Pick your work mode below or send /matches to score verified openings.`,
      workModeKeyboard()
    );
  } else if (text.length > 0) {
    await sendText(
      chatId,
      'Send /start to begin, /hunt to refresh verified jobs, /matches to view top roles, /autofill for your latest kit, /packjson for Chrome extension JSON, /extension for the .zip, or upload/paste your CV.',
      workModeKeyboard()
    );
  }
}

export async function handleTelegramWebhook(req: Request, res: Response): Promise<void> {
  if (!verifyTelegramSecret(req)) {
    res.status(401).json({ ok: false, error: 'Invalid Telegram webhook secret.' });
    return;
  }

  const tokenConfigured = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
  const update = req.body as TelegramUpdate | undefined;

  if (!update || typeof update !== 'object') {
    res.status(400).json({ ok: false, error: 'Invalid update payload.' });
    return;
  }

  if (!tokenConfigured) {
    res.status(200).json({
      ok: true,
      configured: false,
      message: 'TELEGRAM_BOT_TOKEN is not set yet. Add it in Settings > Secrets to enable live bot replies.',
    });
    return;
  }

  try {
    await processTelegramUpdate(update);
    pollingState.processedCount++;
    res.status(200).json({ ok: true });
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(err);
    console.error('Telegram webhook error:', safeMsg);
    const chatId =
      update.message?.chat?.id ?? update.callback_query?.message?.chat?.id;
    if (chatId) {
      await sendText(
        String(chatId),
        `Sorry, something went wrong while handling that request: ${safeMsg}\n\nTry again in a moment (or send /hunt if the server recently restarted).`
      ).catch(() => {});
    }
    // Always return 200 to prevent Telegram retry storms while surfacing error safely in JSON
    res.status(200).json({ ok: false, error: safeMsg });
  }
}

export function getTelegramPollingStatus(): TelegramPollingStatus {
  return { ...pollingState };
}

export function stopTelegramPolling(): TelegramPollingStatus {
  pollingState.running = false;
  if (pollingAbortController) {
    pollingAbortController.abort();
    pollingAbortController = null;
  }
  return getTelegramPollingStatus();
}

export async function startTelegramPolling(options?: {
  force?: boolean;
}): Promise<TelegramPollingStatus> {
  if (process.env.VERCEL) {
    pollingState.running = false;
    pollingState.lastError =
      'Long polling is disabled on Vercel serverless. Register your webhook URL (/api/telegram) with Telegram setWebhook instead.';
    return getTelegramPollingStatus();
  }
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    pollingState.running = false;
    pollingState.lastError = 'TELEGRAM_BOT_TOKEN is not set in Settings > Secrets.';
    return getTelegramPollingStatus();
  }
  if (pollingState.running) {
    return getTelegramPollingStatus();
  }

  // Prevent preview auto-start from silently deleting a live external webhook (e.g. Vercel)
  if (!options?.force) {
    try {
      const infoRes = (await telegramApiCall('getWebhookInfo', {})) as {
        ok?: boolean;
        result?: { url?: string };
      } | null;
      const existingUrl = infoRes?.result?.url?.trim() || '';
      if (existingUrl) {
        let host = existingUrl;
        try {
          host = new URL(existingUrl).host;
        } catch {
          // Keep raw fallback
        }
        pollingState.running = false;
        pollingState.lastError = `Active webhook detected at ${host}. Preview auto-polling skipped so it does not overwrite your live webhook.`;
        return getTelegramPollingStatus();
      }
    } catch {
      // Proceed cautiously if webhook info lookup fails transiently
    }
  }

  pollingState.running = true;
  pollingState.startedAt = new Date().toISOString();
  pollingState.lastError = null;
  const controller = new AbortController();
  pollingAbortController = controller;

  // Run loop in background without blocking the HTTP response
  void (async () => {
    try {
      // Remove any stale webhook only when no active webhook existed or user forced polling
      await telegramApiCall('deleteWebhook', { drop_pending_updates: false }).catch((err) => {
        pollingState.lastError = sanitizeErrorMessage(err);
      });

      while (pollingState.running && !controller.signal.aborted) {
        try {
          const url = `https://api.telegram.org/bot${token}/getUpdates?timeout=20&limit=20&offset=${pollingOffset}`;
          const response = await fetch(url, {
            method: 'GET',
            signal: controller.signal,
          });
          pollingState.lastPollAt = new Date().toISOString();

          if (!response.ok) {
            throw new Error(`Telegram getUpdates HTTP ${response.status}`);
          }

          const payload = (await response.json()) as {
            ok: boolean;
            description?: string;
            result?: TelegramUpdate[];
          };

          if (!payload.ok) {
            throw new Error(payload.description || 'Telegram getUpdates failed');
          }

          pollingState.lastError = null;
          const updates = Array.isArray(payload.result) ? payload.result : [];

          for (const update of updates) {
            if (typeof update.update_id === 'number' && update.update_id >= pollingOffset) {
              pollingOffset = update.update_id + 1;
            }
            if (!pollingState.running || controller.signal.aborted) break;
            try {
              await processTelegramUpdate(update);
              pollingState.processedCount++;
            } catch (procErr) {
              const safeProcErr = sanitizeErrorMessage(procErr);
              pollingState.lastError = safeProcErr;
              console.error('Telegram polling update error:', safeProcErr);
              const chatId =
                update.message?.chat?.id ?? update.callback_query?.message?.chat?.id;
              if (chatId) {
                await sendText(
                  String(chatId),
                  `Sorry, something went wrong while handling that request: ${safeProcErr}\n\nTry again in a moment (or send /hunt if the server recently restarted).`
                ).catch(() => {});
              }
            }
          }
        } catch (err) {
          if (controller.signal.aborted || !pollingState.running) break;
          const safeErr = sanitizeErrorMessage(err);
          pollingState.lastError = safeErr;
          await new Promise((r) => setTimeout(r, 2500));
        }
      }
    } finally {
      if (pollingAbortController === controller) {
        pollingAbortController = null;
      }
      pollingState.running = false;
    }
  })();

  return getTelegramPollingStatus();
}
