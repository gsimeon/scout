import crypto from 'node:crypto';
import net from 'node:net';
import { XMLParser } from 'fast-xml-parser';
import type {
  HuntSourceStatus,
  JobCategory,
  RawJob,
  RegionFocus,
} from '../../shared/types.ts';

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

function extractSlugOrUrl(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      const parts = parsed.pathname.split('/').filter(Boolean);
      const first = parts[0]?.toLowerCase() ?? '';
      return SLUG_REGEX.test(first) ? first : '';
    } catch {
      return '';
    }
  }
  const lower = trimmed.toLowerCase();
  return SLUG_REGEX.test(lower) ? lower : '';
}

export function parseSlugs(raw: string | undefined, defaults: string[]): string[] {
  const source = typeof raw === 'string' && raw.trim().length > 0 ? raw : defaults.join(',');
  const cleaned = source
    .split(',')
    .map(extractSlugOrUrl)
    .filter(Boolean);
  return Array.from(new Set(cleaned)).slice(0, 8);
}

function normalizePart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function buildDedupeKey(company: string, title: string, location: string): string {
  return `${normalizePart(company)}|${normalizePart(title)}|${normalizePart(location)}`;
}

export function buildJobId(dedupeKey: string): string {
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

const REMOTIVE_CATEGORY_MAP: Partial<Record<JobCategory, string>> = {
  'software-dev': 'software-dev',
  design: 'design',
  writing: 'writing',
  'customer-support': 'customer-support',
  marketing: 'marketing',
  sales: 'sales',
  product: 'product',
  data: 'data',
  ops: 'devops-sysadmin',
};

const WWR_RSS_BY_CATEGORY: Partial<Record<JobCategory, string>> = {
  'software-dev': 'https://weworkremotely.com/categories/remote-programming-jobs.rss',
  design: 'https://weworkremotely.com/categories/remote-design-jobs.rss',
  writing: 'https://weworkremotely.com/categories/remote-copywriting-jobs.rss',
  'customer-support': 'https://weworkremotely.com/categories/remote-customer-support-jobs.rss',
  marketing: 'https://weworkremotely.com/categories/remote-sales-and-marketing-jobs.rss',
  sales: 'https://weworkremotely.com/categories/remote-sales-and-marketing-jobs.rss',
  product: 'https://weworkremotely.com/categories/remote-product-jobs.rss',
  data: 'https://weworkremotely.com/categories/remote-programming-jobs.rss',
  ops: 'https://weworkremotely.com/categories/remote-devops-sysadmin-jobs.rss',
};

async function fetchRemotive(
  query?: string,
  category?: JobCategory
): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  try {
    const qs = new URLSearchParams({ limit: '25' });
    if (query?.trim()) qs.set('search', query.trim().slice(0, 80));
    const remotiveCat = category && category !== 'all' ? REMOTIVE_CATEGORY_MAP[category] : undefined;
    if (remotiveCat) qs.set('category', remotiveCat);
    const data = (await fetchJson(`https://remotive.com/api/remote-jobs?${qs.toString()}`)) as {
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

async function fetchWeWorkRemotely(
  category?: JobCategory
): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  try {
    const rssUrl =
      (category && category !== 'all' ? WWR_RSS_BY_CATEGORY[category] : undefined) ||
      'https://weworkremotely.com/remote-jobs.rss';
    const response = await fetch(rssUrl, {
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

async function fetchJobicy(
  query?: string,
  regionFocus?: RegionFocus
): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  try {
    const qs = new URLSearchParams({ count: '25' });
    if (query?.trim()) {
      qs.set('tag', query.trim().split(/\s+/)[0].slice(0, 40));
    }
    if (regionFocus === 'nigeria_west_africa' || regionFocus === 'all_africa') {
      qs.set('geo', 'emea');
    } else if (regionFocus === 'africa_friendly_remote') {
      qs.set('geo', 'anywhere');
    }
    const data = (await fetchJson(`https://jobicy.com/api/v2/remote-jobs?${qs.toString()}`)) as {
      jobs?: Array<{
        jobTitle?: string;
        companyName?: string;
        jobGeo?: string;
        url?: string;
        jobDescription?: string;
        jobExcerpt?: string;
        pubDate?: string;
        annualSalaryMin?: number;
        annualSalaryMax?: number;
        salaryCurrency?: string;
      }>;
    };
    const list = Array.isArray(data.jobs) ? data.jobs : [];
    const jobs: RawJob[] = [];
    for (const item of list) {
      const title = stripHtml(item.jobTitle, 180);
      const company = stripHtml(item.companyName, 120) || 'Unknown Company';
      const safeUrl = safeHttpUrl(item.url);
      if (!title || !safeUrl) continue;
      const location = stripHtml(item.jobGeo, 140) || 'Anywhere';
      const compensation =
        item.annualSalaryMin && item.annualSalaryMax
          ? `${item.salaryCurrency || '$'}${item.annualSalaryMin}–${item.annualSalaryMax}`
          : null;
      const dedupeKey = buildDedupeKey(company, title, location);
      jobs.push({
        id: buildJobId(dedupeKey),
        dedupeKey,
        source: 'jobicy',
        company,
        title,
        location,
        url: safeUrl,
        description: stripHtml(item.jobDescription || item.jobExcerpt, 2400),
        publishedAt: item.pubDate || null,
        compensation,
      });
    }
    return {
      jobs,
      status: { source: 'jobicy', label: 'Jobicy', fetched: jobs.length, ok: true },
    };
  } catch (err) {
    return {
      jobs: [],
      status: {
        source: 'jobicy',
        label: 'Jobicy',
        fetched: 0,
        ok: false,
        error: err instanceof Error ? err.message : 'failed',
      },
    };
  }
}

async function fetchRemoteOk(query?: string): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  try {
    const firstTag = query?.trim() ? query.trim().split(/\s+/)[0].replace(/[^a-z0-9-]/gi, '') : '';
    const url = firstTag
      ? `https://remoteok.com/api?tag=${encodeURIComponent(firstTag.toLowerCase())}`
      : 'https://remoteok.com/api';
    const data = await fetchJson(url);
    if (!Array.isArray(data)) {
      throw new Error('Unexpected response format');
    }
    const jobs: RawJob[] = [];
    for (const raw of data.slice(1, 28) as Array<{
      position?: string;
      company?: string;
      location?: string;
      url?: string;
      apply_url?: string;
      description?: string;
      date?: string;
      salary_min?: number;
      salary_max?: number;
      tags?: string[];
    }>) {
      const title = stripHtml(raw.position, 180);
      const company = stripHtml(raw.company, 120) || 'Unknown Company';
      const safeUrl = safeHttpUrl(raw.apply_url || raw.url);
      if (!title || !safeUrl) continue;
      const location = stripHtml(raw.location, 140) || 'Worldwide Remote';
      const compensation =
        raw.salary_min && raw.salary_max ? `$${raw.salary_min}–$${raw.salary_max}` : null;
      const tagsLine = Array.isArray(raw.tags) && raw.tags.length > 0 ? `Tags: ${raw.tags.slice(0, 6).join(', ')}\n` : '';
      const dedupeKey = buildDedupeKey(company, title, location);
      jobs.push({
        id: buildJobId(dedupeKey),
        dedupeKey,
        source: 'remoteok',
        company,
        title,
        location,
        url: safeUrl,
        description: stripHtml(`${tagsLine}${raw.description || ''}`, 2400),
        publishedAt: raw.date || null,
        compensation,
      });
    }
    return {
      jobs,
      status: { source: 'remoteok', label: 'RemoteOK', fetched: jobs.length, ok: true },
    };
  } catch (err) {
    return {
      jobs: [],
      status: {
        source: 'remoteok',
        label: 'RemoteOK',
        fetched: 0,
        ok: false,
        error: err instanceof Error ? err.message : 'failed',
      },
    };
  }
}

async function fetchArbeitnow(): Promise<{ jobs: RawJob[]; status: HuntSourceStatus }> {
  try {
    const data = (await fetchJson('https://www.arbeitnow.com/api/job-board-api')) as {
      data?: Array<{
        title?: string;
        company_name?: string;
        location?: string;
        remote?: boolean;
        url?: string;
        description?: string;
        created_at?: number;
      }>;
    };
    const list = Array.isArray(data.data) ? data.data.slice(0, 25) : [];
    const jobs: RawJob[] = [];
    for (const item of list) {
      const title = stripHtml(item.title, 180);
      const company = stripHtml(item.company_name, 120) || 'Unknown Company';
      const safeUrl = safeHttpUrl(item.url);
      if (!title || !safeUrl) continue;
      const baseLoc = stripHtml(item.location, 120);
      const location = item.remote
        ? baseLoc && !baseLoc.toLowerCase().includes('remote')
          ? `${baseLoc} (Remote)`
          : baseLoc || 'Remote'
        : baseLoc || 'Not specified';
      const dedupeKey = buildDedupeKey(company, title, location);
      jobs.push({
        id: buildJobId(dedupeKey),
        dedupeKey,
        source: 'arbeitnow',
        company,
        title,
        location,
        url: safeUrl,
        description: stripHtml(item.description, 2400),
        publishedAt: item.created_at ? new Date(item.created_at * 1000).toISOString() : null,
        compensation: null,
      });
    }
    return {
      jobs,
      status: { source: 'arbeitnow', label: 'Arbeitnow', fetched: jobs.length, ok: true },
    };
  } catch (err) {
    return {
      jobs: [],
      status: {
        source: 'arbeitnow',
        label: 'Arbeitnow',
        fetched: 0,
        ok: false,
        error: err instanceof Error ? err.message : 'failed',
      },
    };
  }
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (
    clean === 'localhost' ||
    clean === 'localhost.localdomain' ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal')
  ) {
    return true;
  }
  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (ipVersion === 6) {
    if (clean === '::1' || clean === '::') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80')) return true;
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrLocalHostname(clean.slice(7));
    }
  }
  return false;
}

export async function fetchManualJobPage(rawUrl: string): Promise<{
  url: string;
  title: string;
  company: string;
  description: string;
}> {
  const safeUrl = safeHttpUrl(rawUrl);
  if (!safeUrl) {
    throw new Error('Please enter a valid http:// or https:// job posting URL.');
  }
  const parsed = new URL(safeUrl);
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error('Private or local network URLs are not allowed.');
  }

  const response = await fetch(safeUrl, {
    method: 'GET',
    headers: {
      Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
      'User-Agent': 'Mozilla/5.0 (compatible; ScoutCareerCopilot/1.0)',
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'follow',
  });

  if (response.url) {
    const finalParsed = new URL(response.url);
    if (isPrivateOrLocalHostname(finalParsed.hostname)) {
      throw new Error('Redirected to a disallowed private URL.');
    }
  }

  if (!response.ok) {
    throw new Error(`Site returned HTTP ${response.status}. Paste the job description text instead.`);
  }

  const rawHtml = (await response.text()).slice(0, 1_500_000);
  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const h1Match = rawHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const ogTitleMatch = rawHtml.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
  );
  const title =
    stripHtml(h1Match?.[1] || ogTitleMatch?.[1] || titleMatch?.[1] || '', 180) || 'Role Posting';

  const host = parsed.hostname.replace(/^www\./, '');
  const companyGuess = host.split('.')[0] || host;
  const company = companyGuess.charAt(0).toUpperCase() + companyGuess.slice(1);
  const description = stripHtml(rawHtml, 5000);

  if (description.length < 120) {
    throw new Error(
      'This site appears to block automated reading (login/CAPTCHA/JS wall). Please copy and paste the job description text below.'
    );
  }

  return {
    url: response.url || safeUrl,
    title,
    company,
    description,
  };
}

function scoreJobRelevance(
  job: RawJob,
  query?: string,
  regionFocus?: RegionFocus
): number {
  let score = 0;
  const hay = `${job.title} ${job.company} ${job.location} ${job.description.slice(0, 600)}`.toLowerCase();

  if (query?.trim()) {
    const tokens = query
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    for (const tok of tokens) {
      if (job.title.toLowerCase().includes(tok)) score += 6;
      else if (hay.includes(tok)) score += 2;
    }
  }

  if (regionFocus === 'nigeria_west_africa') {
    if (/\b(nigeria|lagos|abuja|port harcourt|west africa|ghana|accra|wat|africa)\b/i.test(hay)) {
      score += 8;
    } else if (/\b(worldwide|anywhere|global|emea)\b/i.test(hay)) {
      score += 3;
    }
  } else if (regionFocus === 'all_africa') {
    if (/\b(africa|nigeria|lagos|kenya|nairobi|south africa|cape town|johannesburg|egypt|cairo|ghana|rwanda|emea)\b/i.test(hay)) {
      score += 8;
    } else if (/\b(worldwide|anywhere|global)\b/i.test(hay)) {
      score += 3;
    }
  } else if (regionFocus === 'africa_friendly_remote') {
    if (/\b(worldwide|anywhere|global|emea|africa|remote - global)\b/i.test(hay)) {
      score += 4;
    }
  }

  return score;
}

export interface FetchAllParams {
  greenhouseSlugs?: string;
  leverSlugs?: string;
  ashbySlugs?: string;
  query?: string;
  category?: JobCategory;
  regionFocus?: RegionFocus;
  forceRefresh?: boolean;
}

export interface FetchAllResult {
  jobs: RawJob[];
  sources: HuntSourceStatus[];
  totalFetched: number;
  fromCache?: boolean;
}

const DEFAULT_FETCH_CACHE_TTL_MS = 10 * 60 * 1000;
const fetchCache = new Map<string, { value: FetchAllResult; expiresAt: number }>();
const inFlightFetches = new Map<string, Promise<FetchAllResult>>();

function getFetchCacheTtlMs(): number {
  const raw = Number(process.env.JOB_FETCH_CACHE_TTL_MS);
  if (Number.isFinite(raw) && raw >= 0) return raw;
  return DEFAULT_FETCH_CACHE_TTL_MS;
}

function buildFetchCacheKey(
  ghSlugs: string[],
  lvSlugs: string[],
  abSlugs: string[],
  query?: string,
  category?: JobCategory,
  regionFocus?: RegionFocus
): string {
  return JSON.stringify({
    gh: [...ghSlugs].sort(),
    lv: [...lvSlugs].sort(),
    ab: [...abSlugs].sort(),
    q: (query || '').trim().toLowerCase(),
    cat: category || 'all',
    reg: regionFocus || 'worldwide',
  });
}

export function clearFetchCache(): void {
  fetchCache.clear();
  inFlightFetches.clear();
}

export async function fetchAllSources(params: FetchAllParams): Promise<FetchAllResult> {
  const ghSlugs = parseSlugs(params.greenhouseSlugs, ['monzo']);
  const lvSlugs = parseSlugs(params.leverSlugs, ['unlimit']);
  const abSlugs = parseSlugs(params.ashbySlugs, ['linear']);
  const query = params.query?.trim() || '';
  const category = params.category || 'all';
  const regionFocus = params.regionFocus || 'africa_friendly_remote';

  const cacheKey = buildFetchCacheKey(ghSlugs, lvSlugs, abSlugs, query, category, regionFocus);
  const ttlMs = getFetchCacheTtlMs();

  if (!params.forceRefresh && ttlMs > 0) {
    const cached = fetchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.value, fromCache: true };
    }
    const existingFlight = inFlightFetches.get(cacheKey);
    if (existingFlight) {
      const result = await existingFlight;
      return { ...result, fromCache: true };
    }
  }

  const fetchPromise = (async (): Promise<FetchAllResult> => {
    const [gh, lv, ab, rm, wwr, jc, rok, an] = await Promise.all([
      fetchGreenhouse(ghSlugs),
      fetchLever(lvSlugs),
      fetchAshby(abSlugs),
      fetchRemotive(query, category),
      fetchWeWorkRemotely(category),
      fetchJobicy(query, regionFocus),
      fetchRemoteOk(query),
      fetchArbeitnow(),
    ]);

    const buckets: RawJob[][] = [
      gh.jobs,
      lv.jobs,
      ab.jobs,
      rm.jobs,
      wwr.jobs,
      jc.jobs,
      rok.jobs,
      an.jobs,
    ];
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

    // Prioritize matching keywords and region focus while preserving source interleaving on ties
    const sorted =
      query || regionFocus !== 'worldwide'
        ? interleaved
            .map((job, idx) => ({
              job,
              idx,
              relevance: scoreJobRelevance(job, query, regionFocus),
            }))
            .sort((a, b) => b.relevance - a.relevance || a.idx - b.idx)
            .map((entry) => entry.job)
        : interleaved;

    const result: FetchAllResult = {
      jobs: sorted,
      sources: [
        gh.status,
        lv.status,
        ab.status,
        rm.status,
        wwr.status,
        jc.status,
        rok.status,
        an.status,
      ],
      totalFetched,
      fromCache: false,
    };

    if (ttlMs > 0 && totalFetched > 0) {
      fetchCache.set(cacheKey, {
        value: result,
        expiresAt: Date.now() + ttlMs,
      });
    }
    return result;
  })();

  inFlightFetches.set(cacheKey, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    if (inFlightFetches.get(cacheKey) === fetchPromise) {
      inFlightFetches.delete(cacheKey);
    }
  }
}
