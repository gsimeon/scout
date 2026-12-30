import crypto from 'node:crypto';
import type {
  ApplyPackResponse,
  EligibilityScope,
  HuntResponse,
  InterviewFeedback,
  InterviewMode,
  InterviewStartResponse,
  JobCategory,
  JobRecord,
  JobScreening,
  ManualJobResponse,
  MatchItem,
  MatchResponse,
  RawJob,
  RegionFocus,
  VoiceTranslationResponse,
  WebSearchResponse,
  WorkMode,
  WorkModePreference,
} from '../../shared/types.ts';
import {
  extractTextWithGeminiDocument,
  generateStructuredJson,
  searchWebWithGemini,
} from '../gemini.ts';
import {
  computePoolStats,
  getAllJobs,
  getCachedScreening,
  getLastHuntSummary,
  hasDedupeKey,
  setCachedScreenings,
  setLastHuntSummary,
  upsertJobs,
} from '../store.ts';
import {
  buildDedupeKey,
  buildJobId,
  fetchAllSources,
  fetchManualJobPage,
  safeHttpUrl,
  stripHtml,
} from './fetcher.ts';

export function buildScreeningFingerprint(job: Pick<RawJob, 'company' | 'title' | 'location' | 'description'>): string {
  const normalized = [
    job.company.toLowerCase().trim(),
    job.title.toLowerCase().trim(),
    job.location.toLowerCase().trim(),
    job.description.slice(0, 1400).toLowerCase().replace(/\s+/g, ' ').trim(),
  ].join('|');
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

const MAX_NEW_JOBS_PER_HUNT = 15;

const SCREENING_SCHEMA = {
  type: 'object',
  properties: {
    screenings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Exact job id from the input list.' },
          is_safe: {
            type: 'boolean',
            description:
              'False if the posting shows scam indicators (upfront fees, WhatsApp-only corporate hiring, personal gmail/yahoo impersonation, MLM/pyramid language, suspicious guaranteed income, crypto payment asks). True otherwise.',
          },
          scam_reason: {
            type: 'string',
            description: 'Short plain-English reason if is_safe is false, otherwise empty string.',
          },
          work_mode: {
            type: 'string',
            enum: ['remote', 'hybrid', 'onsite'],
          },
          eligibility_scope: {
            type: 'string',
            enum: ['global_remote', 'africa_friendly', 'restricted_remote', 'local'],
            description:
              'global_remote if open worldwide; africa_friendly if explicitly welcomes Africa/EMEA/Lagos/Nigeria/Kenya/South Africa or global remote with no US-only lock; restricted_remote if remote only in specific countries/regions like US-only, UK-only, Canada-only, EU-only; local if hybrid/onsite tied to a city.',
          },
          location_zone: {
            type: 'string',
            description: 'Specific city, country, or district (e.g. Lagos, London, EMEA, Worldwide), or empty string if unspecified.',
          },
          clean_summary: {
            type: 'string',
            description: 'Exactly 2 concise plain-English sentences summarizing the core role and key requirements.',
          },
        },
        required: [
          'id',
          'is_safe',
          'scam_reason',
          'work_mode',
          'eligibility_scope',
          'location_zone',
          'clean_summary',
        ],
      },
    },
  },
  required: ['screenings'],
};

function normalizeWorkMode(raw: string): WorkMode {
  if (raw === 'remote' || raw === 'hybrid' || raw === 'onsite') return raw;
  return 'remote';
}

function normalizeEligibility(raw: string): EligibilityScope {
  if (
    raw === 'global_remote' ||
    raw === 'africa_friendly' ||
    raw === 'restricted_remote' ||
    raw === 'local'
  ) {
    return raw;
  }
  return 'global_remote';
}

