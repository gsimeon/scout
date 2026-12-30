export type JobSource =
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'remotive'
  | 'weworkremotely'
  | 'jobicy'
  | 'remoteok'
  | 'arbeitnow'
  | 'manual'
  | 'web_search';

export type RegionFocus =
  | 'nigeria_west_africa'
  | 'all_africa'
  | 'africa_friendly_remote'
  | 'worldwide';

export type JobCategory =
  | 'all'
  | 'software-dev'
  | 'design'
  | 'writing'
  | 'customer-support'
  | 'marketing'
  | 'sales'
  | 'product'
  | 'data'
  | 'ops';

export type WorkMode = 'remote' | 'hybrid' | 'onsite';

export type EligibilityScope =
  | 'global_remote'
  | 'africa_friendly'
  | 'restricted_remote'
  | 'local';

export type WorkModePreference = 'remote' | 'hybrid' | 'any';

export type VerificationStatus = 'verified' | 'ai_screened' | 'unverified_flagged';

export type ApplicationStatus =
  | 'saved'
  | 'ready'
  | 'applied'
  | 'interview'
  | 'offer'
  | 'rejected';

export interface RawJob {
  id: string;
  dedupeKey: string;
  source: JobSource;
  sourceSlug?: string;
  company: string;
  title: string;
  location: string;
  url: string;
  description: string;
  publishedAt: string | null;
  compensation: string | null;
}

export interface JobScreening {
  is_safe: boolean;
  scam_reason: string | null;
  work_mode: WorkMode;
  eligibility_scope: EligibilityScope;
  location_zone: string | null;
  clean_summary: string;
  verification_status?: VerificationStatus;
}

export interface JobRecord extends RawJob, JobScreening {
  screenedAt: string;
  active: boolean;
}

export interface HuntSourceStatus {
  source: JobSource;
  label: string;
  fetched: number;
  ok: boolean;
  error?: string;
}

export interface HuntSummary {
  totalFetched: number;
  newScreened: number;
  safeVerified: number;
  flaggedOrRestricted: number;
  scamCount: number;
  restrictedRemoteCount: number;
  totalInPool: number;
  sources: HuntSourceStatus[];
  lastHuntAt: string;
}

export interface HuntResponse {
  summary: HuntSummary;
  jobs: JobRecord[];
}

export interface ManualJobResponse {
  job: JobRecord;
  fetchedFromUrl: boolean;
  warning?: string;
}

export interface WebSearchCitation {
  url: string;
  title?: string;
}

export interface WebSearchResponse {
  jobs: JobRecord[];
  sources: WebSearchCitation[];
  addedCount: number;
  query: string;
  note?: string;
}

export interface JobsPoolResponse {
  jobs: JobRecord[];
  summary: HuntSummary | null;
  telegramConfigured: boolean;
}

export interface MatchItem {
  job_id: string;
  match_score: number;
  why_it_fits: string;
  watch_out: string;
  gap_questions: string[];
  job: JobRecord;
}

export interface MatchResponse {
  matches: MatchItem[];
  evaluatedCount: number;
  filteredOutRestricted: boolean;
}

export interface TailoredExperienceItem {
  role: string;
  company: string;
  dates: string;
  location?: string;
  bullets: string[];
}

export interface TailoredEducationItem {
  degree: string;
  institution: string;
  dates: string;
  details?: string;
}

export interface TailoredCV {
  fullName: string;
  contactLine: string;
  headline: string;
  summary: string;
  skills: string[];
  experience: TailoredExperienceItem[];
  education: TailoredEducationItem[];
}

export interface SmartAnswerItem {
  question: string;
  answer: string;
}

export interface ApplicationFormFields {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  location: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  whyThisRole: string;
  smartAnswers: SmartAnswerItem[];
}

export interface ApplyPackResponse {
  tailored_cv: TailoredCV;
  cover_note: string;
  form_fields?: ApplicationFormFields;
}

export interface RejectionFeedback {
  jobId: string;
  jobTitle: string;
  company: string;
  reason: string;
  createdAt: string;
}

export type InterviewMode = 'technical' | 'behavioral';

export interface InterviewStartResponse {
  jobTitle: string;
  company: string;
  mode: InterviewMode;
  question: string;
  questionNumber: number;
  totalQuestions: number;
}

export interface InterviewFeedback {
  transcript?: string;
  score: number;
  strengths: string[];
  improvements: string[];
  sample_answer: string;
  next_question: string;
  question_number: number;
  total_questions: number;
  completed: boolean;
}

export interface AlertPreferences {
  enabled: boolean;
  greenhouseSlugs: string;
  leverSlugs: string;
  ashbySlugs: string;
  query: string;
  regionFocus: RegionFocus;
  seenJobIds: string[];
  lastAlertAt: string | null;
}

export interface VoiceTranslationResponse {
  detectedLanguage: string;
  nativeTranscript: string;
  translation: string;
  targetLanguage: string;
}
