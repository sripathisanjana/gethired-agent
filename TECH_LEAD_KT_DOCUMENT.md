# Technical Knowledge Transfer (KT) Document — GetHired AI Resume Studio (`Rimo`)

**Document Purpose:** Engineering handoff & system reference for the Tech Lead owning **GetHired AI Resume Studio (`pdf_agent`)**.  
**Scope:** End-to-end architecture, execution & data flows, database schema, security model, AI agent (`Rimo`) design, operational invariants, known gotchas, extension guide, and verification baseline.

---

## 1. Executive System Overview

**GetHired AI Resume Studio** is a two-tier full-stack TypeScript monorepo combining an interactive resume studio + vector PDF renderer (`gethired-web`) with an Express 5 REST/SSE API + tool-calling LLM agent (`gethired-api`).

### Core Architectural Guarantees

1. **Human-in-the-Loop Mutation Safety:** **Rimo** (the AI agent) never writes directly to `resumes` or resume section tables. All AI edits create `pending` rows in `ai_resume_proposals` anchored to `baseVersion`. Autonomous calls to `apply_approved_edit` inside an AI stream are blocked with `DIRECT_AI_APPLY_FORBIDDEN` (`403`).
2. **Zero Fabrication & Read-Before-Edit:** Prompts, schemas, and tool executors preserve user experience, dates, and existing skill categories. Destructive `skills` `replace` requests coerce into non-destructive merges across existing categories.
3. **Pure LLM Control in Live Environments:** In `development` / `production`, every chat turn executes through Vercel AI SDK `streamText` + `stopWhen(stepCountIs(...))`. Pre-LLM regex routing and live silent fallbacks are disabled; provider failures return structured HTTP `429` / `503` / `504` statuses. Offline deterministic routing runs strictly in `NODE_ENV=test` when no API key is loaded.
4. **Template-Independent Styling:** Colors (`headingColor`, `nameColor`, `primaryColor`, `textColor`) and typography (`headingFont`, `fontFamily`, `fontSize`, `lineHeight`, `sectionSpacing`, `margin`) live on `resumes.theme` and map directly to `@react-pdf/renderer` primitives across **28 templates** without changing `templateId`.
5. **Dual-Engine DB Portability:** Uses Drizzle ORM targeting external PostgreSQL in multi-instance production and zero-config embedded `@electric-sql/pglite` locally / in CI tests.

---

## 2. Tech Stack & Runtime Topology

| Component | Technology | Entry / Boundary Notes |
| :--- | :--- | :--- |
| **Frontend App (`gethired-web`)** | Next.js `16.4.6` (App Router), React `19.0.1`, Tailwind CSS `4.0.0`, Zod `4.6.7` | Proxies `/api/:path*` to `BACKEND_URL` via `next.config.mjs` with `experimental.proxyTimeout: 300_000` (5 min for SSE streams). |
| **Client PDF Engine** | `@react-pdf/renderer` `4.9.0`, `pdfjs-dist` `4.10.38` | Generates binary A4 PDFs client-side (`templates.tsx`) and renders multi-page canvas snapshots in the live preview pane. |
| **Backend Server (`gethired-api`)** | Express `5.2.1`, Node.js (ESM bundled via `esbuild` `0.25.11` in `build.mjs`), Pino | `server.ts` binds the HTTP port **before** initializing PGlite, with `300s` request / `310s` header timeouts and graceful `SIGINT`/`SIGTERM` DB close. |
| **ORM & Database** | Drizzle ORM `0.45.2`, `postgres` `3.4.9`, `@electric-sql/pglite` `0.5.16` | Uses PostgreSQL when `DATABASE_URL` is configured and `USE_PGLITE !== "true"`; otherwise acquires PID-guarded `.pglite.lock`. |
| **AI SDK & Providers** | `ai` `7.0.181`, `@ai-sdk/groq`, `@ai-sdk/google`, `@ai-sdk/openai` | Swappable provider abstraction (`AI_PROVIDER=auto \| groq \| google \| openai`); API keys remain server-side only. |
| **Auth & Security** | `jsonwebtoken`, `bcryptjs`, `helmet`, `cors`, `express-rate-limit` | 20-minute signed JWT access tokens (`sub`, `jti`, `typ: "access"`) + 3-day SHA-256 hashed rotating refresh tokens. |
| **File Parsing** | `multer` `2.3.0`, `pdf-parse` `2.4.5`, `mammoth` `1.13.0` | Extracts text from uploaded `.pdf` and `.docx` resumes and JD files (up to 10 MB). |

