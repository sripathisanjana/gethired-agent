# GetHired AI Resume Agent (`pdf_agent`)

Full-stack **AI-powered Resume Assistant** built cleanly on top of GetHired's exact architecture (`Next.js 16 App Router`, `React 19`, `TypeScript`, `Tailwind CSS v4`, `Express 5`, `Drizzle ORM`, `PostgreSQL`, and `@react-pdf/renderer` + `pdfjs-dist`), enabling users to edit, tailor, version, and export their resumes using natural language with an approval-first diff workflow.

> **Read-Only Reference Policy:** No files inside `c:\work\AIdeas\gethired` were modified. All runnable code, schema migrations, and tests live inside this standalone workspace (`c:\Users\Sanjana\Desktop\pdf_agent`).

---

## Architecture Overview

- **`gethired-api/`** — Express 5 + Drizzle ORM + PostgreSQL backend (with automatic `PGlite` fallback when `DATABASE_URL` is omitted or `NODE_ENV=test`)
  - **Modular Vercel AI SDK Tool-Calling Agent** (`src/modules/ai-assistant/`):
    - Separated modules: `ai-assistant.provider.ts`, `ai-assistant.instructions.ts`, `ai-assistant.agent.ts`, `ai-assistant.tools.ts`, `ai-assistant.tool-executor.ts`, `ai-assistant.proposal-validator.ts`, `ai-assistant.schemas.ts`, `ai-assistant.service.ts`
    - Tools: `get_resume`, `get_resume_section`, `create_edit_proposal`, `get_pending_proposals`, `decline_edit_proposal`, `apply_approved_edit` (explicit user Accept required; autonomous AI apply is blocked), `generate_resume_pdf`, `undo_resume_edit`, `analyze_job_description`
    - Configurable tool-step limit (`AI_MAX_TOOL_STEPS`, default `5`) preventing runaway loops
    - Endpoints: both `/api/resumes/:id/ai/...` (`chat`, `tailor`, `proposals`, `proposals/:proposalId/apply|accept|reject|decline`) and `/api/ai/resume-chat` (`POST /api/ai/resume-chat`, `POST /api/ai/resume-chat/proposals/:proposalId/accept`, `POST /api/ai/resume-chat/proposals/:proposalId/decline`)
    - Strict allowlists for sections (`personal`, `summary`, `skills`, `experience`, `internships`, `education`, `projects`, `certifications`, `languages`, `achievements`, `publications`, `volunteer`, `leadership`, `interests`, `references`, `customSections`, `template`) and template IDs
    - SSE streaming with DB message & pending proposal persistence (`chat_conversations`, `ai_chat_messages`, `ai_resume_proposals`) + stale edit protection (`VERSION_CONFLICT`)
    - Transactional version snapshots (`resume_versions`) created automatically before applying AI proposals, plus `POST /api/resumes/:id/versions/:versionId/restore`
    - Auth (`requireAuth`), ownership verification (`getOwnedResumeRow`), refresh token rotation with reuse detection, and AI rate limiting (`aiRateLimit`)
- **`gethired-web/`** — Next.js 16 App Router frontend (`React 19`, `Tailwind CSS v4`)
  - **Studio Editor** (`/builder/[id]`): 3-column layout (Sections Outline, Section Form Editors, Live A4 `@react-pdf/renderer` + `pdfjs-dist` PDF preview) + Undo/Redo (`50` states, `Ctrl+Z` / `Ctrl+Y`) + Autosave
  - **Collapsible AI Assistant Panel** (`AiAssistantPanel.tsx`): Greeting, suggested prompts, streaming SSE responses, side-by-side **Proposal Change Preview Cards** (`[Accept & Apply]` / `[Decline]`), duplicate-click protection, persistent pending proposals across refreshes, clear conversation button, and **JD Tailoring** tab (without fabricating unpossessed skills)
  - **Version History Drawer** (`VersionHistoryDrawer.tsx`): Diff comparison and 1-click snapshot restore integrated with the Undo stack and live PDF engine

---

## Required Environment Variables

Create `.env` inside `gethired-api/` (copy from `gethired-api/.env.example`):

```env
API_PORT=4000
FRONTEND_URL=http://localhost:3000
JWT_SECRET=replace-with-strong-random-secret

# Database (leave DATABASE_URL empty to use embedded zero-config PGlite)
USE_PGLITE=false
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/gethired

# AI Provider (`auto` checks Gemini -> Groq -> OpenAI, or pin `groq`, `google`, `openai`)
AI_PROVIDER=auto
GEMINI_API_KEY=your-gemini-api-key
GEMINI_MODEL=gemini-3.6-flash
GROQ_API_KEY=
GROQ_MODEL=openai/gpt-oss-20b
OPENAI_API_KEY=
OPENAI_MODEL=gpt-4o-mini
AI_MAX_TOOL_STEPS=5
```

Optional for `gethired-web/.env.local` (copy from `gethired-web/.env.example`):

```env
BACKEND_URL=http://127.0.0.1:4000
```

> **Note:** Without `GEMINI_API_KEY` or `OPENAI_API_KEY`, the backend automatically runs in deterministic offline assistant mode (`fallback`), supporting skills updates, summary rewrites, experience bullet improvements, project additions/removals, template switches, and JD keyword analysis out of the box. Supplying `GEMINI_API_KEY` or `OPENAI_API_KEY` enables full live LLM reasoning via the Vercel AI SDK.

---

## Database & Migrations

Drizzle schema lives at `gethired-api/src/db/schema.ts` and SQL migration lives at `gethired-api/drizzle/0000_init.sql`.

```bash
# Run migrations against external PostgreSQL
npm run db:migrate

# Or generate new migrations after schema edits
npm run db:generate
```

---

## Running Locally

```bash
# Terminal 1 — Backend API (port 4000)
npm run dev:api

# Terminal 2 — Frontend Studio (port 3000)
npm run dev
```

Open `http://localhost:3000`, click **Try Live Demo Workspace** (or create an account), create a Sample Resume or upload a PDF/DOCX, and click **AI Assistant** in the Studio toolbar.

---

## Verification Commands

```bash
# TypeScript checks
npm run typecheck:api
npm run typecheck:web

# Production builds
npm run build:api
npm run build:web

# Vitest suites
cd gethired-api && ./node_modules/.bin/vitest run --pool=forks
cd gethired-web && ./node_modules/.bin/vitest run --pool=forks
```