async function screenJobsWithGemini(jobs: RawJob[]): Promise<Map<string, JobScreening>> {
  const payload = jobs.map((job) => ({
    id: job.id,
    source: job.source,
    company: job.company,
    title: job.title,
    location: job.location,
    compensation: job.compensation,
    description_excerpt: job.description.slice(0, 1400),
  }));

  const result = await generateStructuredJson<{
    screenings: Array<{
      id: string;
      is_safe: boolean;
      scam_reason: string;
      work_mode: string;
      eligibility_scope: string;
      location_zone: string;
      clean_summary: string;
    }>;
  }>({
    systemInstruction:
      'You are Scout Scam Shield & Eligibility Parser, an ethical job screening analyst. ' +
      'Inspect each job listing rigorously. Flag any upfront fee requests, WhatsApp/Telegram-only corporate recruiting traps, personal gmail/yahoo/hotmail impersonator emails, MLM/commission-only pyramid phrasing, or unrealistic guaranteed earnings with is_safe: false and a clear scam_reason. ' +
      'Classify work_mode accurately (remote, hybrid, or onsite). ' +
      'Classify eligibility_scope carefully: use restricted_remote when a remote role is restricted strictly to US/UK/EU/Canada/Australia/etc.; use africa_friendly when it explicitly includes Nigeria, Kenya, South Africa, Ghana, Africa, or EMEA without blocking Africa; use global_remote when genuinely worldwide/anywhere; use local for hybrid/onsite roles tied to a physical office. ' +
      'Write clean_summary as exactly 2 crisp, jargon-free sentences explaining what the person will actually do and the primary qualification. Return one entry per input job id. Use empty string "" for scam_reason when safe and for location_zone when unspecified.',
    input: `Screen the following ${payload.length} job postings and return structured JSON:\n\n${JSON.stringify(payload)}`,
    schema: SCREENING_SCHEMA,
    thinkingLevel: 'minimal',
  });

  const map = new Map<string, JobScreening>();
  for (const s of result.screenings ?? []) {
    if (!s?.id) continue;
    const scamReasonTrimmed = (s.scam_reason ?? '').trim();
    const locZoneTrimmed = (s.location_zone ?? '').trim();
    map.set(s.id, {
      is_safe: Boolean(s.is_safe),
      scam_reason: s.is_safe ? null : (scamReasonTrimmed || 'Flagged during safety review.'),
      work_mode: normalizeWorkMode(s.work_mode),
      eligibility_scope: normalizeEligibility(s.eligibility_scope),
      location_zone: locZoneTrimmed || null,
      clean_summary:
        s.clean_summary?.trim() ||
        'Role details extracted from the original listing. Review the posting link for full requirements.',
      verification_status: s.is_safe ? 'ai_screened' : 'unverified_flagged',
    });
  }
  return map;
}

export async function runHunt(params: {
  ownerId: string;
  greenhouseSlugs?: string;
  leverSlugs?: string;
  ashbySlugs?: string;
  query?: string;
  category?: JobCategory;
  regionFocus?: RegionFocus;
  forceRefresh?: boolean;
}): Promise<HuntResponse> {
  const { ownerId } = params;
  const { jobs: fetchedJobs, sources, totalFetched } = await fetchAllSources(params);
  const unscreened = fetchedJobs.filter((job) => !hasDedupeKey(job.dedupeKey, ownerId));
  const batch = unscreened.slice(0, MAX_NEW_JOBS_PER_HUNT);

  let newlySaved: JobRecord[] = [];

  if (batch.length > 0) {
    const screeningMap = new Map<string, JobScreening>();
    const uncachedJobs: RawJob[] = [];
    const fingerprintsById = new Map<string, string>();

    for (const raw of batch) {
      const fp = buildScreeningFingerprint(raw);
      fingerprintsById.set(raw.id, fp);
      const cached = getCachedScreening(fp);
      if (cached) {
        screeningMap.set(raw.id, cached);
      } else {
        uncachedJobs.push(raw);
      }
    }

    if (uncachedJobs.length > 0) {
      const freshScreenings = await screenJobsWithGemini(uncachedJobs);
      const cacheEntries: Array<{ fingerprint: string; screening: JobScreening }> = [];
      for (const [id, screening] of freshScreenings) {
        screeningMap.set(id, screening);
        const fp = fingerprintsById.get(id);
        if (fp) {
          cacheEntries.push({ fingerprint: fp, screening });
        }
      }
      setCachedScreenings(cacheEntries);
    }

    const now = new Date().toISOString();

    newlySaved = batch.map((raw) => {
      const screening = screeningMap.get(raw.id);
      if (!screening) {
        return {
          ...raw,
          is_safe: false,
          scam_reason:
            'Automated screening incomplete — manual verification required before applying.',
          work_mode: raw.location.toLowerCase().includes('remote') ? 'remote' : 'onsite',
          eligibility_scope: raw.location.toLowerCase().includes('remote')
            ? 'global_remote'
            : 'local',
          location_zone: raw.location !== 'Not specified' ? raw.location : null,
          clean_summary: raw.description.slice(0, 220) || `${raw.title} at ${raw.company}.`,
          verification_status: 'unverified_flagged',
          screenedAt: now,
          active: true,
        };
      }
      return {
        ...raw,
        ...screening,
        screenedAt: now,
        active: true,
      };
    });

    upsertJobs(newlySaved, ownerId);
  }

  const allJobs = getAllJobs(ownerId);
  const poolStats = computePoolStats(allJobs);

  const summary = {
    totalFetched: totalFetched || (getLastHuntSummary(ownerId)?.totalFetched ?? allJobs.length),
    newScreened: newlySaved.length,
    safeVerified: poolStats.safeVerified,
    flaggedOrRestricted: poolStats.flaggedOrRestricted,
    scamCount: poolStats.scamCount,
    restrictedRemoteCount: poolStats.restrictedRemoteCount,
    totalInPool: allJobs.length,
    sources,
    lastHuntAt: new Date().toISOString(),
  };

  setLastHuntSummary(summary, ownerId);
  return { summary, jobs: allJobs };
}