---

## 3. System Architecture & Component Diagram

```mermaid
flowchart LR
    subgraph Web["Frontend: gethired-web (Next.js 16 App Router)"]
        Pages["Pages: /, /signin, /signup, /resumes, /builder/[id]"]
        Studio["ResumeBuilder.tsx (AI-First 2-Pane + Toggleable Manual Editor)"]
        ChatUI["AiAssistantPanel.tsx + ProposalPreviewCard.tsx + ChatMarkdown.tsx"]
        PdfEngine["PDF Engine (@react-pdf/renderer + pdfjs-dist)"]
        ApiClient["api.service.ts (Single-flight 401 refresh + SSE parser)"]
        Pages --> Studio --> ChatUI
        Studio --> PdfEngine
        ChatUI --> ApiClient
        Studio --> ApiClient
    end

    ApiClient -->|"Next.js Rewrite /api/*"| ExpressRouter

    subgraph API["Backend: gethired-api (Express 5 + Drizzle)"]
        ExpressRouter["src/routes.ts -> /auth, /resumes, /ai"]
        MW["requireAuth + generalRateLimit / authRateLimit / aiRateLimit"]
        ResumeSvc["resume-snapshot.ts + resume-mutator.ts"]
        AgentSvc["ai-assistant.* (provider, instructions, agent, tools, executor, validator)"]
        ExpressRouter --> MW
        MW --> ResumeSvc
        MW --> AgentSvc
    end

    AgentSvc -->|"Vercel AI SDK streamText"| Providers["Groq / Google Gemini / OpenAI"]
    ResumeSvc -->|"Drizzle ORM"| DB[("PostgreSQL or PGlite (.pglite)")]
    AgentSvc -->|"Drizzle ORM"| DB
    AgentSvc -->|"Commits via approvedByUser=true"| ResumeSvc
```

---

## 4. End-to-End Runtime Flows

### Flow A — Authentication & Token Rotation Flow

```mermaid
sequenceDiagram
    participant U as Browser (api.service.ts)
    participant A as Express Auth (/api/auth)
    participant D as PostgreSQL (users, sessions)

    U->>A: POST /signup, /login, or /demo
    A->>D: Insert/Verify user (bcrypt) & create session row (jti, sha256(refresh))
    A-->>U: { user, accessToken (20m JWT), refreshToken (3d opaque) }

    Note over U,A: On protected request with expired accessToken
    U->>A: API request + expired Bearer JWT
    A-->>U: HTTP 401 Unauthorized
    U->>A: Single-flight POST /api/auth/refresh { refreshToken }
    A->>D: Check previousRefreshTokenHash (replay?) & refreshTokenHash
    alt Reused old refresh token
        A->>D: Delete session immediately
        A-->>U: HTTP 401 REFRESH_REUSE
    else Valid refresh token
        A->>D: Rotate jti, shift current hash -> previousRefreshTokenHash
        A-->>U: { accessToken, refreshToken }
        U->>A: Retry original API request with new accessToken
    end
```

### Flow B — AI Agent (`Rimo`) Execution & Streaming Flow

