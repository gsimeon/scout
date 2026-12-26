import crypto from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import type { HuntSourceStatus, JobSource, RawJob } from '../../shared/types.ts';

const SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const FETCH_TIMEOUT_MS = 9500;
const USER_AGENT = 'ScoutCareerCopilot/1.0 (+https://scout.local)';

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&ndash;': '-',
  '&mdash;': '—',
  '&rsquo;': "'",
  '&lsquo;': "'",
  '&rdquo;': '"',
  '&ldquo;': '"',
  '&hellip;': '...',
};

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&[a-z0-9#]+;/gi, (entity) => HTML_ENTITIES[entity.toLowerCase()] ?? entity);
}

export function stripHtml(raw: string | null | undefined, maxLength = 2600): string {
  if (!raw) return '';
  let text = decodeHtmlEntities(String(raw));
  text = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  text = decodeHtmlEntities(text)
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

export function safeHttpUrl(candidate: string | null | undefined): string | null {
  if (!candidate || typeof candidate !== 'string') return null;
  try {
    const parsed = new URL(candidate.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function parseSlugs(raw: string | undefined, defaults: string[]): string[] {
  const source = typeof raw === 'string' && raw.trim().length > 0 ? raw : defaults.join(',');
  const cleaned = source
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((slug) => SLUG_REGEX.test(slug));
  return Array.from(new Set(cleaned)).slice(0, 8);
}

function normalizePart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function buildDedupeKey(company: string, title: string, location: string): string {
  return `${normalizePart(company)}|${normalizePart(title)}|${normalizePart(location)}`;
}

function buildJobId(dedupeKey: string): string {
  return `job_${crypto.createHash('sha1').update(dedupeKey).digest('hex').slice(0, 12)}`;
}

function formatCompanyName(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

async function fetchGreenhouse(slugs: string[]): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  const jobs: RawJob[] = [];
  const errors: string[] = [];

  await Promise.all(
    slugs.map(async (slug) => {
      try {
        const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
        const data = (await fetchJson(url)) as {
          jobs?: Array<{
            title?: string;
            absolute_url?: string;
            location?: { name?: string };
            content?: string;
            updated_at?: string;
            first_published?: string;
          }>;
        };
        const list = Array.isArray(data.jobs) ? data.jobs.slice(0, 18) : [];
        const company = formatCompanyName(slug);
        for (const item of list) {
          const title = stripHtml(item.title, 180);
          const safeUrl = safeHttpUrl(item.absolute_url);
          if (!title || !safeUrl) continue;
          const location = stripHtml(item.location?.name, 140) || 'Not specified';
          const dedupeKey = buildDedupeKey(company, title, location);
          jobs.push({
            id: buildJobId(dedupeKey),
            dedupeKey,
            source: 'greenhouse',
            sourceSlug: slug,
            company,
            title,
            location,
            url: safeUrl,
            description: stripHtml(item.content, 2400),
            publishedAt: item.first_published || item.updated_at || null,
            compensation: null,
          });
        }
      } catch (err) {
        errors.push(`${slug}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    })
  );

  return {
    jobs,
    status: {
      source: 'greenhouse',
      label: 'Greenhouse',
      fetched: jobs.length,
      ok: jobs.length > 0 || errors.length === 0,
      error: errors.length > 0 ? errors.join('; ') : undefined,
    },
  };
}

async function fetchLever(slugs: string[]): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  const jobs: RawJob[] = [];
  const errors: string[] = [];

  await Promise.all(
    slugs.map(async (slug) => {
      try {
        const url = `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
        const data = await fetchJson(url);
        if (!Array.isArray(data)) {
          throw new Error('Unexpected response format');
        }
        const company = formatCompanyName(slug);
        for (const item of data.slice(0, 18) as Array<{
          text?: string;
          hostedUrl?: string;
          applyUrl?: string;
          categories?: { location?: string; team?: string; commitment?: string };
          workplaceType?: string;
          descriptionPlain?: string;
          description?: string;
          additionalPlain?: string;
          createdAt?: number;
        }>) {
          const title = stripHtml(item.text, 180);
          const safeUrl = safeHttpUrl(item.hostedUrl || item.applyUrl);
          if (!title || !safeUrl) continue;
          const locParts = [item.categories?.location, item.workplaceType].filter(Boolean);
          const location = stripHtml(locParts.join(' · '), 140) || 'Not specified';
          const desc = [item.descriptionPlain || stripHtml(item.description, 1800), item.additionalPlain]
            .filter(Boolean)
            .join('\n')
            .slice(0, 2400);
          const dedupeKey = buildDedupeKey(company, title, location);
          jobs.push({
            id: buildJobId(dedupeKey),
            dedupeKey,
            source: 'lever',
            sourceSlug: slug,
            company,
            title,
            location,
            url: safeUrl,
            description: stripHtml(desc, 2400),
            publishedAt: item.createdAt ? new Date(item.createdAt).toISOString() : null,
            compensation: null,
          });
        }
      } catch (err) {
        errors.push(`${slug}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    })
  );

  return {
    jobs,
    status: {
      source: 'lever',
      label: 'Lever',
      fetched: jobs.length,
      ok: jobs.length > 0 || errors.length === 0,
      error: errors.length > 0 ? errors.join('; ') : undefined,
    },
  };
}

async function fetchAshby(slugs: string[]): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  const jobs: RawJob[] = [];
  const errors: string[] = [];

  await Promise.all(
    slugs.map(async (slug) => {
      try {
        const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`;
        const data = (await fetchJson(url)) as {
          jobs?: Array<{
            title?: string;
            location?: string;
            secondaryLocations?: Array<{ location?: string }>;
            isRemote?: boolean;
            workplaceType?: string;
            jobUrl?: string;
            applyUrl?: string;
            descriptionPlain?: string;
            descriptionHtml?: string;
            publishedAt?: string;
            compensation?: { compensationTierSummary?: string };
          }>;
        };
        const list = Array.isArray(data.jobs) ? data.jobs.slice(0, 18) : [];
        const company = formatCompanyName(slug);
        for (const item of list) {
          const title = stripHtml(item.title, 180);
          const safeUrl = safeHttpUrl(item.jobUrl || item.applyUrl);
          if (!title || !safeUrl) continue;
          const secondary = item.secondaryLocations?.map((l) => l.location).filter(Boolean).slice(0, 2) ?? [];
          const locBase = [item.location, ...secondary].filter(Boolean).join(', ');
          const location =
            stripHtml(
              item.isRemote && !locBase.toLowerCase().includes('remote')
                ? `${locBase ? `${locBase} (Remote)` : 'Remote'}`
                : locBase || item.workplaceType || 'Remote',
              140
            ) || 'Not specified';
          const description = stripHtml(item.descriptionPlain || item.descriptionHtml, 2400);
          const dedupeKey = buildDedupeKey(company, title, location);
          jobs.push({
            id: buildJobId(dedupeKey),
            dedupeKey,
            source: 'ashby',
            sourceSlug: slug,
            company,
            title,
            location,
            url: safeUrl,
            description,
            publishedAt: item.publishedAt || null,
            compensation: item.compensation?.compensationTierSummary || null,
          });
        }
      } catch (err) {
        errors.push(`${slug}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    })
  );

  return {
    jobs,
    status: {
      source: 'ashby',
      label: 'Ashby',
      fetched: jobs.length,
      ok: jobs.length > 0 || errors.length === 0,
      error: errors.length > 0 ? errors.join('; ') : undefined,
    },
  };
}

async function fetchRemotive(): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  try {
    const data = (await fetchJson('https://remotive.com/api/remote-jobs?limit=25')) as {
      jobs?: Array<{
        title?: string;
        company_name?: string;
        candidate_required_location?: string;
        url?: string;
        description?: string;
        publication_date?: string;
        salary?: string;
      }>;
    };
    const list = Array.isArray(data.jobs) ? data.jobs : [];
    const jobs: RawJob[] = [];
    for (const item of list) {
      const title = stripHtml(item.title, 180);
      const company = stripHtml(item.company_name, 120) || 'Unknown Company';
      const safeUrl = safeHttpUrl(item.url);
      if (!title || !safeUrl) continue;
      const location = stripHtml(item.candidate_required_location, 140) || 'Worldwide Remote';
      const dedupeKey = buildDedupeKey(company, title, location);
      jobs.push({
        id: buildJobId(dedupeKey),
        dedupeKey,
        source: 'remotive',
        company,
        title,
        location,
        url: safeUrl,
        description: stripHtml(item.description, 2400),
        publishedAt: item.publication_date || null,
        compensation: item.salary ? stripHtml(item.salary, 100) : null,
      });
    }
    return {
      jobs,
      status: {
        source: 'remotive',
        label: 'Remotive',
        fetched: jobs.length,
        ok: true,
      },
    };
  } catch (err) {
    return {
      jobs: [],
      status: {
        source: 'remotive',
        label: 'Remotive',
        fetched: 0,
        ok: false,
        error: err instanceof Error ? err.message : 'failed',
      },
    };
  }
}

async function fetchWeWorkRemotely(): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  try {
    const response = await fetch('https://weworkremotely.com/remote-jobs.rss', {
      method: 'GET',
      headers: {
        Accept: 'application/rss+xml, application/xml, text/xml',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const xml = await response.text();
    const parser = new XMLParser({
      ignoreAttributes: true,
      processEntities: true,
      trimValues: true,
    });
    const parsed = parser.parse(xml) as {
      rss?: {
        channel?: {
          item?: Array<{
            title?: string;
            link?: string;
            description?: string;
            region?: string;
            pubDate?: string;
          }> | {
            title?: string;
            link?: string;
            description?: string;
            region?: string;
            pubDate?: string;
          };
        };
      };
    };

    const rawItems = parsed.rss?.channel?.item;
    const list = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];
    const jobs: RawJob[] = [];

    for (const item of list.slice(0, 25)) {
      const fullTitle = stripHtml(item.title, 220);
      const safeUrl = safeHttpUrl(item.link);
      if (!fullTitle || !safeUrl) continue;

      let company = 'Remote Employer';
      let title = fullTitle;
      const colonIdx = fullTitle.indexOf(':');
      if (colonIdx > 0 && colonIdx < 60) {
        company = fullTitle.slice(0, colonIdx).trim();
        title = fullTitle.slice(colonIdx + 1).trim();
      }

      const location = stripHtml(item.region, 140) || 'Anywhere in the World';
      const dedupeKey = buildDedupeKey(company, title, location);
      jobs.push({
        id: buildJobId(dedupeKey),
        dedupeKey,
        source: 'weworkremotely',
        company,
        title,
        location,
        url: safeUrl,
        description: stripHtml(item.description, 2400),
        publishedAt: item.pubDate ? new Date(item.pubDate).toISOString() : null,
        compensation: null,
      });
    }

    return {
      jobs,
      status: {
        source: 'weworkremotely',
        label: 'WeWorkRemotely',
        fetched: jobs.length,
        ok: true,
      },
    };
  } catch (err) {
    return {
      jobs: [],
      status: {
        source: 'weworkremotely',
        label: 'WeWorkRemotely',
        fetched: 0,
        ok: false,
        error: err instanceof Error ? err.message : 'failed',
      },
    };
  }
}

export interface FetchAllParams {
  greenhouseSlugs?: string;
  leverSlugs?: string;
  ashbySlugs?: string;
}

export async function fetchAllSources(params: FetchAllParams): Promise<{
  jobs: RawJob[];
  sources: HuntSourceStatus[];
  totalFetched: number;
}> {
  const ghSlugs = parseSlugs(params.greenhouseSlugs, ['paystack', 'flutterwave', 'monzo']);
  const lvSlugs = parseSlugs(params.leverSlugs, ['unlimit']);
  const abSlugs = parseSlugs(params.ashbySlugs, ['linear']);

  const [gh, lv, ab, rm, wwr] = await Promise.all([
    fetchGreenhouse(ghSlugs),
    fetchLever(lvSlugs),
    fetchAshby(abSlugs),
    fetchRemotive(),
    fetchWeWorkRemotely(),
  ]);

  const buckets: RawJob[][] = [gh.jobs, lv.jobs, ab.jobs, rm.jobs, wwr.jobs];
  const totalFetched = buckets.reduce((sum, b) => sum + b.length, 0);

  // Interleave across sources so every batch represents a balanced cross-section
  const interleaved: RawJob[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(...buckets.map((b) => b.length), 0);

  for (let i = 0; i < maxLen; i++) {
    for (const bucket of buckets) {
      const job = bucket[i];
      if (!job) continue;
      if (seen.has(job.dedupeKey)) continue;
      seen.add(job.dedupeKey);
      interleaved.push(job);
    }
  }

  return {
    jobs: interleaved,
    sources: [gh.status, lv.status, ab.status, rm.status, wwr.status],
    totalFetched,
  };
}
