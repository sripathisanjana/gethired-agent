# How Rimo Works — AI Resume Agent Guide

Welcome to the simple, easy-to-read guide for **Rimo**, the AI Resume Agent built into **GetHired Resume Studio**.

---

## 1. What We Used to Build Rimo

Rimo is powered by a combination of modern AI, web, and document technologies working together behind the scenes:

- **AI Brain (Language Models):** Supports **Groq**, **Google Gemini**, and **OpenAI**. If one AI model becomes busy or hits a rate limit, Rimo automatically switches to another available model so your chat keeps moving smoothly.
- **AI Agent Toolkit (Vercel AI SDK):** Allows Rimo to do more than just reply with text—it can actually *think in steps*, inspect your resume, check scores, validate links, and prepare structured edits.
- **Safety & Input Checks (Zod):** Makes sure every edit Rimo suggests only updates real resume fields, valid colors/fonts, and approved templates.
- **Live Streaming Chat:** Streams Rimo's answers word-by-word as it thinks, showing live status updates (such as calculating your ATS score or preparing an edit).
- **Database & Version History (PostgreSQL):** Safely stores your resume, conversation history, pending edit suggestions, and past restore points.
- **Live PDF Engine:** Automatically turns your updated resume into a sharp, downloadable A4 PDF preview the moment you approve an edit.

---

## 2. How Rimo Works — Visual Flowchart

```mermaid
flowchart TD
    Start(["1. You type a message to Rimo"]) --> Auth["2. Security check: verify your account and resume"]
    Auth --> Context["3. Give Rimo your current resume, recent chat history, and rules"]
    Context --> Think{"4. Rimo decides what your request needs"}

    Think -->|"Simple greeting, bye, resume question, or missing info"| Chat["Replies directly in plain English or asks 3-4 short questions"]

    Think -->|"Check resume score or compare with a job description"| Score["Reads your resume and calculates ATS score or keyword match"]
    Score --> Think

    Think -->|"Take me to LinkedIn or GitHub"| Profile["Finds the saved link or username, opens a new tab, and adds a button in chat"]

    Think -->|"Edit text, add skills, change colors/fonts, or switch template"| Stage["Prepares a preview card showing the exact Before and After changes"]
    Stage --> Review{"5. You review the exact changes"}

    Think -.->|"Can AI save changes directly by itself?"| Blocked["Blocked automatically — AI is never allowed to overwrite your resume"]

    Review -->|"Click Decline"| Cancel["Suggestion is dismissed — your resume stays untouched"]
    Review -->|"Click Accept & Apply or Accept All"| Save["6. Saves a backup snapshot, updates your resume, and refreshes the PDF"]
```

---

## 3. Step-by-Step: What Happens Behind the Scenes

### Stage 1 — Checking Who You Are & Gathering Facts
When you send a message, the system first confirms that you are logged in and own the resume on screen. Next, it bundles together:
- **Rimo's Instructions:** Clear rules telling Rimo to stay honest, never make up fake jobs/metrics/skills, ask short direct questions if details are missing, keep unrelated existing skills safe, answer resume/job questions honestly, and keep greetings short.
- **Your Current Resume:** So Rimo sees your exact summary, skills, experience, projects, education, colors, fonts, and template before replying.
- **Recent Chat Messages:** The last few messages so Rimo remembers what you were just discussing.

### Stage 2 — Rimo Thinks & Uses Built-in Tools
Unlike a basic chatbot that only guesses text, Rimo works as an **AI Agent** that can run multiple actions in one turn before answering you:
- **When you ask a question** (*"Hello"*, *"Do you think I will get jobs with this resume?"*, *"Bye"*): Rimo responds naturally, or checks your ATS score first and gives an honest evaluation based on your real resume.
- **When facts are missing** (for example, asking to add a job without dates or responsibilities): Rimo asks only 3–4 short, focused questions instead of guessing.
- **When you ask for a LinkedIn or GitHub profile:** Rimo checks the link safely (allowing only genuine LinkedIn/GitHub URLs), opens the profile in a new browser tab, and leaves a clickable button in chat.
- **When you ask for changes:** Rimo drafts a structured change card instead of editing your resume directly. Even if an AI model ever tried to save a change directly on its own, the system blocks it automatically.

### Stage 3 — Handling Busy AI Servers Smoothly
If an AI model is temporarily busy or reaches a short per-minute limit before replying, Rimo automatically waits briefly and switches to a backup model so you still get your answer without falling back to fake canned responses.

### Stage 4 — You Review & Approve Exact Changes
Nothing touches your saved resume until **you** approve it:
1. Every suggestion card shows a clear **Exact Changes** summary (what was added, removed, or changed from **Before → After**) alongside side-by-side **Original Content** and **Changed Content** panels, each tagged with the exact target section name (for example `Work Experience`, `Projects`, `Hackathons`, or `Section Order`).
2. If Rimo prepares multiple updates at once (such as updating your Summary, Skills, and Experience together), you see a clear **numbered checklist** of every exact change right next to the **Accept All** button—or you can **Accept** / **Decline** items individually.
3. If you manually edited your resume while a suggestion was waiting, Rimo warns you about the conflict instead of accidentally overwriting your newer work.
4. Once you click **Accept**, the system automatically saves a restore point in **Versions**, applies the change, and updates your **Live A4 PDF Preview** immediately.

---

## 4. Quick Summary of What Rimo Can Do

| Feature | What Rimo Does | Changes Saved Automatically? |
| :--- | :--- | :--- |
| **Greetings & Farewells** | Replies warmly and briefly as Rimo (`Hi!` / `Bye!`). | No |
| **Resume & Job Q&A** | Evaluates strengths, weaknesses, and job readiness using your real resume. | No |
| **Baseline ATS Score** | Scores your resume from `0–100` across 8 experience-weighted sections (`Contact`, `Summary`, `Education`, `Skills`, `Projects`, `Internship`, `Work`, `Certificates`) without needing a job description. | No |
| **Job Description Matching** | Highlights matching keywords and lists missing ones for you to review manually. | No |
| **Live Job Search (India Only)** | Searches live, URL-checked job openings **in India only** (including US/global companies hiring in Indian cities), renders clean vertical lists instead of tables, rejects non-India queries, and links active India portals (`LinkedIn`, `Indeed India`, `Naukri`, `Glassdoor India`, `Foundit`). | No |
| **Role Suggestions & Job Openings (India)** | Analyzes your uploaded or built resume to suggest best-fit roles, fetch verified live India openings, and surface direct India job-board search links. | No |
| **LinkedIn & GitHub Navigation** | Opens your saved profile or a requested user's profile in a new tab. | No |
| **Resume Edits, Sections, Swaps, Moves & Sub-Bullets** | Stages adding or removing entire built-in or custom sections (`manage_resume_section`, with or without saying `"section"`), swapping or rearranging sections (`Swap Projects and Work Experience`, `Rearrange sections...`, `Move X up/down`), moving entries/bullets across sections (`move_resume_content`), adding sub-bullets under existing items without overwriting, plus summary, skills, experience, project, template, color, and font updates in section-tagged **Original Content** vs. **Changed Content** cards. | **Only after you click Accept** |
| **Version Safety & Rollback** | Saves an undo snapshot before every approved edit so you can restore anytime. | **Protected** |