```mermaid
flowchart TD
    Req["POST /api/resumes/:id/ai/chat or /api/ai/resume-chat"] --> Auth["Verify JWT + Resume Ownership + aiRateLimit"]
    Auth --> SaveMsg["Persist user message in ai_chat_messages"]
    SaveMsg --> Ctx["Load minified resume snapshot + last 6 history messages + Rules 1-12"]
    Ctx --> Mode{"resolved.model exists?"}

    Mode -->|"No + NODE_ENV=test"| TestFallback["runDeterministicAssistantFallback (offline tests only)"]
    Mode -->|"No + non-test"| Err503["Throw AI_PROVIDER_NOT_CONFIGURED (HTTP 503)"]
    Mode -->|"Yes (Live LLM)"| Loop["streamText(model, system, messages, tools, stepCountIs(maxSteps=8))"]

    Loop --> Step{"Model Tool / Text Output"}
    Step -->|"text-delta"| StreamText["Forward text-delta SSE frame to UI"]
    Step -->|"get_resume / get_resume_section / get_pending_proposals"| ExecRead["Read-only DB snapshot"]
    Step -->|"get_ats_score"| ExecAts["Compute level-weighted 8-section 0-100 baseline ATS (no DB write, updatedAt untouched)"]
    Step -->|"analyze_job_description"| ExecJd["Compute JD keyword match & missing list + save job_matches"]
    Step -->|"suggest_roles_and_openings"| ExecJobs["Inspect structured + uploaded resume, rank roles, fetch live public openings + portal links"]
    Step -->|"open_profile_link"| ExecNav["Validate https linkedin.com/github.com URL & emit SSE navigation event"]
    Step -->|"create_edit_proposal"| ExecProp["Validate allowlists + safe skills merge + save pending proposal with baseVersion -> emit SSE proposal"]
    Step -.->|"apply_approved_edit"| BlockApply["Return blocked: DIRECT_AI_APPLY_FORBIDDEN"]

    ExecRead --> Loop
    ExecAts --> Loop
    ExecJd --> Loop
    ExecNav --> Loop
    ExecProp --> Loop
    BlockApply --> Loop

    Loop -->|"429 / 503 / timeout before text emitted"| Cooldown["markModelCooldown (retry-after 2s-30s) & failover to next candidateModel"]
    Cooldown --> Loop
    Loop -->|"Finished"| Persist["Save assistant reply + proposalIds + navigation actions in ai_chat_messages metadata & emit SSE done"]
```

### Flow C — Proposal Review, Batch `Accept All` & Version Safety Flow

```mermaid
sequenceDiagram
    participant User
    participant Panel as AiAssistantPanel / ProposalPreviewCard
    participant Builder as ResumeBuilder (syncEpochRef, pastRef)
    participant API as Express Accept/Decline Endpoint
    participant Mutator as proposal-validator + resume-mutator

    Note over Panel: Pending proposals render Exact Changes (+ Added, Before -> After, Removed)
    alt User clicks Decline
        User->>Panel: Click Decline
        Panel->>API: POST .../proposals/:id/decline (or /reject)
        API-->>Panel: status = "rejected" (resumes untouched)
    else User clicks Accept & Apply (single card)
        User->>Builder: Click Accept & Apply (guarded by submittingRef + inFlightProposalsRef)
        Builder->>Builder: Clear debounced autosave timer, await in-flight save, bump syncEpochRef
        Builder->>API: POST .../accept { force }
        API->>Mutator: Verify ownership + assertProposalPendingAndFresh (compare baseVersion vs resumes.updatedAt)
        alt Stale Conflict & !force
            API-->>Builder: HTTP 409 VERSION_CONFLICT -> prompt "Force Accept & Apply"
        else Fresh or force=true
            Mutator->>Mutator: Snapshot pre-edit state to resume_versions, apply edit, bump monotonic updatedAt
            API-->>Builder: { proposal: applied, resume: BuilderResume, version }
            Builder->>Builder: Push prior state onto Undo stack, update state, re-render A4 PDF preview
        end
    else User clicks Accept All (N pending edits after itemized review)
        User->>Builder: Click Accept All (ordered oldest -> newest)
        Builder->>Builder: Flush autosave once, bump syncEpochRef, push 1 Undo checkpoint
        loop For proposal i = 0 .. N-1
            Builder->>API: POST .../accept with force = (i > 0)
            Note over API: Item 0 checks true manual conflict; Items 1..N apply cleanly in batch
        end
        Builder->>Builder: Set final BuilderResume, refresh Versions & re-render Live PDF
    end
```

