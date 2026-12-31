# Scout — Ethical AI Job Hunting & Career Co-Pilot

Scout is a full-stack React 19, Vite, Express, TypeScript, Firebase, and Gemini application that discovers live jobs from 8 sources, screens them with fail-closed Scam Shield protection, scores CV fit, drafts tailored ATS CV & Cover Letter PDFs, coaches mock interviews (text & voice notes), translates multilingual voice notes, syncs with a Telegram bot, and pairs with a Manifest V3 Chrome auto-fill extension.

## Key Capabilities

- **Multi-Source Job Discovery:** Fetches live postings from Greenhouse, Lever, Ashby, Remotive, WeWorkRemotely, Jobicy, RemoteOK, and Arbeitnow, plus manual URL/text screening and web-grounded search.
- **Fail-Closed Scam Shield:** Job cards distinguish **Verified**, **AI-Screened**, **Unverified**, and **Flagged** states with source and last-checked dates. Incomplete or failed AI screenings fail closed (`is_safe: false`, `unverified_flagged`) and block `Prepare Pack` until manually reviewed.
- **Privacy & Data Deletion Controls:** In-app **Privacy & Data Controls** modal lets signed-in users review what is stored, wipe only their saved CV, or permanently delete their saved jobs, tracker records, private profile, and server-side cached records via `POST /api/account/cleanup`.
- **Firebase Auth & Firestore Persistence:** Google Sign-In (`signInWithPopup`) with strict per-user isolation enforced by `firestore.rules` and verified backend `verifyIdToken` middleware. Stores:
  - `/users/{userId}` — account metadata (no PII)
  - `/users/{userId}/private/profile` — private CV text, preferences, translation target language, and rejection feedback
  - `/users/{userId}/applications/{applicationId}` — durable application tracker (`saved`, `ready`, `applied`, `interview`, `offer`, `rejected`) with interview/follow-up dates and private notes
  - `/users/{userId}/savedJobs/{jobId}` — user-isolated screened job pool
- **Application Tracker Modal:** Filter by status, update pipeline stage inline, save interview/follow-up dates and notes, open role links, and delete entries directly in Firestore.
- **CV Matching & Editable Apply Packs:** Scores jobs against your CV, asks a quick gap question, lets you review and edit the generated cover note before exporting tailored ATS CV & Cover Letter PDFs (client and server share `/shared/pdfBuilder.ts`), and saves ready packs straight into your tracker.
- **Interview Prep Coach & Global Voice Translator:** Run technical or behavioral mock interviews via text or voice notes, and transcribe/translate voice notes across English, French, Spanish, German, Portuguese, Mandarin, Arabic, Hindi, Nigerian Pidgin, Yoruba, Igbo, Hausa, and code-switching.
- **Telegram Bot & Instant Alerts:** Full webhook (`/api/telegram`) and preview long-polling support with `/hunt`, `/matches`, `/apply`, `/prep`, `/translate`, `/alerts on`, `/autofill`, `/packjson`, and `/extension`.
- **Chrome Auto-Fill Extension (Manifest V3):** Downloadable from `/api/extension/download` or `/extension` in Telegram. Fills forms safely without ever auto-clicking Submit.

## Architecture

- **Frontend:** React 19 + Vite + Tailwind CSS v4 (`src/`)
  - `src/lib/firebase.ts` — initializes Firebase App, Auth (Google), and Firestore against the explicit provisioned `firestoreDatabaseId`, with startup `testConnection()` and `handleFirestoreError`.
  - `src/lib/apiClient.ts` — `apiFetch()` automatically attaches `Authorization: Bearer <firebaseIdToken>`.
  - `src/lib/firestoreStore.ts` — typed, bounded, blueprint-synchronized Firestore helpers.
  - `src/contexts/FirebaseContext.tsx` — auth readiness gate and Google Sign-In context.
  - `src/components/ErrorBoundary.tsx` — React error boundary with structured Firestore error formatting.
- **Backend:** Express + TypeScript (`server/`)
  - `server/auth.ts` — `requireAuthenticatedUser` middleware validating Firebase ID tokens via `firebase-admin/auth` `verifyIdToken(token)` (no IAM required, no `checkRevoked`) or explicitly configured `SCOUT_ACCESS_TOKEN` for extension/automation clients.
  - `server/firestoreAdminStore.ts` — Firebase Admin SDK Firestore persistence (using Application Default Credentials and explicit `firestoreDatabaseId`) for `serverTelegramSessions`, `serverApplyPacks`, `serverHuntSummaries`, `serverJobs`, and `serverScreeningCache`, all blocked from client SDKs by default-deny `firestore.rules`.
  - `server/store.ts` — **strictly owner-scoped** (`ownerId`) store that hydrates from and writes through to Firestore when IAM access (`roles/datastore.user`) is granted, falling back safely to local/temp disk during offline tests or before IAM setup.
  - `server/services/scout.ts` — job screening (fail-closed), matching, apply pack generation, PDF CV parsing, interview coach, and voice translation.
  - `server/routes/telegram.ts` — Telegram webhook (fail-closed in production when `TELEGRAM_WEBHOOK_SECRET` is unset), long polling, and bounded instant job alerts.
  - `server/routes/extension.ts` — Chrome extension ZIP download and CORS-enabled pack sync.