const MATCH_SCHEMA = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          job_id: { type: 'string', description: 'Exact id of the job from the candidates list.' },
          match_score: {
            type: 'integer',
            description: 'Realistic executive recruiter score from 0 to 100.',
          },
          why_it_fits: {
            type: 'string',
            description: 'Exactly 1 crisp sentence referencing specific experience, tools, or impact from the candidate CV.',
          },
          watch_out: {
            type: 'string',
            description: 'Exactly 1 honest sentence naming a genuine skill, domain, or scope gap to prepare for.',
          },
          gap_questions: {
            type: 'array',
            items: { type: 'string' },
            description: '1 to 2 short 30-second questions the candidate can answer to bridge the gap.',
          },
        },
        required: ['job_id', 'match_score', 'why_it_fits', 'watch_out', 'gap_questions'],
      },
    },
  },
  required: ['matches'],
};

export async function runMatch(params: {
  ownerId: string;
  cvText: string;
  workModePreference: WorkModePreference;
  rejectionReasons: string[];
  includeRestricted?: boolean;
}): Promise<MatchResponse> {
  const allJobs = getAllJobs(params.ownerId);
  const safeActive = allJobs.filter(
    (job) => job.active && job.is_safe && job.verification_status !== 'unverified_flagged'
  );

  let filteredOutRestricted = false;
  let eligible = safeActive.filter((job) => {
    if (params.workModePreference === 'remote') {
      if (job.work_mode !== 'remote') return false;
      if (job.eligibility_scope === 'restricted_remote' && !params.includeRestricted) {
        filteredOutRestricted = true;
        return false;
      }
      return true;
    }
    if (params.workModePreference === 'hybrid') {
      return job.work_mode === 'hybrid' || job.work_mode === 'onsite';
    }
    return true;
  });

  // Fallback gracefully if strict filter yields zero jobs, informing caller
  if (eligible.length === 0 && params.workModePreference === 'remote' && !params.includeRestricted) {
    eligible = safeActive.filter((job) => job.work_mode === 'remote');
  }
  if (eligible.length === 0) {
    return { matches: [], evaluatedCount: 0, filteredOutRestricted };
  }

  const candidates = eligible.slice(0, 20).map((job) => ({
    id: job.id,
    company: job.company,
    title: job.title,
    location: job.location,
    work_mode: job.work_mode,
    eligibility_scope: job.eligibility_scope,
    summary: job.clean_summary,
    description_excerpt: job.description.slice(0, 900),
  }));

  const feedbackText =
    params.rejectionReasons.length > 0
      ? params.rejectionReasons.map((r, i) => `${i + 1}. ${r}`).join('\n')
      : 'None recorded yet.';

  const result = await generateStructuredJson<{
    matches: Array<{
      job_id: string;
      match_score: number;
      why_it_fits: string;
      watch_out: string;
      gap_questions: string[];
    }>;
  }>({
    systemInstruction:
      'You are Scout Executive Recruiter Scorer. Evaluate the candidate CV honestly against the verified job list. ' +
      'Strictly respect the candidate rejection feedback history and penalize similar mismatches (wrong industry, level, pay/location). ' +
      'Return the top 5 strongest fits (or fewer if fewer than 5 jobs are provided), ordered from highest to lowest match_score (0-100). ' +
      'Ground every why_it_fits sentence in actual details from the CV — never fabricate experience. ' +
      'Provide 1 honest watch_out and 1-2 short, practical 30-second gap_questions that help the candidate address that watch_out in their application.',
    input:
      `Candidate work mode preference: ${params.workModePreference}\n\n` +
      `Past rejection feedback to avoid:\n${feedbackText}\n\n` +
      `Candidate CV:\n${params.cvText.slice(0, 14000)}\n\n` +
      `Candidate Verified Jobs (${candidates.length}):\n${JSON.stringify(candidates)}`,
    schema: MATCH_SCHEMA,
    thinkingLevel: 'minimal',
  });

  const jobMap = new Map(eligible.map((j) => [j.id, j]));
  const matches: MatchItem[] = [];
  const seenIds = new Set<string>();

  for (const m of result.matches ?? []) {
    const cleanId = typeof m.job_id === 'string' ? m.job_id.trim() : '';
    const job = jobMap.get(cleanId);
    if (!job || seenIds.has(job.id)) continue;
    seenIds.add(job.id);
    const clampedScore = Math.max(0, Math.min(100, Math.round(Number(m.match_score) || 0)));
    matches.push({
      job_id: job.id,
      match_score: clampedScore,
      why_it_fits: m.why_it_fits?.trim() || `Aligns well with ${job.title} responsibilities.`,
      watch_out: m.watch_out?.trim() || 'Review the full job description for domain-specific requirements.',
      gap_questions:
        Array.isArray(m.gap_questions) && m.gap_questions.length > 0
          ? m.gap_questions.slice(0, 2).map((q) => String(q).trim()).filter(Boolean)
          : [`Which past project best demonstrates your readiness for ${job.title} at ${job.company}?`],
      job,
    });
  }

  matches.sort((a, b) => b.match_score - a.match_score);

  return {
    matches: matches.slice(0, 5),
    evaluatedCount: candidates.length,
    filteredOutRestricted,
  };
}