### Flow D — Frontend AI-First Studio & Autosave Race Prevention

1. **Workspace Launch:** `/resumes` offers **"Start with Rimo AI"** (passes `?prompt=` to `/builder/[id]`), **Create Sample Resume**, **Blank Resume**, or **Upload PDF/DOCX**.
2. **Default Studio Layout (`ResumeBuilder.tsx`):**
   - **Desktop:** Opens 2 panes (`Live A4 PDF Preview` centered up to `720px` wide + `Rimo AI` docked on the right at `520–680px`, drag-resizable `420–860px`). Clicking **Edit Manually** reveals the Section Outline sidebar + `SectionFormEditor`.
   - **Mobile:** Defaults to `Rimo AI` tab (`Rimo AI | PDF Preview | Manual Editor`).
3. **Autosave Epoch Guard (`syncEpochRef`):** Any edit via manual forms sets a debounced (`~800ms`) `flushAutosave` timer. Accepting an AI proposal or restoring a version increments `syncEpochRef` and cancels timers so any older in-flight `PUT` response/callback cannot overwrite newer AI-applied resume state.

---

## 5. Database Schema (18 Drizzle Tables)

Defined in `gethired-api/src/db/schema.ts`:

```mermaid
erDiagram
    users ||--o{ sessions : owns
    users ||--o{ resumes : owns
    resumes ||--o| personal_information : has
    resumes ||--o{ experiences : has
    resumes ||--o{ education : has
    resumes ||--o{ skills : has
    resumes ||--o{ projects : has
    resumes ||--o{ certifications : has
    resumes ||--o{ achievements : has
    resumes ||--o| resume_section_settings : configures
    resumes ||--o{ resume_uploads : stores
    resumes ||--o{ resume_versions : snapshots
    resumes ||--o{ chat_conversations : scopes
    resumes ||--o{ ai_chat_messages : stores
    resumes ||--o{ ai_resume_proposals : stages
    resumes ||--o{ job_descriptions : stores
    job_descriptions ||--o{ job_matches : evaluates
```

### Table Responsibility Reference

- **Auth & Sessions:** `users` (UUID PK, email unique, bcrypt hash), `sessions` (`token` JWT jti, `refreshTokenHash`, `previousRefreshTokenHash`, expiry timestamps).
- **Resume Content & Settings:** `resumes` (template, accent/fonts, `theme` JSONB, `sectionOrder`, `hiddenSections`, `sectionTitles`, `customSections`, `canonicalResume`, `atsScore`, `updatedAt` used for optimistic/stale versioning, `deletedAt` soft delete), plus normalized section tables (`personal_information`, `experiences`, `education`, `skills`, `projects`, `certifications`, `achievements`), `resume_section_settings`, and `resume_uploads`.
- **Versioning & AI Persistence:** `resume_versions` (sequential `versionNumber`, JSON snapshot), `chat_conversations`, `ai_chat_messages` (`metadata` holds `proposalIds` & navigation `actions`), `ai_resume_proposals` (`beforeData`, `proposedChanges`, `status`, `baseVersion`), `job_descriptions`, and `job_matches`.

---

## 6. AI Agent Design Deep Dive

### Provider Selection & Failover Chain (`ai-assistant.provider.ts`)
- Reads `env.aiProvider`: `"groq" | "google" | "gemini" | "openai" | "auto"`.
- In `auto` mode, builds ordered candidates from whichever keys exist in `.env`: **Groq → Google → OpenAI**.
- **Groq fallback chain:** `openai/gpt-oss-20b` → `llama-3.3-70b-versatile` → `openai/gpt-oss-120b`.
- **Gemini fallback chain:** `gemini-2.5-flash` → `gemini-2.0-flash`.
- **Cooldown strategy (`markModelCooldown`):** Parses `"try again in Xs/ms"` from upstream `429` messages into short `2s–30s` cooldowns (only long `10m` cooldowns for billing/deprecated/exhausted errors).