- **Shared:** `shared/types.ts` and `shared/pdfBuilder.ts`
- **Security Rules:** `firestore.rules` (linted with `@firebase/eslint-plugin-security-rules` and tested with `firestore.rules.test.ts`), `firebase-blueprint.json`, and `security_spec.md`.

## Environment Variables

Copy `.env.example` to `.env` (never commit real secrets):

| Variable | Required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Yes | Server-side Gemini API key for screening, matching, packs, interviews, and voice translation |
| `FIREBASE_PROJECT_ID` | Optional | Overrides `projectId` from `firebase-applet-config.json` for backend `verifyIdToken` |
| `TELEGRAM_BOT_TOKEN` | Optional | Enables live Telegram bot replies and polling |
| `TELEGRAM_WEBHOOK_SECRET` | **Required in production** | Authenticates `POST /api/telegram` webhook deliveries (returns `503` in prod if unset) |
| `CRON_SECRET` | Required for `/api/cron/alerts` | Authenticates scheduled alert runs |
| `SCOUT_ACCESS_TOKEN` | Optional | Enables headless / Chrome extension bearer sync via `Authorization` or `X-Scout-Token` |
| `UPSTASH_REDIS_REST_URL` | Optional | Enables distributed Upstash Redis rate limiting across instances (HTTPS REST URL) |
| `UPSTASH_REDIS_REST_TOKEN` | Optional | Server-side bearer token paired with `UPSTASH_REDIS_REST_URL` |

## Local Development

```bash
npm install
npm run dev
```

Runs the Express API and Vite frontend together on `http://localhost:3000`.

## Testing & Verification

```bash
npm test                     # Vitest unit, schema, feature, isolation, and static rules tests
npm run test:rules           # Emulator-backed adversarial Firestore rules tests (requires Java 25+)
npm run lint                 # TypeScript type-checking (tsc --noEmit)
npx eslint firestore.rules   # Firestore security rules lint
npm run build                # Vite frontend production build
npm run vercel-build         # Frontend + Vercel serverless Express bundle
```

## API Endpoints

### Public
- `GET /api/health` — service health, non-secret configuration flags, `storeMode`, `rateLimitMode`, and `requestId`
- `GET /api/health/ready` — readiness check (`200` when required runtime secrets are configured, `503` otherwise)
- `GET /api/telegram/status` — non-secret bot/polling configuration status
- `GET /api/extension/download` — downloads Scout Chrome extension `.zip`

### Secret-Protected Machine Endpoints
- `POST /api/telegram` — Telegram webhook (enforces `x-telegram-bot-api-secret-token`; fails closed with `503` in production if unset)
- `GET/POST /api/cron/alerts` — scheduled instant job alerts (enforces `CRON_SECRET`)

### Authenticated Endpoints (Individual Firebase ID Token)
- `GET /api/jobs`
- `POST /api/hunt`, `POST /api/hunt/manual`, `POST /api/hunt/web-search`
- `POST /api/match`
- `GET /api/packs`, `POST /api/packs/mark-applied`
- `POST /api/parse-cv`
- `POST /api/interview/start`, `POST /api/interview/answer`
- `POST /api/voice/translate`
- `POST /api/telegram/polling`
- `POST /api/account/cleanup` — deletes only the caller's backend cached jobs, hunt summary, and apply packs

### Extension Sync Endpoints (Firebase ID Token or scoped `SCOUT_ACCESS_TOKEN` service identity)
- `POST /api/apply-pack`
- `GET /api/extension/latest-pack`, `POST /api/extension/mark-applied`

## Observability & Remaining Production Infrastructure

- **Structured Request Logging:** API requests receive a validated `X-Request-Id` response header and emit JSON logs (`method`, `path`, `status`, `durationMs`, `uid`) without recording headers, tokens, or CV content. Unhandled errors return `{ error, code, requestId }` JSON without stack traces.
- **External Setup Still Recommended Before Broad Public Launch:**
  1. Grant `roles/datastore.user` to the runtime service account on the Firebase project so `firestoreAdminStatus` switches from `permission_denied` to `ready`.
  2. Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in production so `/api/health` switches from `rateLimitMode: "in_memory"` to `"redis"`.
  3. Execute staging smoke tests for Google sign-in, CV upload, job hunt, apply pack PDF download, Telegram webhook, and Chrome extension sync.

## Security Rules Reminder

`firestore.rules` enforces default-deny, owner isolation, `email_verified == true` writes, blueprint size limits, and immutable verification flags. Always review and run emulator-backed adversarial tests against your rules before broad public launch.
