import { GoogleGenAI } from '@google/genai';

export const SCOUT_MODEL = 'gemini-3.5-flash-lite';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to enable Scout AI screening and matching.'
    );
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function getHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const record = err as Record<string, unknown>;
  if (typeof record.status === 'number') return record.status;
  if (typeof record.code === 'number') return record.code;
  const message = typeof record.message === 'string' ? record.message : '';
  const match = message.match(/\b(429|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

function formatGeminiError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return new Error(
      'Gemini API key was rejected or lacks permission. Please verify GEMINI_API_KEY in Settings > Secrets.'
    );
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return new Error(
      'Gemini rate limit or quota reached (429). Please wait a moment and try again, or check quota in Settings > Secrets.'
    );
  }
  return err instanceof Error ? err : new Error(raw);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function generateStructuredJson<T>(options: {
  systemInstruction: string;
  input:
    | string
    | Array<
        | { type: 'text'; text: string }
        | { type: 'document'; mime_type: string; data: string }
        | { type: 'audio'; mime_type: string; data: string }
      >;
  schema: Record<string, unknown>;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  model?: string;
}): Promise<T> {
  const ai = getGeminiClient();
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const interaction = await ai.interactions.create({
        model: options.model ?? SCOUT_MODEL,
        input: options.input,
        system_instruction: options.systemInstruction,
        generation_config: {
          thinking_level: options.thinkingLevel ?? 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: options.schema,
        },
        store: false,
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        throw new Error('Gemini returned an empty response.');
      }

      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      return JSON.parse(cleaned) as T;
    } catch (err) {
      const status = getHttpStatus(err);
      const retryable = status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
      if (retryable && attempt < maxAttempts) {
        const delayMs = 600 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 200);
        await sleep(delayMs);
        continue;
      }
      throw formatGeminiError(err);
    }
  }

  throw new Error('Gemini request failed after retries.');
}

export async function extractTextWithGeminiDocument(base64Data: string, mimeType: string): Promise<string> {
  const ai = getGeminiClient();
  try {
    const interaction = await ai.interactions.create({
      model: SCOUT_MODEL,
      input: [
        {
          type: 'document',
          mime_type: mimeType,
          data: base64Data,
        },
        {
          type: 'text',
          text: 'Extract all readable text from this resume/CV accurately in clean reading order. Preserve headings, names, contact info, roles, companies, dates, skills, bullet points, and education. Return plain text only with no commentary.',
        },
      ],
      system_instruction:
        'You are a precise resume text extractor. Never invent, summarize away, or omit employment details, dates, or contact lines. Output plain text only.',
      generation_config: {
        thinking_level: 'minimal',
      },
      store: false,
    });

    const text = interaction.output_text?.trim() ?? '';
    if (!text) {
      throw new Error('Could not extract readable text from this PDF.');
    }
    return text;
  } catch (err) {
    throw formatGeminiError(err);
  }
}

export async function searchWebWithGemini(options: {
  systemInstruction: string;
  input: string;
}): Promise<{ text: string; citations: Array<{ url: string; title?: string }> }> {
  const ai = getGeminiClient();
  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: options.input,
      system_instruction: options.systemInstruction,
      tools: [{ type: 'google_search' }],
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
    });

    const citationsByUrl = new Map<string, { url: string; title?: string }>();
    for (const step of interaction.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url && !citationsByUrl.has(ann.url)) {
                citationsByUrl.set(ann.url, {
                  url: ann.url,
                  title: ann.title,
                });
              }
            }
          }
        }
      }
    }

    return {
      text: interaction.output_text?.trim() ?? '',
      citations: Array.from(citationsByUrl.values()),
    };
  } catch (err) {
    throw formatGeminiError(err);
  }
}