### All 15 Registered Tools (`ai-assistant.tools.ts` + `ai-assistant.tool-executor.ts` + `ai-assistant.job-openings.ts` + `jobs/job-search.service.ts`)

| Tool | Execution Type | Guardrails / Notes |
| :--- | :--- | :--- |
| `get_resume` | Read-only | Verifies `getOwnedResumeRow`; returns full `BuilderResumePayload` plus `sourceType` (`uploaded` / `built`) and latest `resume_uploads` metadata. |
| `get_resume_section` | Read-only | Normalizes section aliases (`SUPPORTED_SECTIONS`); throws `Unsupported resume section` on invalid input. |
| `get_ats_score` | Read-only | Level-weighted 8-section `0–100` rubric (`Contact`, `Summary`, `Education`, `Skills`, `Projects`, `Internship`, `Work`, `Certificates` tailored across `fresher`, `entry`, `experienced`, `senior`). **Never modifies `resumes.updatedAt`.** |
| `analyze_job_description` | Read + Match Log | Stores JD & matched/missing tokens in `job_descriptions`/`job_matches`; flags missing keywords as manual-only. |
| `suggest_roles_and_openings` | Read + India Job Feeds | Analyzes structured resume + `resume_uploads` text, ranks best-fit job roles, fetches cached live public openings filtered strictly to **India** (`isJobLocationInIndia`, allowing US/global companies hiring in India while excluding US/foreign locations), builds India portal links (`LinkedIn India`, `in.indeed.com`, `Naukri`, `Foundit`, `glassdoor.co.in`, `Wellfound/Internshala`), emits `job-suggestions` SSE + persists in `metadata.jobSuggestions`. |
| `search_jobs` | Live India Job Search | Calls `searchJobs(role, location, next_page_token)` with strict India location validation (`validateIndiaRequestedLocation` -> `LOCATION_NOT_SUPPORTED` for US/foreign cities) and `gl=in` SerpApi Google Jobs + live public boards, filters results via `isJobLocationInIndia` (keeps US-based companies hiring in India) and `isJobPostingLive`, attaches India portal links (`portal_links`), caches per `(role, location, token)` for 1 hour, emits `job-search` SSE + persists in `metadata.jobSearch`. |
| `open_profile_link` | Read + Navigate | Restricts normalized URLs to `https:` on `linkedin.com` or `github.com` (rejects `javascript:`, `data:`, foreign hosts); emits `navigation` SSE + persists in message `metadata.actions`. |
| `create_edit_proposal` | Stages pending | Runs `validateProposalMutationInputs`, `sanitizeProposedPayload` (allowlisted keys including `sectionOrder`, `swapSections`, `addBullets`, `appendBullets`, `newBullet`, `removeBullets`, `addItems`, `addDetails`), coerces `skills` `replace` → non-destructive merge, preserves existing bullets when appending under a resolved `targetId` (exact UUID, `prefix_N`, or fuzzy title/company match), records `baseVersion = owned.updatedAt.toISOString()`. |
| `move_resume_content` | Stages pending move | Handles section swapping (`relativePosition: "swap"` / `mode: "swap_sections"`), `up`/`down` shifting, explicit `newSectionOrder` rearrangement, section reordering (`before`/`after`/`top`/`bottom`), cross-section entry moves (e.g. `internships` ↔ `experience` with sticky `employmentType`, `projects` → `experience`, `certifications` ↔ `achievements`, `customSections`), and single-bullet moves (`move_bullet`), staging destination additions first and source removals second for `onProposalCreated` streaming and **Accept All** safety. |
| `manage_resume_section` | Stages add/remove/hide/show | Adds entire standard or custom sections (`Certifications`, `Publications`, `Hackathons`, etc.), removes entire sections (cleaning items, `sectionOrder`, and `hiddenSections`, matching natural queries with or without saying `"section"`), or toggles PDF visibility (`hiddenSections`) — always staged as pending proposals requiring user **Accept & Apply**. |
| `get_pending_proposals` | Read-only | Lists `pending` proposals belonging to `(resumeId, userId)`. |
| `decline_edit_proposal` | Proposal status | Sets proposal status to `rejected`; `resumes` unchanged. |
| `apply_approved_edit` | **Blocked in AI loop** | Hardcoded to return `{ applied: false, blocked: true, error: "DIRECT_AI_APPLY_FORBIDDEN" }`. DB writes require `approvedByUser: true` from HTTP Accept routes. |
| `generate_resume_pdf` | Read-only | Returns live resume + template metadata for the client PDF renderer. |
| `undo_resume_edit` | Restores version | Calls `restoreResumeVersionById` on a verified `resume_versions` row and advances monotonic `updatedAt`. |