const APPLY_PACK_SCHEMA = {
  type: 'object',
  properties: {
    tailored_cv: {
      type: 'object',
      properties: {
        fullName: { type: 'string' },
        contactLine: { type: 'string' },
        headline: { type: 'string' },
        summary: { type: 'string' },
        skills: {
          type: 'array',
          items: { type: 'string' },
        },
        experience: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string' },
              company: { type: 'string' },
              dates: { type: 'string' },
              location: { type: 'string' },
              bullets: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['role', 'company', 'dates', 'bullets'],
          },
        },
        education: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              degree: { type: 'string' },
              institution: { type: 'string' },
              dates: { type: 'string' },
              details: { type: 'string' },
            },
            required: ['degree', 'institution', 'dates'],
          },
        },
      },
      required: ['fullName', 'contactLine', 'headline', 'summary', 'skills', 'experience', 'education'],
    },
    cover_note: {
      type: 'string',
      description: 'Exactly 4 confident, human, natural sentences ready to send as an application email or note.',
    },
    form_fields: {
      type: 'object',
      properties: {
        firstName: { type: 'string' },
        lastName: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
        location: { type: 'string' },
        linkedinUrl: { type: 'string' },
        githubUrl: { type: 'string' },
        portfolioUrl: { type: 'string' },
        whyThisRole: {
          type: 'string',
          description: '2-3 crisp sentences ready to paste into "Why do you want to work here?" or "Additional information" fields.',
        },
        smartAnswers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string' },
              answer: { type: 'string' },
            },
            required: ['question', 'answer'],
          },
        },
      },
      required: [
        'firstName',
        'lastName',
        'email',
        'phone',
        'location',
        'linkedinUrl',
        'githubUrl',
        'portfolioUrl',
        'whyThisRole',
        'smartAnswers',
      ],
    },
  },
  required: ['tailored_cv', 'cover_note', 'form_fields'],
};

export async function runApplyPack(params: {
  cvText: string;
  job: Pick<JobRecord, 'title' | 'company' | 'location' | 'clean_summary' | 'description' | 'url'>;
  gapQuestion?: string;
  gapAnswer?: string;
}): Promise<ApplyPackResponse> {
  const result = await generateStructuredJson<ApplyPackResponse>({
    systemInstruction:
      'You are Scout Guided Apply Co-Pilot, an ethical executive resume editor. ' +
      'ABSOLUTE INTEGRITY RULE: Never fabricate, invent, or alter employers, job titles, dates, degrees, institutions, emails, phone numbers, URLs, or metrics that are not present in the candidate CV or explicitly stated in the candidate gap answer. ' +
      'For any missing contact field (email, phone, linkedinUrl, githubUrl, portfolioUrl), return an empty string "". ' +
      'Reorder, sharpen, and tailor existing experience bullets, summary, headline, and skills so the ATS-friendly CV speaks directly to the target role. ' +
      'Incorporate relevant facts from the candidate gap answer naturally into the summary, matching role bullets, cover_note, and form_fields without exaggeration. ' +
      'Write cover_note as exactly 4 warm, direct, human, confident sentences — no corporate clichés ("I am thrilled to apply", "esteemed organization"), no placeholders like [Hiring Manager]. ' +
      'In form_fields.smartAnswers, provide 2 short, ready-to-paste answers for common ATS questions tailored to this specific role.',
    input:
      `Target Role: ${params.job.title}\n` +
      `Company: ${params.job.company}\n` +
      `Location: ${params.job.location}\n` +
      `Role Summary: ${params.job.clean_summary}\n` +
      `Role Description:\n${params.job.description.slice(0, 1800)}\n\n` +
      `Gap Question Asked: ${params.gapQuestion || 'How does your background align with this role?'}\n` +
      `Candidate Gap Answer: ${params.gapAnswer || 'No extra note provided — rely strictly on the CV.'}\n\n` +
      `Candidate Source CV (truth source — do not invent employers or degrees):\n${params.cvText.slice(0, 15000)}`,
    schema: APPLY_PACK_SCHEMA,
    thinkingLevel: 'minimal',
  });

  return result;
}

export async function extractCvFromPdf(base64Data: string): Promise<string> {
  return extractTextWithGeminiDocument(base64Data, 'application/pdf');
}

