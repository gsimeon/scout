import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { WorkModePreference } from '../../shared/types.ts';
import { getJobById, getTelegramSession, updateTelegramSession } from '../store.ts';
import { extractCvFromPdf, runApplyPack, runHunt, runMatch } from '../services/scout.ts';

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
  await telegramApiCall('sendMessage', {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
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

  // Acknowledge Telegram promptly while executing safely
  try {
    if (update.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message?.chat?.id ? String(cq.message.chat.id) : '';
      const data = cq.data ?? '';

      await telegramApiCall('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {});
      if (!chatId) {
        res.status(200).json({ ok: true });
        return;
      }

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
        await sendText(chatId, `Saved feedback: "${entry}". I'll avoid similar mismatches on your next /matches run.`);
      } else if (data.startsWith('apply:')) {
        const jobId = data.slice(6);
        const match = session.lastMatches.find((m) => m.job_id === jobId);
        const job = match?.job ?? getJobById(jobId);
        if (!job) {
          await sendText(chatId, 'That job is no longer in the pool. Run /matches to refresh.');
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
      }

      res.status(200).json({ ok: true });
      return;
    }

    const message = update.message;
    if (!message?.chat?.id) {
      res.status(200).json({ ok: true });
      return;
    }

    const chatId = String(message.chat.id);
    const session = getTelegramSession(chatId);
    const text = (message.text ?? '').trim();

    if (text === '/start') {
      updateTelegramSession(chatId, { pendingApplyJobId: null, pendingGapQuestion: null });
      await sendText(
        chatId,
        'Welcome to Scout — your ethical, zero-noise job hunter.\n\n1. Choose your preferred work mode below.\n2. Upload your CV (.pdf / .txt) or paste it directly here.\n3. Use /matches to get top screened opportunities.',
        workModeKeyboard()
      );
    } else if (text === '/hunt') {
      await sendText(chatId, 'Hunting live verified jobs across Greenhouse, Lever, Ashby, Remotive, and WeWorkRemotely...');
      const hunted = await runHunt({});
      await sendText(
        chatId,
        `Hunt complete.\n• Total fetched: ${hunted.summary.totalFetched}\n• Verified safe in pool: ${hunted.summary.safeVerified}\n• Flagged / restricted: ${hunted.summary.flaggedOrRestricted}\n\nTap /matches whenever you're ready.`
      );
    } else if (text === '/matches') {
      if (!session.cvText.trim()) {
        await sendText(chatId, 'I need your CV first. Upload a .pdf or .txt file, or paste your CV text in this chat.');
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
          await sendText(chatId, 'No safe matching jobs in the pool yet. Run /hunt to fetch fresh roles.');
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
        await sendText(chatId, `Text CV saved (${extracted.length} characters). Send /matches to score verified roles.`, workModeKeyboard());
      } else {
        await sendText(chatId, 'Please upload a .pdf or .txt CV file, or paste your CV directly as a message.');
      }
    } else if (session.pendingApplyJobId && text.length > 0) {
      const job = getJobById(session.pendingApplyJobId);
      const question = session.pendingGapQuestion ?? undefined;
      updateTelegramSession(chatId, { pendingApplyJobId: null, pendingGapQuestion: null });

      if (!job) {
        await sendText(chatId, 'That job is no longer available. Run /matches to pick another.');
      } else {
        await sendText(chatId, `Drafting your tailored cover note and ATS CV summary for ${job.title} at ${job.company}...`);
        const pack = await runApplyPack({
          cvText: session.cvText,
          job,
          gapQuestion: question,
          gapAnswer: text,
        });
        const topBullets = pack.tailored_cv.experience
          .slice(0, 2)
          .map((e) => `${e.role} @ ${e.company}\n${e.bullets.map((b) => `• ${b}`).join('\n')}`)
          .join('\n\n');
        const fields = pack.form_fields;
        const quickCopy = fields
          ? [
              fields.email ? `Email: ${fields.email}` : '',
              fields.phone ? `Phone: ${fields.phone}` : '',
              fields.linkedinUrl ? `LinkedIn: ${fields.linkedinUrl}` : '',
              fields.whyThisRole ? `\nWhy this role:\n${fields.whyThisRole}` : '',
            ]
              .filter(Boolean)
              .join('\n')
          : '';
        await sendText(
          chatId,
          `Cover Note for ${job.company}:\n\n${pack.cover_note}\n\n---\nTailored Headline: ${pack.tailored_cv.headline}\n\n${topBullets}${quickCopy ? `\n\n---\nQuick-Fill Fields:\n${quickCopy}` : ''}\n\nApply directly: ${job.url}\n(Open the form, review legal/CAPTCHA steps, and submit — Scout never auto-submits without your review.)`
        );
      }
    } else if (text.length >= 120) {
      updateTelegramSession(chatId, { cvText: text });
      await sendText(
        chatId,
        `CV text saved (${text.length} characters). Pick your work mode below or run /matches to score verified openings.`,
        workModeKeyboard()
      );
    } else if (text.length > 0) {
      await sendText(
        chatId,
        'Send /start to begin, /hunt to refresh verified jobs, /matches to view top roles, or upload/paste your CV.',
        workModeKeyboard()
      );
    }

    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Telegram webhook error:', err instanceof Error ? err.message : err);
    // Still return 200 to prevent Telegram retry storms while surfacing error safely in JSON
    res.status(200).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Webhook processing failed.',
    });
  }
}