### Prompt Instructions (`ai-assistant.instructions.ts`)
- **Rule 1:** Names chatbot **Rimo**; brief `"Hi!"` / `"Bye!"` greetings without dumping resume summaries; **must answer resume & job-readiness questions** (e.g., `"Do you think I will get jobs with this resume?"` via `get_ats_score`); refuses strictly non-resume off-topic prompts (weather, recipes, trivia, math).
- **Rules 2–4:** Inspect before editing; preserve unrelated sections; never invent employers/dates/metrics/unrequested skills; ask at most 3–4 short 1-line numbered questions when facts are missing.
- **Rules 5–9:** Plain-English bullet clarity (no raw HTML `<br>`, no Markdown pipe tables); proposal-only edits; mandatory non-destructive `skills` merging; independent `theme` colors/fonts; honest JD analysis.
- **Rules 10–17:** Direct `get_ats_score` call on ATS queries; direct `open_profile_link` for LinkedIn/GitHub; batch multi-section proposals for **Accept All**; `suggest_roles_and_openings` scoped strictly to India; `search_jobs` strictly India-only (including India offices of US/global companies, rejecting US/foreign job locations), rendered as vertical numbered lists with live links + India portal links; `move_resume_content` + `addBullets`/`targetId` for cross-section moves, `sectionOrder` reordering, and non-destructive sub-bullets; Rule 16 strict latest-query focus so greetings and new turns never answer stale prompts; Rule 17 `manage_resume_section` for adding, removing, hiding, and showing whole resume sections. Additionally, `streamAssistantChat` persists `(user, assistant)` turns atomically after completion and filters incomplete DB history pairs, while `AiAssistantPanel` renders per-day date dividers (`chat-suggestions.ts`) and live typeahead suggestions while typing.

---

## 7. API Surface & Error Contract

| Domain | Endpoints | Auth & Limits |
| :--- | :--- | :--- |
| **Health** | `GET /health`, `GET /ready` | Public (checks DB ping on `/ready`) |
| **Auth** | `GET /api/auth/session`, `POST /api/auth/{signup,login,demo,refresh,logout}` | `authRateLimit` (15 req / 15m prod, skips 2xx, 100 in dev) |
| **Resumes CRUD & Upload** | `GET/POST /api/resumes`, `POST /api/resumes/{upload,extract-jd-file}`, `GET/PUT/DELETE /api/resumes/:id`, `PUT /api/resumes/:id/{personal,summary,custom-sections}`, `POST/PUT/DELETE /api/resumes/:id/{skills,experiences,education,projects,certifications,achievements}` | `requireAuth` + `generalRateLimit` (1000/min); every mutation advances `resumes.updatedAt` monotonically |
| **AI Chat & Tailor** | `GET/POST/DELETE /api/resumes/:id/ai/chat`, `POST /api/resumes/:id/ai/tailor`, plus `/api/ai/resume-chat` (`GET/POST`) | `requireAuth` + `aiRateLimit` (30/min prod, 100 dev); supports SSE (`Accept: text/event-stream`) or JSON (`Accept: application/json`) |
| **Proposals & Versions** | `GET/POST /api/resumes/:id/ai/proposals`, `GET /.../proposals/:proposalId`, `POST /.../proposals/:proposalId/{apply,accept,reject,decline}`, `GET/POST /api/resumes/:id/versions`, `POST /.../versions/:versionId/restore`, plus `/api/ai/resume-chat/proposals{,/:proposalId/accept,/:proposalId/decline}` | `requireAuth` + proposal-ownership & resume-ownership checks |
| **Live Job Search** | `GET /api/jobs` (and `GET /jobs`) | `requireAuth` + `generalRateLimit`; paginated SerpApi Google Jobs query (`role`, `location`, `next_page_token`) with 1-hour cache |