const REGION_SEARCH_HINT: Record<RegionFocus, string> = {
  nigeria_west_africa:
    'Nigeria (Lagos, Abuja, remote in Nigeria) and West Africa, including Nigerian job boards (Jobberman, MyJobMag, HotNigerianJobs) and remote-friendly company career pages',
  all_africa:
    'Africa (Nigeria, Kenya, South Africa, Ghana, Egypt, Rwanda) and EMEA/Africa-friendly remote career pages',
  africa_friendly_remote:
    'Worldwide / Global Remote roles explicitly open to applicants from Africa / EMEA (no US-only or UK-only locks)',
  worldwide: 'Worldwide remote and international open roles',
};

async function screenAndBuildRecords(rawJobs: RawJob[]): Promise<JobRecord[]> {
  if (rawJobs.length === 0) return [];
  const screeningMap = new Map<string, JobScreening>();
  const uncached: RawJob[] = [];
  const fpById = new Map<string, string>();

  for (const raw of rawJobs) {
    const fp = buildScreeningFingerprint(raw);
    fpById.set(raw.id, fp);
    const cached = getCachedScreening(fp);
    if (cached) {
      screeningMap.set(raw.id, cached);
    } else {
      uncached.push(raw);
    }
  }

  if (uncached.length > 0) {
    const fresh = await screenJobsWithGemini(uncached);
    const cacheEntries: Array<{ fingerprint: string; screening: JobScreening }> = [];
    for (const [id, screening] of fresh) {
      screeningMap.set(id, screening);
      const fp = fpById.get(id);
      if (fp) cacheEntries.push({ fingerprint: fp, screening });
    }
    setCachedScreenings(cacheEntries);
  }

  const now = new Date().toISOString();
  return rawJobs.map((raw) => {
    const screening = screeningMap.get(raw.id);
    if (!screening) {
      return {
        ...raw,
        is_safe: false,
        scam_reason:
          'Automated screening incomplete — manual verification required before applying.',
        work_mode: raw.location.toLowerCase().includes('remote') ? 'remote' : 'onsite',
        eligibility_scope: raw.location.toLowerCase().includes('remote')
          ? 'global_remote'
          : 'local',
        location_zone: raw.location !== 'Not specified' ? raw.location : null,
        clean_summary: raw.description.slice(0, 220) || `${raw.title} at ${raw.company}.`,
        verification_status: 'unverified_flagged',
        screenedAt: now,
        active: true,
      };
    }
    return {
      ...raw,
      ...screening,
      screenedAt: now,
      active: true,
    };
  });
}

export async function runManualJob(params: {
  ownerId: string;
  url?: string;
  title?: string;
  company?: string;
  location?: string;
  description?: string;
}): Promise<ManualJobResponse> {
  const providedUrl = params.url?.trim() || '';
  const providedDesc = params.description?.trim() || '';
  let fetchedFromUrl = false;
  let warning: string | undefined;

  let resolvedUrl = safeHttpUrl(providedUrl) || '';
  let resolvedTitle = params.title?.trim() || '';
  let resolvedCompany = params.company?.trim() || '';
  let resolvedDescription = providedDesc;
  const resolvedLocation = params.location?.trim() || 'Not specified';

  if (providedUrl && providedDesc.length < 40) {
    try {
      const page = await fetchManualJobPage(providedUrl);
      resolvedUrl = page.url;
      resolvedTitle = resolvedTitle || page.title;
      resolvedCompany = resolvedCompany || page.company;
      resolvedDescription = providedDesc
        ? `${providedDesc}\n\n${page.description}`
        : page.description;
      fetchedFromUrl = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch that URL.';
      if (providedDesc.length < 40) {
        throw new Error(msg);
      }
      warning = msg;
    }
  }

  if (!resolvedUrl && providedUrl) {
    throw new Error('Please enter a valid http:// or https:// URL.');
  }
  if (resolvedDescription.length < 40) {
    throw new Error('Please paste at least 40 characters of the job description text.');
  }

  const finalTitle = stripHtml(resolvedTitle || 'Manual Job Listing', 180);
  const finalCompany = stripHtml(resolvedCompany || 'Employer', 120);
  const finalLocation = stripHtml(resolvedLocation, 140);
  const dedupeKey = buildDedupeKey(finalCompany, finalTitle, finalLocation);

  const raw: RawJob = {
    id: buildJobId(dedupeKey),
    dedupeKey,
    source: 'manual',
    company: finalCompany,
    title: finalTitle,
    location: finalLocation,
    url: resolvedUrl || '',
    description: stripHtml(resolvedDescription, 4000),
    publishedAt: new Date().toISOString(),
    compensation: null,
  };

  if (!raw.url) {
    // Keep empty string when user pasted text with no URL (never store bogus example.com)
    raw.url = '';
  }

  const [record] = await screenAndBuildRecords([raw]);
  if (!record) {
    throw new Error('Unable to screen manual job listing.');
  }
  upsertJobs([record], params.ownerId);
  return { job: record, fetchedFromUrl, warning };
}

