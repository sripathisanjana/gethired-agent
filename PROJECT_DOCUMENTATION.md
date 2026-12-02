# GetHired AI Resume Studio (`Rimo`) — Project Explanation & Change Summary

This document explains how the entire **GetHired AI Resume Studio** works and summarizes every feature and improvement implemented across the project in plain, easy-to-follow terms.

---

## 1. What This Project Does

**GetHired AI Resume Studio** is a full-stack resume builder powered by **Rimo**, a conversational AI Resume Agent integrated directly alongside a live A4 PDF preview and version-controlled editor.

Instead of blindly rewriting your resume or inventing fake experience, the platform follows an **approval-first workflow**:
1. You create a blank resume, generate a sample resume, or upload an existing `.pdf` / `.docx` resume.
2. You talk to **Rimo** in natural language (for example: *"What is my ATS score?"*, *"Improve my summary for DevOps"*, *"Change heading color to navy"*, or *"Take me to my LinkedIn profile"*).
3. Rimo inspects your real resume data, explains what it recommends, and stages **Edit Proposal Cards** showing exact **Before → After** differences.
4. Nothing changes in your saved resume until you explicitly click **Accept & Apply** (or **Accept All** after reviewing the exact change list).
5. The moment you approve a change, a restore snapshot is saved automatically and the **Live A4 PDF Preview** updates immediately.

---

## 2. How the Whole System Works

```mermaid
flowchart TD
    User["User in Studio Workspace"] -->|"Types request or chooses a prompt"| Rimo["Rimo (LLM AI Agent)"]
    Rimo -->|"Reads resume, checks ATS, or resolves profile links"| Tools["Built-in Resume & ATS Tools"]
    Rimo -->|"Needs changes? Stages Pending Proposals"| Review["Review Box & Diff Cards\n(Exact Changes + Original vs Proposed)"]
    Review -->|"User clicks Decline"| Dismiss["Dismissed (Resume untouched)"]
    Review -->|"User clicks Accept & Apply or Accept All"| Save["Saves Version Snapshot +\nUpdates Resume Data"]
    Save -->|"Refreshes instantly"| PDF["Live A4 Vector PDF Preview & Export"]
```

### Core Capabilities

1. **AI-First Workspace + Optional Manual Editing**
   - Opening a resume puts **Live A4 PDF Preview** on the left and **Rimo AI** on the right in a clean, spacious two-pane layout.
   - An **Edit Manually** toggle in the top bar opens the classic section-by-section form editor and section reorder/hide sidebar whenever you want direct manual control.
   - Supports 50-step Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), automatic saving, and manual version checkpoints.

2. **Live Vector PDF Engine & Independent Styling**
   - Supports **28 resume templates** across ATS Classic, Modern Studio, and Two-Column Executive layouts.
   - Generates real vector A4 PDFs directly for live multi-page preview and download.
   - **Colors and typography are independent of templates:** changing your heading color, name color, body color, accent color, heading font, or body font updates your theme without switching away from your chosen template.

3. **Rimo — Conversational AI Resume Agent**
   - Powered directly by live LLM reasoning (supporting Groq, Gemini, and OpenAI providers with automatic rate-limit handling and model failover; API keys stay strictly on the server).
   - **Reads before suggesting:** inspects your actual profile, summary, skills, experience, education, and projects before proposing edits.
   - **Never invents facts:** preserves your real employment history, dates, numbers, and skills; when required information is missing, asks 3–4 short, direct questions instead of guessing.
   - **100% Resume & Career Focused:**
     - Answers brief greetings/farewells naturally as **Rimo** (`"Hi!"` / `"Bye!"`).
     - Answers resume-based questions like *"Do you think I will get jobs with this resume?"*, *"What roles fit me?"*, or *"What are my weak spots?"* with honest, ATS-backed analysis.
     - Politely declines unrelated off-topic requests (weather, recipes, sports, trivia).