**Key AI Error Codes (`handleSafeError`):**
- `400 VALIDATION_ERROR / INVALID_RESUME_ID / INVALID_PROPOSAL_ID`
- `403 DIRECT_AI_APPLY_FORBIDDEN` (if unapproved apply attempted)
- `404 NOT_FOUND` (`RESUME_NOT_FOUND`, `PROPOSAL_NOT_FOUND`, `VERSION_NOT_FOUND` — also returned on cross-user access to avoid resource existence leaks)
- `409 VERSION_CONFLICT` / `PROPOSAL_ALREADY_*`
- `429 AI_RATE_LIMITED` / `AI_RATE_LIMIT_EXCEEDED`
- `503 AI_PROVIDER_NOT_CONFIGURED`
- `504 AI_TIMEOUT`

---

## 8. Key Engineering Gotchas & Operational Notes for the Tech Lead

1. **Single-Process PGlite Lock (`.pglite.lock`):**
   - Embedded PGlite cannot be opened by two Node processes simultaneously against the same `PGLITE_DIR`. `server.ts` intentionally binds TCP before PGlite opens, and `db/index.ts` manages PID locks. In multi-instance or containerized production, always set `DATABASE_URL` + `USE_PGLITE=false` to use PostgreSQL.
2. **Free-Tier LLM Token Budgets (Groq `8000` TPM):**
   - `openai/gpt-oss-120b` on Groq free tier enforces an `8000` tokens/minute cap. Keep `buildResumeContextSummary` compact, keep history slice bounded (`limit(6)`), and keep `AI_PROVIDER=auto` (or include `llama-3.3-70b-versatile` / Gemini keys) so multi-step tool turns have headroom.
3. **Why Every Resume Route Advances `updatedAt` Monotonically:**
   - Every manual section endpoint in `resumes/routes.ts` and mutator commit calls `touchResumeUpdatedAt` / `nextMonotonicTimestamp`. Without sub-millisecond monotonic progression (`Math.max(now, prevMs + 1)`), fast manual edits followed by Accept within the same timestamp wouldn't trigger `VERSION_CONFLICT`.
4. **Why `get_ats_score` Is Strictly Read-Only:**
   - Do **not** persist `atsScore` into `resumes` inside `get_ats_score`, because updating `resumes.updatedAt` while proposals are pending would break `baseVersion` and cause false `409 VERSION_CONFLICT` errors.
5. **Sequential Batch `Accept All` Conflict Rule:**
   - `handleApplyAllProposals` passes `force = false` on proposal `0` (protecting against prior manual edits) and `force = true` on proposals `1..N-1` (because proposal `0` itself advances `updatedAt` in DB). Do not parallelize batch apply calls, as sequential execution preserves ordered skill/section state and deterministic version snapshots.
6. **Windows Next.js Build Lock While Dev Server Runs:**
   - Running `next build --webpack` while `next dev` is actively serving port `3001` can fail on Windows with `EPERM: mkdir .next\server\app`. Stop `next dev` before running production `build:web`, and use `--pool=forks` when running Vitest on Windows.
7. **Popup Blockers on External Profile Opening:**
   - Chrome/Edge can block `window.open()` inside async SSE callbacks if user activation expires. `AiAssistantPanel` emits both automatic `window.open(..., "_blank", "noopener,noreferrer")` on `navigation`/`tool-result` events **and** persistent clickable profile action links in the message card + toast fallback.

---

## 9. How to Extend the Project Safely