export async function runWebSearch(params: {
  ownerId: string;
  query: string;
  regionFocus: RegionFocus;
  category?: JobCategory;
}): Promise<WebSearchResponse> {
  const regionHint = REGION_SEARCH_HINT[params.regionFocus];
  const categoryLine =
    params.category && params.category !== 'all' ? `Category focus: ${params.category}\n` : '';

  const grounded = await searchWebWithGemini({
    systemInstruction:
      'You are Scout Job Discovery Researcher. Use Google Search to find up to 8 REAL, CURRENTLY OPEN job postings matching the query and region. ' +
      'Prefer direct employer application links and reputable job boards (Jobberman, MyJobMag, HotNigerianJobs, Greenhouse, Lever, Ashby, Workable, Remotive, LinkedIn public jobs). ' +
      'Never invent URLs. Return a plain concise list in this exact pipe format per line:\n' +
      'TITLE | COMPANY | LOCATION | URL | ONE_SENTENCE_SUMMARY\n' +
      'Only include lines with verified real links from your search results.',
    input:
      `Search Query: ${params.query}\n` +
      categoryLine +
      `Region Focus: ${regionHint}\n\n` +
      'Find current open roles and output them one per line in the format TITLE | COMPANY | LOCATION | URL | ONE_SENTENCE_SUMMARY.',
  });

  const citationUrls = new Set(
    grounded.citations.map((c) => safeHttpUrl(c.url)).filter((u): u is string => Boolean(u))
  );

  const candidates: RawJob[] = [];
  const seenKeys = new Set<string>();

  for (const rawLine of grounded.text.split('\n')) {
    const line = rawLine.replace(/^[-*\d.)\s]+/, '').trim();
    const parts = line.split('|').map((p) => p.trim());
    if (parts.length < 4) continue;
    const [titleRaw, companyRaw, locationRaw, urlRaw, summaryRaw = ''] = parts;
    const safeUrl = safeHttpUrl(urlRaw);
    if (!safeUrl) continue;
    // Prefer URLs directly returned by grounding annotations if any citations exist
    if (citationUrls.size > 0 && !citationUrls.has(safeUrl)) {
      const hostMatch = Array.from(citationUrls).find((cu) => {
        try {
          return new URL(cu).hostname === new URL(safeUrl).hostname;
        } catch {
          return false;
        }
      });
      if (!hostMatch) continue;
    }
    const title = stripHtml(titleRaw, 180);
    const company = stripHtml(companyRaw, 120) || 'Employer';
    const location = stripHtml(locationRaw, 140) || 'Check listing';
    if (!title) continue;
    const dedupeKey = buildDedupeKey(company, title, location);
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    candidates.push({
      id: buildJobId(dedupeKey),
      dedupeKey,
      source: 'web_search',
      company,
      title,
      location,
      url: safeUrl,
      description: stripHtml(
        summaryRaw || `${title} at ${company} (${location}). Open listing link for full details.`,
        2400
      ),
      publishedAt: new Date().toISOString(),
      compensation: null,
    });
    if (candidates.length >= 8) break;
  }

  // Fallback directly to grounded url_citation links if Gemini formatted them in prose instead of pipes
  if (candidates.length === 0 && grounded.citations.length > 0) {
    for (const cit of grounded.citations.slice(0, 6)) {
      const safeUrl = safeHttpUrl(cit.url);
      if (!safeUrl) continue;
      let host = 'Web Source';
      try {
        host = new URL(safeUrl).hostname.replace(/^www\./, '');
      } catch {
        // Keep fallback
      }
      const title = stripHtml(cit.title || `${params.query} Role`, 180);
      const dedupeKey = buildDedupeKey(host, title, params.regionFocus);
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      candidates.push({
        id: buildJobId(dedupeKey),
        dedupeKey,
        source: 'web_search',
        company: host,
        title,
        location: params.regionFocus === 'nigeria_west_africa' ? 'Nigeria / West Africa' : 'Africa / Remote',
        url: safeUrl,
        description: `Discovered via web search for "${params.query}". Open the original posting link to verify full requirements and deadline.`,
        publishedAt: new Date().toISOString(),
        compensation: null,
      });
    }
  }

  const unscreened = candidates.filter((c) => !hasDedupeKey(c.dedupeKey, params.ownerId));
  const savedRecords = await screenAndBuildRecords(unscreened);
  if (savedRecords.length > 0) {
    upsertJobs(savedRecords, params.ownerId);
  }

  return {
    jobs: savedRecords,
    sources: grounded.citations.filter((c) => Boolean(safeHttpUrl(c.url))).slice(0, 10),
    addedCount: savedRecords.length,
    query: params.query,
    note:
      savedRecords.length === 0 && candidates.length > 0
        ? 'All discovered roles were already in your job pool.'
        : savedRecords.length === 0
          ? 'No fresh verified job links found for that search. Try broadening your keyword or pasting a job URL manually.'
          : undefined,
  };
}

