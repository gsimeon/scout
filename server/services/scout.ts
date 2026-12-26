import type {
  ApplyPackResponse,
  EligibilityScope,
  HuntResponse,
  JobRecord,
  JobScreening,
  MatchItem,
  MatchResponse,
  RawJob,
  WorkMode,
  WorkModePreference,
} from '../../shared/types.ts';
import { extractTextWithGeminiDocument, generateStructuredJson } from '../gemini.ts';
import {
  computePoolStats,
  getAllJobs,
  getLastHuntSummary,
  hasDedupeKey,
  setLastHuntSummary,
  upsertJobs,
} from '../store.ts';
import { fetchAllSources } from './fetcher.ts';

const MAX_NEW_JOBS_PER_HUNT = 12;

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
    });
  }
  return map;
}

export async function runHunt(params: {
  greenhouseSlugs?: string;
  leverSlugs?: string;
  ashbySlugs?: string;
}): Promise<HuntResponse> {
  const { jobs: fetchedJobs, sources, totalFetched } = await fetchAllSources(params);
  const unscreened = fetchedJobs.filter((job) => !hasDedupeKey(job.dedupeKey));
  const batch = unscreened.slice(0, MAX_NEW_JOBS_PER_HUNT);

  let newlySaved: JobRecord[] = [];

  if (batch.length > 0) {
    const screeningMap = await screenJobsWithGemini(batch);
    const now = new Date().toISOString();

    newlySaved = batch.map((raw) => {
      const screening = screeningMap.get(raw.id);
      if (!screening) {
        return {
          ...raw,
          is_safe: true,
          scam_reason: null,
          work_mode: raw.location.toLowerCase().includes('remote') ? 'remote' : 'onsite',
          eligibility_scope: raw.location.toLowerCase().includes('remote')
            ? 'global_remote'
            : 'local',
          location_zone: raw.location !== 'Not specified' ? raw.location : null,
          clean_summary: raw.description.slice(0, 220) || `${raw.title} at ${raw.company}.`,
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

    upsertJobs(newlySaved);
  }

  const allJobs = getAllJobs();
  const poolStats = computePoolStats(allJobs);

  const summary = {
    totalFetched: totalFetched || (getLastHuntSummary()?.totalFetched ?? allJobs.length),
    newScreened: newlySaved.length,
    safeVerified: poolStats.safeVerified,
    flaggedOrRestricted: poolStats.flaggedOrRestricted,
    scamCount: poolStats.scamCount,
    restrictedRemoteCount: poolStats.restrictedRemoteCount,
    totalInPool: allJobs.length,
    sources,
    lastHuntAt: new Date().toISOString(),
  };

  setLastHuntSummary(summary);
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
  cvText: string;
  workModePreference: WorkModePreference;
  rejectionReasons: string[];
  includeRestricted?: boolean;
}): Promise<MatchResponse> {
  const allJobs = getAllJobs();
  const safeActive = allJobs.filter((job) => job.active && job.is_safe);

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