- **Adding a New AI Agent Tool:**
  1. Implement the deterministic executor in `gethired-api/src/modules/ai-assistant/ai-assistant.tool-executor.ts`.
  2. Export & register the Zod-typed tool inside `buildVercelAiToolset` in `ai-assistant.tools.ts` (never bypassing `approvedByUser` if modifying resume data).
  3. Re-export in `ai-assistant.service.ts` if needed by controllers/routes, document usage concisely in `AI_SYSTEM_INSTRUCTIONS`, add a human-friendly activity label in `TOOL_ACTIVITY_LABELS` (`AiAssistantPanel.tsx`), and add unit + integration tests.
- **Adding a New Resume Theme Field or Template:**
  1. Add template ID to `ALLOWED_TEMPLATE_IDS` (`ai-assistant.schemas.ts`) and spec to `RESUME_TEMPLATES` (`gethired-web/src/lib/resume/templates.ts`).
  2. Map rendering rules cleanly in `ResumePdfDocument` (`gethired-web/src/lib/resume/pdf/templates.tsx`) and theme allowlist (`ALLOWED_SECTION_FIELDS.theme`).
  3. Extend `describeProposalChanges` (`proposal-format.ts`) if custom diff formatting is needed.

---

## 10. Configuration, Commands & Verified Test Baseline

### Environment Variables (`gethired-api/.env` & `gethired-web/.env.local`)
- **Backend (`gethired-api/.env.example`):** `API_PORT` (`4000`), `FRONTEND_URL` (`http://localhost:3000`), `JWT_SECRET`, `USE_PGLITE` (`true`/`false`), `DATABASE_URL`, `PGLITE_DIR`, `AI_PROVIDER` (`auto|groq|google|openai`), `GEMINI_API_KEY`, `GEMINI_MODEL`, `GROQ_API_KEY`, `GROQ_MODEL`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `AI_MAX_TOOL_STEPS` (`8`), `SERPAPI_API_KEY`, `RATE_LIMIT_*`. *(Note: `env.ts` skips loading `.env` automatically when `NODE_ENV === "test"`.)*
- **Frontend (`gethired-web/.env.example`):** `BACKEND_URL` (`http://127.0.0.1:4000`).

### Runbook Commands

| Action | Command |
| :--- | :--- |
| **Start Backend Dev** | `npm run dev:api` |
| **Start Frontend Dev** | `npm run dev` |
| **Typecheck Both Apps** | `npm run typecheck` |
| **Backend Tests (Vitest)** | `cd gethired-api && ./node_modules/.bin/vitest run --pool=forks --reporter=verbose` |
| **Frontend Tests (Vitest)** | `cd gethired-web && ./node_modules/.bin/vitest run --pool=forks --reporter=verbose` |
| **Backend Prod Bundle** | `npm run build:api` (`node build.mjs` -> `dist/server.js`) |
| **Frontend Prod Build** | `npm run build:web` (`next build --webpack`) |
| **DB Migrations (Postgres)** | `npm run db:generate` / `npm run db:migrate` |

### Latest Verified Baseline & Pending Local Check

- **Prior Baseline (before live-jobs & section-move changes):** Backend typecheck, bundle build (`node build.mjs`), and **4 Vitest files / 28 tests** passed; Frontend typecheck and **4 Vitest files / 9 tests** passed; live Groq multi-turn integration check also passed (`HTTP 200`).
- **Latest Additions Ready for Verification:** Added `swap` / `up` / `down` / `newSectionOrder` rearrangements in `move_resume_content`, `swapSections` schema & mutator support, natural-language whole-section deletion matching without requiring the literal word `"section"`, section-labeled **Original Content** vs. **Changed Content** panels (`formatProposalSectionLabel`, `formatProposalBoxContent`, resolving custom section titles instead of `customSections`), plus `manage_resume_section`, sticky `isInternshipEntry`, non-destructive sub-bullets, live India-only URL-checked job search, orphan-turn isolation, date dividers, and live typing suggestions across all test suites (`job-search.test.ts`, `ai-assistant.schemas.test.ts`, `ai-assistant.tools.test.ts`, `ai-assistant.api.test.ts`, `chat-markdown.test.ts`, `chat-suggestions.test.ts`, `proposal-format.test.ts`). Run `npm run typecheck` and Vitest in `gethired-agent` to validate after edits.