const INTERVIEW_QUESTION_SCHEMA = {
  type: 'object',
  properties: {
    question: {
      type: 'string',
      description: 'One realistic, concise interview question tailored to the job description and candidate CV.',
    },
  },
  required: ['question'],
};

const INTERVIEW_FEEDBACK_SCHEMA = {
  type: 'object',
  properties: {
    transcript: {
      type: 'string',
      description: 'Plain-text transcript of the candidate audio answer (empty string if answer was text).',
    },
    score: {
      type: 'integer',
      description: 'Honest coaching score from 1 to 10.',
    },
    strengths: {
      type: 'array',
      items: { type: 'string' },
      description: '1 to 2 crisp bullet points highlighting what worked well.',
    },
    improvements: {
      type: 'array',
      items: { type: 'string' },
      description: '1 to 2 specific, actionable things to sharpen next time.',
    },
    sample_answer: {
      type: 'string',
      description: 'A tighter 3-4 sentence sample answer grounded strictly in facts from the candidate CV.',
    },
    next_question: {
      type: 'string',
      description: 'One realistic follow-up or next question (empty string if final question completed).',
    },
  },
  required: ['transcript', 'score', 'strengths', 'improvements', 'sample_answer', 'next_question'],
};

export async function startInterviewSession(params: {
  cvText: string;
  job: Pick<JobRecord, 'title' | 'company' | 'location' | 'clean_summary' | 'description'>;
  mode: InterviewMode;
  totalQuestions?: number;
}): Promise<InterviewStartResponse> {
  const totalQuestions = params.totalQuestions ?? 4;
  const modeDesc =
    params.mode === 'technical'
      ? 'practical technical, architecture, debugging, or role-specific craft depth'
      : 'behavioral, STAR-method ownership, collaboration, conflict, and measurable impact';

  const result = await generateStructuredJson<{ question: string }>({
    systemInstruction:
      `You are Scout Interview Prep Coach conducting a realistic ${params.mode} mock interview. ` +
      `Ask exactly ONE crisp, conversational opening question focused on ${modeDesc}. ` +
      'Tailor it directly to the target job description and candidate CV without jargon dumps or multi-part walls of text.',
    input:
      `Target Role: ${params.job.title} at ${params.job.company}\n` +
      `Summary: ${params.job.clean_summary}\n` +
      `Description:\n${params.job.description.slice(0, 1800)}\n\n` +
      `Candidate CV:\n${params.cvText.slice(0, 6000)}`,
    schema: INTERVIEW_QUESTION_SCHEMA,
    thinkingLevel: 'minimal',
  });

  return {
    jobTitle: params.job.title,
    company: params.job.company,
    mode: params.mode,
    question:
      result.question?.trim() ||
      (params.mode === 'technical'
        ? `Walk me through a challenging system or technical problem you solved recently that relates to ${params.job.title}.`
        : `Tell me about a time you owned a high-stakes outcome end-to-end that prepares you for ${params.job.title} at ${params.job.company}.`),
    questionNumber: 1,
    totalQuestions,
  };
}