4. **Built-in ATS Scoring & Job Description Tailoring**
   - **Baseline ATS Score (0–100):** Evaluates your current resume immediately without requiring a job description using experience-level section weights across 8 areas (`Contact`, `Summary`, `Education`, `Skills`, `Projects`, `Internship`, `Work`, and `Certificates` tailored for Fresher, Entry, Experienced, or Senior profiles):
     - **Fresher:** Contact `6`, Summary `8`, Education `18`, Skills `22`, Projects `24`, Internship `14`, Work `0`, Certificates `8`
     - **Entry:** Contact `5`, Summary `7`, Education `16`, Skills `20`, Projects `17`, Internship `14`, Work `14`, Certificates `7`
     - **Experienced:** Contact `4`, Summary `10`, Education `10`, Skills `20`, Projects `8`, Internship `0`, Work `42`, Certificates `6`
     - **Senior:** Contact `3`, Summary `12`, Education `8`, Skills `17`, Projects `5`, Internship `0`, Work `50`, Certificates `5`
   - **Tailor for JD:** Compares your resume against a pasted or uploaded job description (`.pdf`/`.txt`) to highlight matching keywords and list missing keywords for your manual review (never auto-adding skills you haven't worked with).

5. **Role Suggestions & Job Openings from Uploaded Resumes**
   - When you upload a `.pdf` or `.docx` resume (or click **Upload & Show Matching Roles / Jobs** on `/resumes`, or ask Rimo in chat), the agent inspects both structured resume fields and uploaded resume text to recommend best-fit job roles (`matchScore%`, matched verified skills, growth skills), surface verified live public job openings when available (Remotive, Himalayas, Arbeitnow, Jobicy), and provide direct live job-board search links (**LinkedIn Jobs**, **Indeed**, **Naukri**, **Wellfound**, **Internshala**).

6. **Direct LinkedIn & GitHub Profile Navigation**
   - Asking Rimo to open or take you to your LinkedIn or GitHub profile (or a specific person's username/URL) validates the link cleanly, launches it in a new browser tab, and displays a clickable button card in chat.

7. **Safety, Ownership & Version Control**
   - Authenticated user accounts with demo login, hashed credentials, and rotating refresh tokens.
   - Strict ownership enforcement on every resume, proposal, conversation, and saved version.
   - **Direct AI edits blocked:** the AI cannot bypass the approval gate; only your explicit click applies changes.
   - **Stale-edit protection:** if you manually edit the resume after a proposal was staged, accepting warns you instead of silently overwriting your newer edit.
   - **One-click Rollback:** any applied AI change or manual edit creates a snapshot in **Versions** that can be restored anytime.

---

## 3. Summary of Changes & Improvements Completed

1. **Integrated the Approval-First AI Resume Editing Agent:** Built the complete tool-calling AI agent loop with persistent chat history, pending edit proposal storage, user-only Accept/Decline actions, stale-version conflict detection, automatic version snapshots, and live PDF updates.
2. **Added Multi-Provider Support & Non-Destructive Skill Preservation:** Configured flexible backend model switching (Groq / Gemini / OpenAI) with compact resume context and ensured adding skills always merges cleanly without deleting existing skills or categories.
3. **Improved Formatting & Question Clarity:** Built clean Markdown rendering in chat (eliminating raw HTML tags), added polite off-topic refusal behavior, and trained the agent to ask only 3–4 short missing-detail questions instead of overwhelming templates when information is incomplete.
4. **Separated Colors & Fonts from Resume Templates:** Enabled changing heading colors, candidate name color, accent colors, and serif/sans/mono fonts via theme settings without altering the selected resume template.
5. **Expanded the AI Chat Interface:** Made the assistant panel wider by default, drag-resizable, expandable, and equipped with an auto-sizing message box.
6. **Added Instant Baseline ATS Scoring:** Added a read-only `0–100` ATS readiness audit that works on the present resume immediately without forcing users to paste a job description first.
7. **Added LinkedIn & GitHub Navigation:** Enabled safe URL normalization, clickable Markdown links in chat, automatic new-tab opening, and persistent action buttons for both saved resume links and specific usernames/URLs.
8. **Named the Chatbot "Rimo" & Added Greetings:** Updated the assistant's name across chat headers and responses, with short friendly `"Hi!"` / `"Bye!"` replies for greetings and farewells.
9. **Fixed Resume Q&A Over-Refusal:** Enabled honest, resume-grounded answers for job-readiness and resume critique questions (such as *"Do you think I will get jobs with this resume?"*) instead of wrongly refusing them as career advice.
10. **Upgraded to Pure LLM Control & AI-First Studio Layout:** Removed pre-LLM rule shortcuts and live regex fallbacks so the LLM handles every live turn directly with improved retry/cooldown resilience; redesigned the studio around **Live PDF Preview + Rimo AI** with an **Edit Manually** toggle, a **"Start with Rimo AI"** prompt bar on the resumes dashboard, and multi-edit batching.
11. **Added Exact Change Diffs Before Approval:** Upgraded both individual proposal cards and the **Accept All** bar to explicitly display `+ Added`, `Before → After`, and `Removed` changes for every pending edit so you always know exactly what will change before approving.
12. **Upgraded Live Job Listings, India-Only Scope & Vertical List Rendering:** Added live URL expiry checks (`404`/`410`/closed-listing filtering), strict India-only location filtering (allowing US and global companies' Indian offices such as Bengaluru, Hyderabad, Pune, Mumbai, Delhi NCR, and Chennai while excluding US and other non-India locations), India-scoped portal links (`LinkedIn India`, `Indeed India`, `Naukri`, `Glassdoor India`, `Foundit`, `Wellfound India`, `Internshala`), free public live job board aggregation when `SERPAPI_API_KEY` is blank, and automatic conversion of any Markdown pipe tables into clean vertical numbered lists (`normalizeTablesToLists`).
13. **Added Section Add/Remove, Swapping, Rearranging, Moves & Sub-Bullet Additions:** Added `manage_resume_section` (to add standard or custom sections such as Certifications, Publications, Volunteer, or Hackathons, remove entire sections cleanly with or without saying the literal word `"section"`, and hide/show sections in the PDF), `move_resume_content` (including `swap` between two sections, `up`/`down` shifting, explicit `newSectionOrder` rearrangement, and cross-section entry/bullet moves), `swapSections` mutator support, sticky `isInternshipEntry` classification between Work Experience and Internships, fuzzy target matching, and non-destructive sub-bullet/sub-item appending (`addBullets`, `addItems`, `addDetails`, `operation: "add"` with `targetId`).
14. **Fixed Stale-Query Bleed, Added Next-Day Date Dividers & Live Typing Suggestions:** Prevented failed/errored turns from leaving orphaned `user` prompts in DB history (`ai-assistant.service.ts`) or UI optimistic state (`AiAssistantPanel.tsx`), isolated pure greetings and switched-topic turns strictly to the latest user message (Rule 16), added automatic calendar date dividers (`Today · ...`, `Yesterday · ...`) when continuing a chat on a new day, and added personalized live suggestions while typing (`chat-suggestions.ts`).
15. **Section-Labeled Original Content vs. Changed Content Diff Cards:** Upgraded `ProposalPreviewCard.tsx` and `proposal-format.ts` (`formatProposalSectionLabel`, `formatProposalBoxContent`) so both **Original Content** and **Changed Content** panels explicitly display the target section name badge (resolving custom section titles such as `Hackathons` instead of `customSections`), numbered human-readable section order lists (`1. Professional Summary`, `2. Projects`, ...), and explicit `— (Section removed)` indicators on whole-section deletions.

---

## 4. Verification Summary

- Prior baseline verification before the latest updates passed `28/28` backend and `9/9` frontend automated tests plus live Groq LLM end-to-end checks.
- Extended test coverage for URL liveness filtering, strict India-only location scoping, table-to-list normalization, `sectionOrder` swaps/rearrangements, whole-section deletions, `addBullets`/`addItems`, `move_resume_content`, orphan-turn isolation, next-day date formatting, section-labeled Original/Changed previews, and live typing suggestions is included in `job-search.test.ts`, `chat-markdown.test.ts`, `chat-suggestions.test.ts`, `proposal-format.test.ts`, `ai-assistant.schemas.test.ts`, `ai-assistant.tools.test.ts`, and `ai-assistant.api.test.ts` (run `npm run typecheck` and Vitest in `gethired-agent` to verify locally).