export async function evaluateInterviewAnswer(params: {
  cvText: string;
  job: Pick<JobRecord, 'title' | 'company' | 'location' | 'clean_summary' | 'description'>;
  mode: InterviewMode;
  question: string;
  answerText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  questionNumber: number;
  totalQuestions: number;
  previousQuestions: string[];
}): Promise<InterviewFeedback> {
  const isFinal = params.questionNumber >= params.totalQuestions;
  const hasAudio = Boolean(params.audioBase64 && params.audioBase64.length > 100);
  const safeMime = (params.audioMimeType || 'audio/ogg').split(';')[0].trim() || 'audio/ogg';

  const contextText =
    `Interview Mode: ${params.mode}\n` +
    `Question ${params.questionNumber} of ${params.totalQuestions}: ${params.question}\n` +
    `Already Asked (do not repeat): ${params.previousQuestions.join(' | ') || 'None'}\n\n` +
    `Target Role: ${params.job.title} at ${params.job.company}\n` +
    `Description:\n${params.job.description.slice(0, 1400)}\n\n` +
    `Candidate CV (ground sample_answer strictly in facts here):\n${params.cvText.slice(0, 5000)}\n\n` +
    (hasAudio
      ? 'The candidate replied via the attached voice note audio. First transcribe accurately into transcript, then coach the spoken answer.'
      : `Candidate Answer:\n${(params.answerText ?? '').slice(0, 4000)}`);

  const input = hasAudio
    ? [
        { type: 'audio' as const, mime_type: safeMime, data: params.audioBase64! },
        { type: 'text' as const, text: contextText },
      ]
    : contextText;

  const result = await generateStructuredJson<{
    transcript: string;
    score: number;
    strengths: string[];
    improvements: string[];
    sample_answer: string;
    next_question: string;
  }>({
    model: hasAudio ? 'gemini-helium' : undefined,
    systemInstruction:
      'You are Scout Interview Prep Coach — warm, direct, and honest like a senior hiring manager. ' +
      'Evaluate the candidate answer against the exact role and question. Score realistically from 1 to 10. ' +
      'Give 1-2 crisp strengths and 1-2 concrete improvements (e.g., missing metric, unclear ownership, shallow trade-off). ' +
      'Write sample_answer as a tighter 3-4 sentence response grounded strictly in real facts from the candidate CV — never invent employers, metrics, or skills. ' +
      (isFinal
        ? 'This is the FINAL question: return empty string "" for next_question.'
        : 'Also return one fresh, non-repeating next_question tailored to the role and mode.'),
    input,
    schema: INTERVIEW_FEEDBACK_SCHEMA,
    thinkingLevel: hasAudio ? 'low' : 'minimal',
  });

  const clampedScore = Math.max(1, Math.min(10, Math.round(Number(result.score) || 6)));
  return {
    transcript: hasAudio ? (result.transcript?.trim() || undefined) : undefined,
    score: clampedScore,
    strengths:
      Array.isArray(result.strengths) && result.strengths.length > 0
        ? result.strengths.slice(0, 3).map((s) => String(s).trim()).filter(Boolean)
        : ['Clear attempt aligned with the question prompt.'],
    improvements:
      Array.isArray(result.improvements) && result.improvements.length > 0
        ? result.improvements.slice(0, 3).map((s) => String(s).trim()).filter(Boolean)
        : ['Add one concrete metric or specific outcome to make the answer more memorable.'],
    sample_answer: result.sample_answer?.trim() || '',
    next_question: isFinal ? '' : (result.next_question?.trim() || ''),
    question_number: params.questionNumber,
    total_questions: params.totalQuestions,
    completed: isFinal,
  };
}

const VOICE_TRANSLATION_SCHEMA = {
  type: 'object',
  properties: {
    detected_language: {
      type: 'string',
      description: 'Primary spoken language or dialect detected (e.g., English, French, Spanish, German, Nigerian Pidgin, Yoruba, Igbo, Hausa, Mandarin, Arabic, or mixed code-switching).',
    },
    native_transcript: {
      type: 'string',
      description: 'Accurate word-for-word transcription in the original spoken language or dialect.',
    },
    translation: {
      type: 'string',
      description: 'Clear, natural translation into the requested target language.',
    },
  },
  required: ['detected_language', 'native_transcript', 'translation'],
};

export async function translateVoiceNote(params: {
  audioBase64: string;
  audioMimeType?: string;
  targetLanguage?: string;
}): Promise<VoiceTranslationResponse> {
  const safeMime = (params.audioMimeType || 'audio/ogg').split(';')[0].trim() || 'audio/ogg';
  const targetLanguage = params.targetLanguage?.trim() || 'English';

  const result = await generateStructuredJson<{
    detected_language: string;
    native_transcript: string;
    translation: string;
  }>({
    model: 'gemini-helium',
    systemInstruction:
      'You are an expert global multilingual audio transcription and translation assistant. ' +
      'You accurately understand world languages (English, French, Spanish, German, Portuguese, Mandarin, Arabic, Hindi, etc.) as well as African/Nigerian languages (Nigerian Pidgin, Yoruba, Igbo, Hausa), regional accents, and natural code-switching. ' +
      '1. Automatically detect the spoken language(s) accurately in detected_language. ' +
      '2. Transcribe the spoken audio word-for-word in its original native language/dialect in native_transcript (preserving natural spelling and diacritics/tone marks when helpful). ' +
      `3. Provide a clear, natural translation into ${targetLanguage} in translation. If the audio is already fully in ${targetLanguage}, polish the wording lightly for clarity.`,
    input: [
      { type: 'audio', mime_type: safeMime, data: params.audioBase64 },
      {
        type: 'text',
        text: `Transcribe this voice note in its original language/dialect and translate it into ${targetLanguage}.`,
      },
    ],
    schema: VOICE_TRANSLATION_SCHEMA,
    thinkingLevel: 'low',
  });

  return {
    detectedLanguage: result.detected_language?.trim() || 'Auto-detected',
    nativeTranscript: result.native_transcript?.trim() || '',
    translation: result.translation?.trim() || '',
    targetLanguage,
  };
}
