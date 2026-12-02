import http from "node:http";
import { Duplex } from "node:stream";
import type { Express } from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureDatabase } from "@/db/ensure-schema";
import { closeDatabase } from "@/db";
import { app } from "@/app";

class MockHttpSocket extends Duplex {
  remoteAddress = "127.0.0.1";
  encrypted = false;
  chunks: Buffer[] = [];
  private bodyQueue: Buffer[];

  constructor(body?: Buffer) {
    super();
    this.bodyQueue = body ? [body] : [];
  }

  _read() {
    while (this.bodyQueue.length > 0) {
      const next = this.bodyQueue.shift()!;
      if (!this.push(next)) return;
    }
    this.push(null);
  }

  _write(chunk: any, encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
    callback();
  }

  setTimeout() {
    return this;
  }

  setNoDelay() {
    return this;
  }

  setKeepAlive() {
    return this;
  }
}

async function dispatchRequest(
  expressApp: Express,
  urlPath: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Buffer | FormData;
  } = {}
): Promise<{
  status: number;
  headers: Record<string, string>;
  text: string;
  json: any;
}> {
  const method = (init.method || "GET").toUpperCase();
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(init.headers || {})) {
    headers[k.toLowerCase()] = v;
  }

  let bodyBuf: Buffer | undefined;
  if (init.body instanceof FormData) {
    const reqInit = new Request("http://127.0.0.1" + urlPath, {
      method: "POST",
      body: init.body,
    });
    const ct = reqInit.headers.get("content-type");
    if (ct) headers["content-type"] = ct;
    bodyBuf = Buffer.from(await reqInit.arrayBuffer());
    headers["content-length"] = String(bodyBuf.byteLength);
  } else if (typeof init.body === "string") {
    bodyBuf = Buffer.from(init.body, "utf8");
    if (!headers["content-type"]) headers["content-type"] = "application/json";
    headers["content-length"] = String(bodyBuf.byteLength);
  } else if (Buffer.isBuffer(init.body)) {
    bodyBuf = init.body;
    headers["content-length"] = String(bodyBuf.byteLength);
  }

  const reqSocket = new MockHttpSocket();
  const req = new http.IncomingMessage(reqSocket as any);
  req.method = method;
  req.url = urlPath;
  req.headers = headers;
  req.complete = true;
  if (bodyBuf && bodyBuf.byteLength > 0) {
    req.push(bodyBuf);
  }
  req.push(null);

  const res = new http.ServerResponse(req);
  const bodyChunks: Buffer[] = [];
  const noopSocket = new MockHttpSocket();
  res.assignSocket(noopSocket as any);

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  res.write = ((chunk: any, encoding?: any, cb?: any) => {
    if (chunk) {
      const enc = typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8";
      bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), enc));
    }
    return origWrite(chunk, encoding, cb);
  }) as typeof res.write;

  return await new Promise((resolve, reject) => {
    let settled = false;
    const finishResponse = () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(bodyChunks).toString("utf8");
      const rawHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.getHeaders())) {
        rawHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
      }
      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = { raw: text };
      }
      resolve({
        status: res.statusCode,
        headers: rawHeaders,
        text,
        json,
      });
    };

    res.end = ((chunk?: any, encoding?: any, cb?: any) => {
      if (chunk && typeof chunk !== "function") {
        const enc = typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8";
        bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), enc));
      }
      const result = origEnd(chunk, encoding, cb);
      queueMicrotask(finishResponse);
      return result;
    }) as typeof res.end;

    res.on("finish", finishResponse);
    res.on("error", reject);

    try {
      expressApp(req as any, res as any);
    } catch (err) {
      reject(err);
    }
  });
}

function buildMinimalPdfBuffer(text: string): Buffer {
  const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const streamContent = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, "utf8")} >>\nstream\n${streamContent}endstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

function parseSseFrames(raw: string): Array<{ event: string; data: unknown }> {
  const frames: Array<{ event: string; data: unknown }> = [];
  const blocks = raw.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    const payloadStr = dataLines.join("\n");
    try {
      frames.push({ event, data: JSON.parse(payloadStr) });
    } catch {
      frames.push({ event, data: payloadStr });
    }
  }
  return frames;
}

describe("AI Resume Agent Backend Integration (PGlite)", () => {
  let aliceToken = "";
  let aliceRefreshToken = "";
  let bobToken = "";
  let resumeId = "";

  beforeAll(async () => {
    await ensureDatabase();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  async function apiJson(
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string | Buffer | FormData } = {},
    token?: string
  ) {
    const headers: Record<string, string> = { ...(init.headers || {}) };
    if (token) headers.authorization = `Bearer ${token}`;
    return dispatchRequest(app, path, { ...init, headers });
  }

  it("rejects unauthenticated requests to protected resume and AI endpoints", async () => {
    const r1 = await apiJson("/api/resumes");
    expect(r1.status).toBe(401);

    const r2 = await apiJson("/api/resumes/00000000-0000-4000-8000-000000000001/ai/chat", {
      method: "POST",
      body: JSON.stringify({ message: "Add Python" }),
    });
    expect(r2.status).toBe(401);
  });

  it("authenticates Alice and Bob, rotates refresh tokens, and detects reuse", async () => {
    const aliceSignup = await apiJson("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        fullName: "Alice Candidate",
        email: "alice@example.com",
        password: "Password123!",
        confirmPassword: "Password123!",
      }),
    });
    expect(aliceSignup.status).toBe(201);
    aliceToken = aliceSignup.json.accessToken;
    aliceRefreshToken = aliceSignup.json.refreshToken;

    const bobSignup = await apiJson("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        fullName: "Bob Intruder",
        email: "bob@example.com",
        password: "Password123!",
        confirmPassword: "Password123!",
      }),
    });
    expect(bobSignup.status).toBe(201);
    bobToken = bobSignup.json.accessToken;

    // Valid token rotation
    const rotated = await apiJson("/api/auth/refresh", {
      method: "POST",
      body: JSON.stringify({ refreshToken: aliceRefreshToken }),
    });
    expect(rotated.status).toBe(200);
    expect(rotated.json.accessToken).toBeTruthy();
    expect(rotated.json.refreshToken).not.toBe(aliceRefreshToken);
    const oldRefresh = aliceRefreshToken;
    aliceToken = rotated.json.accessToken;
    aliceRefreshToken = rotated.json.refreshToken;

    // Reusing old refresh token must fail
    const replay = await apiJson("/api/auth/refresh", {
      method: "POST",
      body: JSON.stringify({ refreshToken: oldRefresh }),
    });
    expect(replay.status).toBe(401);

    // Re-login after replay revoked session
    const relogin = await apiJson("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "alice@example.com", password: "Password123!" }),
    });
    expect(relogin.status).toBe(200);
    aliceToken = relogin.json.accessToken;
    aliceRefreshToken = relogin.json.refreshToken;
  });

  it("creates a sample resume for Alice and enforces strict ownership against Bob", async () => {
    const created = await apiJson(
      "/api/resumes",
      {
        method: "POST",
        body: JSON.stringify({
          name: "Backend Engineering Resume",
          targetRole: "Backend Developer",
          template: "modern",
          seedSample: true,
        }),
      },
      aliceToken
    );
    expect(created.status).toBe(201);
    resumeId = created.json.resume.id;
    expect(created.json.builder.experience.length).toBeGreaterThan(0);
    expect(created.json.builder.projects.length).toBe(2);

    // Bob cannot read, chat, propose, or restore Alice's resume
    const bobGet = await apiJson(`/api/resumes/${resumeId}`, {}, bobToken);
    expect(bobGet.status).toBe(404);

    const bobChat = await apiJson(
      `/api/resumes/${resumeId}/ai/chat`,
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ message: "Add Python to my skills" }),
      },
      bobToken
    );
    expect(bobChat.status).toBe(404);

    const bobVersions = await apiJson(`/api/resumes/${resumeId}/versions`, {}, bobToken);
    expect(bobVersions.status).toBe(404);
  });

  it("streams SSE chat deltas and stages a skill-addition proposal without auto-applying", async () => {
    const sseRes = await dispatchRequest(app, `/api/resumes/${resumeId}/ai/chat`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${aliceToken}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({ message: "Add Python and TypeScript to my skills." }),
    });

    expect(sseRes.status).toBe(200);
    expect(sseRes.headers["content-type"]).toContain("text/event-stream");
    const frames = parseSseFrames(sseRes.text);

    const meta = frames.find((f) => f.event === "meta");
    const proposalFrame = frames.find((f) => f.event === "proposal");
    const doneFrame = frames.find((f) => f.event === "done");
    const deltas = frames.filter((f) => f.event === "text-delta");

    expect(meta).toBeTruthy();
    expect(deltas.length).toBeGreaterThan(0);
    expect(proposalFrame).toBeTruthy();
    expect(doneFrame).toBeTruthy();

    const proposal = proposalFrame!.data as any;
    expect(proposal.section).toBe("skills");
    expect(proposal.operation).toBe("add");
    expect(proposal.status).toBe("pending");
    expect(JSON.stringify(proposal.proposedContent)).toContain("Python");
    expect(JSON.stringify(proposal.proposedContent)).toContain("TypeScript");

    // Resume in DB must NOT be mutated until approved
    const beforeApply = await apiJson(`/api/resumes/${resumeId}`, {}, aliceToken);
    const skillNamesBefore = beforeApply.json.builder.skills.flatMap((g: any) => g.skills);
    expect(skillNamesBefore).not.toContain("Python");
    expect(skillNamesBefore).not.toContain("TypeScript");

    // Chat history persisted
    const history = await apiJson(`/api/resumes/${resumeId}/ai/chat`, {}, aliceToken);
    expect(history.status).toBe(200);
    expect(history.json.messages.length).toBe(2);
    expect(history.json.proposals.length).toBe(1);

    // Apply proposal -> updates resume + creates version 2
    const applied = await apiJson(
      `/api/resumes/${resumeId}/ai/proposals/${proposal.proposalId}/apply`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(applied.status).toBe(200);
    expect(applied.json.success).toBe(true);
    expect(applied.json.proposal.status).toBe("applied");
    const skillNamesAfter = applied.json.resume.skills.flatMap((g: any) => g.skills);
    expect(skillNamesAfter).toContain("Python");
    expect(skillNamesAfter).toContain("TypeScript");
    expect(applied.json.version.versionNumber).toBe(2);
  });

  it("supports reject workflow cleanly without mutating the resume or adding versions", async () => {
    const templateChat = await apiJson(
      `/api/resumes/${resumeId}/ai/chat`,
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ message: "Change my resume template to rezi-compact" }),
      },
      aliceToken
    );
    expect(templateChat.status).toBe(200);
    const proposal = templateChat.json.proposals[0];
    expect(proposal.section).toBe("template");

    const rejected = await apiJson(
      `/api/resumes/${resumeId}/ai/proposals/${proposal.proposalId}/reject`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(rejected.status).toBe(200);
    expect(rejected.json.proposal.status).toBe("rejected");

    const current = await apiJson(`/api/resumes/${resumeId}`, {}, aliceToken);
    expect(current.json.builder.templateId).toBe("modern");

    const versions = await apiJson(`/api/resumes/${resumeId}/versions`, {}, aliceToken);
    expect(versions.json.versions.length).toBe(2);
  });

  it("analyzes job descriptions without fabricating unpossessed skills and improves experience bullets", async () => {
    const jdRes = await apiJson(
      `/api/resumes/${resumeId}/ai/tailor`,
      {
        method: "POST",
        body: JSON.stringify({
          targetRole: "Backend Developer",
          jobDescription:
            "We are hiring a Backend Developer proficient in Python, TypeScript, Node.js, PostgreSQL, Kubernetes, GraphQL, and Rust to build low-latency APIs and distributed services.",
        }),
      },
      aliceToken
    );
    expect(jdRes.status).toBe(200);
    const analysis = jdRes.json.analysis;
    expect(analysis.matchedKeywords.join(",").toLowerCase()).toContain("python");
    expect(analysis.matchedKeywords.join(",").toLowerCase()).toContain("postgresql");
    expect(analysis.missingKeywords.join(",").toLowerCase()).toContain("kubernetes");
    expect(analysis.missingKeywords.join(",").toLowerCase()).toContain("rust");

    // Ensure missing skills were NOT injected into Alice's resume
    const afterTailor = await apiJson(`/api/resumes/${resumeId}`, {}, aliceToken);
    const currentSkills = afterTailor.json.builder.skills.flatMap((g: any) => g.skills).join(",");
    expect(currentSkills).not.toContain("Kubernetes");
    expect(currentSkills).not.toContain("Rust");

    // Improve work experience description via AI chat and apply
    const expChat = await apiJson(
      `/api/resumes/${resumeId}/ai/chat`,
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ message: "Improve my work experience descriptions." }),
      },
      aliceToken
    );
    expect(expChat.status).toBe(200);
    const expProposal = expChat.json.proposals[0];
    expect(expProposal.section).toBe("experience");
    expect(expProposal.operation).toBe("update");
    expect(JSON.stringify(expProposal.proposedContent)).toContain("Spearheaded");

    const applyExp = await apiJson(
      `/api/resumes/${resumeId}/ai/proposals/${expProposal.proposalId}/apply`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(applyExp.status).toBe(200);
    expect(applyExp.json.resume.experience[0].description).toContain("Spearheaded");
  });

  it("removes outdated project via proposal and restores an earlier resume version cleanly", async () => {
    const removeProjChat = await apiJson(
      `/api/resumes/${resumeId}/ai/chat`,
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ message: "Remove an outdated project" }),
      },
      aliceToken
    );
    expect(removeProjChat.status).toBe(200);
    const remProposal = removeProjChat.json.proposals[0];
    expect(remProposal.section).toBe("projects");
    expect(remProposal.operation).toBe("remove");

    const appliedRemove = await apiJson(
      `/api/resumes/${resumeId}/ai/proposals/${remProposal.proposalId}/apply`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(appliedRemove.status).toBe(200);
    expect(appliedRemove.json.resume.projects.length).toBe(1);

    // List versions and restore Version 1 (Original resume)
    const versionsRes = await apiJson(`/api/resumes/${resumeId}/versions`, {}, aliceToken);
    expect(versionsRes.status).toBe(200);
    const originalVersion = versionsRes.json.versions.find((v: any) => v.versionNumber === 1);
    expect(originalVersion).toBeTruthy();

    const restored = await apiJson(
      `/api/resumes/${resumeId}/versions/${originalVersion.id}/restore`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(restored.status).toBe(200);
    expect(restored.json.success).toBe(true);
    expect(restored.json.resume.projects.length).toBe(2);
    const restoredSkills = restored.json.resume.skills.flatMap((g: any) => g.skills);
    expect(restoredSkills).not.toContain("Python");

    // Clear AI conversation history
    const cleared = await apiJson(`/api/resumes/${resumeId}/ai/chat`, { method: "DELETE" }, aliceToken);
    expect(cleared.status).toBe(200);
    expect(cleared.json.cleared).toBe(true);
    const emptyHist = await apiJson(`/api/resumes/${resumeId}/ai/chat`, {}, aliceToken);
    expect(emptyHist.json.messages).toEqual([]);
  });

  it("preserves existing skills when operation='update' adds frontend skills without deleting backend skills", async () => {
    // Baseline sample resume starts with JavaScript, React, Node.js, PostgreSQL
    const propRes = await apiJson(
      `/api/resumes/${resumeId}/ai/proposals`,
      {
        method: "POST",
        body: JSON.stringify({
          section: "skills",
          operation: "update",
          proposedData: { skills: ["HTML", "CSS", "JavaScript", "React", "Next.js", "Tailwind CSS"] },
          explanation: "Update frontend skills while preserving existing backend and database skills.",
        }),
      },
      aliceToken
    );
    expect(propRes.status).toBe(201);
    const previewProposed = propRes.json.proposal.proposedContent as string[];
    expect(previewProposed).toContain("Node.js");
    expect(previewProposed).toContain("PostgreSQL");
    expect(previewProposed).toContain("HTML");
    expect(previewProposed).toContain("Tailwind CSS");

    const applied = await apiJson(
      `/api/resumes/${resumeId}/ai/proposals/${propRes.json.proposal.proposalId}/apply`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(applied.status).toBe(200);
    const flatAfter = applied.json.resume.skills.flatMap((g: any) => g.skills);
    expect(flatAfter).toContain("Node.js");
    expect(flatAfter).toContain("PostgreSQL");
    expect(flatAfter).toContain("HTML");
    expect(flatAfter).toContain("Next.js");
    expect(flatAfter).toContain("Tailwind CSS");
  });

  it("parses uploaded PDF resumes and rejects unsupported upload formats", async () => {
    const pdfBuf = buildMinimalPdfBuffer("Jordan Taylor - Senior Node.js & PostgreSQL Engineer");
    const form = new FormData();
    form.append("file", new File([new Uint8Array(pdfBuf)], "jordan-resume.pdf", { type: "application/pdf" }));

    const uploaded = await apiJson(
      "/api/resumes/upload",
      {
        method: "POST",
        body: form,
      },
      aliceToken
    );
    expect(uploaded.status).toBe(201);
    expect(uploaded.json.extractedCharacterCount).toBeGreaterThan(10);
    expect(uploaded.json.builder.personal.fullName).toContain("Jordan Taylor");
    expect(uploaded.json.builder.sourceType).toBe("uploaded");
    expect(uploaded.json.builder.personal.jobTitle).toContain("Node.js");
    const uploadedSkills = uploaded.json.builder.skills.flatMap((g: any) => g.skills);
    expect(uploadedSkills).toContain("Node.js");
    expect(uploadedSkills).toContain("PostgreSQL");

    const jobSugRes = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({
          resumeId: uploaded.json.resume.id,
          message: "Based on the resume I uploaded, suggest roles and show job openings",
        }),
      },
      aliceToken
    );
    expect(jobSugRes.status).toBe(200);
    expect(jobSugRes.json.jobSuggestions).toBeTruthy();
    expect(jobSugRes.json.jobSuggestions.resumeSource).toBe("uploaded");
    expect(jobSugRes.json.jobSuggestions.uploadedFileName).toBe("jordan-resume.pdf");
    expect(jobSugRes.json.jobSuggestions.suggestedRoles[0].roleTitle).toMatch(/Backend/i);
    expect(jobSugRes.json.jobSuggestions.portalSearchLinks.length).toBeGreaterThan(0);

    const badForm = new FormData();
    badForm.append(
      "file",
      new File([new Uint8Array(Buffer.from("not-valid"))], "malware.exe", { type: "application/octet-stream" })
    );
    const badRes = await apiJson(
      "/api/resumes/upload",
      {
        method: "POST",
        body: badForm,
      },
      aliceToken
    );
    expect(badRes.status).toBe(400);
  });

  it("enforces AI endpoint rate limits cleanly with HTTP 429", async () => {
    const prevRateFlag = process.env.ENABLE_RATE_LIMIT_IN_TEST;
    const prevMax = process.env.RATE_LIMIT_AI_MAX;
    process.env.ENABLE_RATE_LIMIT_IN_TEST = "true";
    process.env.RATE_LIMIT_AI_MAX = "2";
    vi.resetModules();

    try {
      const { aiRateLimit } = await import("@/middlewares/rate-limit");
      const express = (await import("express")).default;
      const miniApp = express();
      miniApp.set("trust proxy", 1);
      miniApp.use(express.json());
      miniApp.post("/limited", aiRateLimit, (_req, res) => res.json({ ok: true }));

      const r1 = await dispatchRequest(miniApp, "/limited", { method: "POST" });
      const r2 = await dispatchRequest(miniApp, "/limited", { method: "POST" });
      const r3 = await dispatchRequest(miniApp, "/limited", { method: "POST" });
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(429);
      expect(r3.json.error).toBe("AI_RATE_LIMIT_EXCEEDED");
    } finally {
      process.env.ENABLE_RATE_LIMIT_IN_TEST = prevRateFlag;
      process.env.RATE_LIMIT_AI_MAX = prevMax;
      vi.resetModules();
    }
  });

  it("supports /api/ai/resume-chat, accept, decline, prevents unauthorized proposal access, and blocks stale overwrites", async () => {
    // 1. Unauthenticated access to /api/ai/resume-chat must fail
    const unauth = await apiJson("/api/ai/resume-chat", {
      method: "POST",
      body: JSON.stringify({ resumeId, message: "Improve summary" }),
    });
    expect(unauth.status).toBe(401);

    // 2. Authenticated POST /api/ai/resume-chat creates a pending proposal without mutating resume
    const chatRes = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({
          resumeId,
          message: "Improve my professional summary",
        }),
      },
      aliceToken
    );
    expect(chatRes.status).toBe(200);
    expect(chatRes.json.proposals.length).toBeGreaterThan(0);
    const firstProposal = chatRes.json.proposals[0];
    expect(firstProposal.status).toBe("pending");

    // 3. Unauthorized user Bob cannot accept or decline Alice's proposal
    const bobAccept = await apiJson(
      `/api/ai/resume-chat/proposals/${firstProposal.proposalId}/accept`,
      { method: "POST", body: JSON.stringify({}) },
      bobToken
    );
    expect(bobAccept.status).toBe(404);

    const bobDecline = await apiJson(
      `/api/ai/resume-chat/proposals/${firstProposal.proposalId}/decline`,
      { method: "POST", body: JSON.stringify({}) },
      bobToken
    );
    expect(bobDecline.status).toBe(404);

    // 4. Create a second resume owned by Alice and verify proposal cannot be cross-applied to wrong resumeId
    const secondResumeRes = await apiJson(
      "/api/resumes",
      {
        method: "POST",
        body: JSON.stringify({ name: "Secondary Resume", seedSample: false }),
      },
      aliceToken
    );
    expect(secondResumeRes.status).toBe(201);
    const secondResumeId = secondResumeRes.json.resume.id;

    const crossResumeAccept = await apiJson(
      `/api/ai/resume-chat/proposals/${firstProposal.proposalId}/accept`,
      { method: "POST", body: JSON.stringify({ resumeId: secondResumeId }) },
      aliceToken
    );
    expect(crossResumeAccept.status).toBe(404);

    // 5. Alice manually modifies resume AFTER proposal was staged -> triggers stale VERSION_CONFLICT (409)
    const manualSkill = await apiJson(
      `/api/resumes/${resumeId}/skills`,
      {
        method: "POST",
        body: JSON.stringify({ name: "Rust", category: "languages" }),
      },
      aliceToken
    );
    expect(manualSkill.status).toBe(201);

    const staleAccept = await apiJson(
      `/api/ai/resume-chat/proposals/${firstProposal.proposalId}/accept`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(staleAccept.status).toBe(409);
    expect(staleAccept.json.error).toBe("VERSION_CONFLICT");

    // 6. Declining the stale proposal works cleanly, then creating a fresh proposal and accepting via /accept succeeds
    const declined = await apiJson(
      `/api/ai/resume-chat/proposals/${firstProposal.proposalId}/decline`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(declined.status).toBe(200);
    expect(declined.json.proposal.status).toBe("rejected");

    const freshChat = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "Improve my professional summary" }),
      },
      aliceToken
    );
    expect(freshChat.status).toBe(200);
    const freshProposalId = freshChat.json.proposals[0].proposalId;

    const accepted = await apiJson(
      `/api/ai/resume-chat/proposals/${freshProposalId}/accept`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(accepted.status).toBe(200);
    expect(accepted.json.success).toBe(true);
    expect(accepted.json.proposal.status).toBe("applied");
    // Ensure manually added skill "Rust" is preserved
    const skillsAfterAccept = accepted.json.resume.skills.flatMap((g: any) => g.skills);
    expect(skillsAfterAccept).toContain("Rust");

    // 7. Nested skills payload (e.g. { skills: { category: "backend", skills: ["GraphQL"] } }) preserves all existing skills
    const nestedProp = await apiJson(
      `/api/resumes/${resumeId}/ai/proposals`,
      {
        method: "POST",
        body: JSON.stringify({
          section: "skills",
          operation: "add",
          proposedData: { skills: { category: "backend", skills: ["GraphQL"] } },
          explanation: "Add GraphQL to backend skills.",
        }),
      },
      aliceToken
    );
    expect(nestedProp.status).toBe(201);
    expect(nestedProp.json.proposal.proposedContent).toContain("GraphQL");
    expect(nestedProp.json.proposal.proposedContent).toContain("Rust");

    // 8. Theme color and font customization via AI works independently of templateId
    const beforeThemeGet = await apiJson(`/api/resumes/${resumeId}`, {}, aliceToken);
    const prevTemplateId = beforeThemeGet.json.builder.templateId;

    const themeChat = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({
          resumeId,
          message: "Change heading color to crimson and change heading font to Times New Roman",
        }),
      },
      aliceToken
    );
    expect(themeChat.status).toBe(200);
    const themeProp = themeChat.json.proposals?.[0];
    expect(themeProp).toBeTruthy();
    expect(themeProp.section).toBe("theme");
    expect(themeProp.proposedContent.headingColor).toBe("#b91c1c");
    expect(themeProp.proposedContent.headingFont).toBe("Times New Roman");

    const acceptedTheme = await apiJson(
      `/api/ai/resume-chat/proposals/${themeProp.proposalId}/accept`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(acceptedTheme.status).toBe(200);
    expect(acceptedTheme.json.resume.templateId).toBe(prevTemplateId);
    expect(acceptedTheme.json.resume.theme.headingColor).toBe("#b91c1c");
    expect(acceptedTheme.json.resume.theme.headingFont).toBe("Times New Roman");

    // 9. Even if operation="replace" is passed for skills with only partial subset, all existing skills remain preserved
    const replaceSkillProp = await apiJson(
      `/api/resumes/${resumeId}/ai/proposals`,
      {
        method: "POST",
        body: JSON.stringify({
          section: "skills",
          operation: "replace",
          proposedData: { skills: ["JavaScript", "Docker"] },
          explanation: "Added Docker to technical skills.",
        }),
      },
      aliceToken
    );
    expect(replaceSkillProp.status).toBe(201);
    expect(replaceSkillProp.json.proposal.operation).toBe("add");
    expect(replaceSkillProp.json.proposal.proposedContent).toContain("Docker");
    expect(replaceSkillProp.json.proposal.proposedContent).toContain("Rust");
    expect(replaceSkillProp.json.proposal.proposedContent).toContain("React");

    const appliedReplaceSkill = await apiJson(
      `/api/ai/resume-chat/proposals/${replaceSkillProp.json.proposal.proposalId}/accept`,
      { method: "POST", body: JSON.stringify({}) },
      aliceToken
    );
    expect(appliedReplaceSkill.status).toBe(200);
    const flatFinalSkills = appliedReplaceSkill.json.resume.skills.flatMap((g: any) => g.skills);
    expect(flatFinalSkills).toContain("Docker");
    expect(flatFinalSkills).toContain("Rust");
    expect(flatFinalSkills).toContain("React");
    expect(flatFinalSkills).toContain("PostgreSQL");

    // 10. Unrelated non-resume questions are refused clearly without staging proposals
    const offTopic = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({
          resumeId,
          message: "What is the weather in Tokyo and give me a pasta recipe?",
        }),
      },
      aliceToken
    );
    expect(offTopic.status).toBe(200);
    expect(offTopic.json.proposals).toEqual([]);
    expect(offTopic.json.message.toLowerCase()).toMatch(/unrelated|can't help|only assist with/);

    // 11. Basic ATS score query returns score and breakdown immediately without demanding a JD
    const beforeAtsResume = await apiJson(`/api/resumes/${resumeId}`, { method: "GET" }, aliceToken);
    expect(beforeAtsResume.status).toBe(200);

    const basicAtsRes = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({
          resumeId,
          message: "Show my basic ATS score of the present resume",
        }),
      },
      aliceToken
    );
    expect(basicAtsRes.status).toBe(200);
    expect(basicAtsRes.json.proposals).toEqual([]);
    expect(basicAtsRes.json.message).toMatch(/\d+\/100/);
    expect(basicAtsRes.json.message).toMatch(/Contact/i);
    expect(basicAtsRes.json.message).toMatch(/Skills/i);
    expect(basicAtsRes.json.message).toMatch(/Certificates/i);
    expect(basicAtsRes.json.message).not.toMatch(/please (?:send|paste|provide) (?:a|the) job description/i);

    const afterAtsResume = await apiJson(`/api/resumes/${resumeId}`, { method: "GET" }, aliceToken);
    expect(afterAtsResume.status).toBe(200);
    expect(afterAtsResume.json.updatedAt).toBe(beforeAtsResume.json.updatedAt);

    // 12. LinkedIn & GitHub profile navigation returns direct navigation action and SSE navigation frame
    const ownLinkedin = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({
          resumeId,
          message: "Take me to my LinkedIn profile",
        }),
      },
      aliceToken
    );
    expect(ownLinkedin.status).toBe(200);
    expect(ownLinkedin.json.proposals).toEqual([]);
    expect(ownLinkedin.json.actions?.length).toBeGreaterThanOrEqual(1);
    expect(ownLinkedin.json.actions[0].platform).toBe("linkedin");
    expect(ownLinkedin.json.actions[0].url).toMatch(/^https:\/\/.*linkedin\.com\//i);

    const specificGithubSse = await apiJson(
      `/api/resumes/${resumeId}/ai/chat`,
      {
        method: "POST",
        headers: { accept: "text/event-stream" },
        body: JSON.stringify({
          message: "Take me to torvalds github profile",
        }),
      },
      aliceToken
    );
    expect(specificGithubSse.status).toBe(200);
    const navFrames = parseSseFrames(specificGithubSse.text);
    const navEv = navFrames.find((f) => f.event === "navigation")?.data as any;
    expect(navEv).toMatchObject({
      type: "open_url",
      platform: "github",
      url: "https://github.com/torvalds",
    });
    const doneEv = navFrames.find((f) => f.event === "done")?.data as any;
    expect(doneEv?.actions?.[0]).toMatchObject({
      type: "open_url",
      platform: "github",
      url: "https://github.com/torvalds",
    });

    // Reloading conversation history preserves saved navigation actions
    const historyReload = await apiJson(
      `/api/ai/resume-chat?resumeId=${resumeId}`,
      { method: "GET" },
      aliceToken
    );
    expect(historyReload.status).toBe(200);
    const lastAssistant = [...(historyReload.json.messages || [])]
      .reverse()
      .find((m: any) => m.role === "assistant");
    expect(lastAssistant?.actions?.[0]?.url).toBe("https://github.com/torvalds");

    // 13. Greetings and farewells reply briefly as Rimo (Hi/Bye) without dumping resume sections
    const greetHi = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "Hello" }),
      },
      aliceToken
    );
    expect(greetHi.status).toBe(200);
    expect(greetHi.json.proposals).toEqual([]);
    expect(greetHi.json.message).toMatch(/\bhi!/i);
    expect(greetHi.json.message).toContain("Rimo");
    expect(greetHi.json.message).not.toMatch(/Here is what I currently see/i);

    const sayBye = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "Bye" }),
      },
      aliceToken
    );
    expect(sayBye.status).toBe(200);
    expect(sayBye.json.proposals).toEqual([]);
    expect(sayBye.json.message).toMatch(/\bbye!/i);
    expect(sayBye.json.message).toContain("Rimo");

    // 14. /api/jobs & /jobs require auth, validate query, and return friendly responses without crashing
    const jobsUnauth = await apiJson("/api/jobs?role=Python%20Developer&location=Hyderabad");
    expect(jobsUnauth.status).toBe(401);

    const jobsMissingParams = await apiJson("/api/jobs?role=Python%20Developer", {}, aliceToken);
    expect(jobsMissingParams.status).toBe(400);

    const jobsDirectAlias = await apiJson("/jobs?role=Python%20Developer&location=anywhere", {}, aliceToken);
    expect(jobsDirectAlias.status).toBe(200);
    expect(jobsDirectAlias.json.location).toBe("India");
    expect(Array.isArray(jobsDirectAlias.json.jobs)).toBe(true);

    // 15. Agent asks for city when missing location, then searches across India on 'anywhere'
    const askCity = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "show me Python developer jobs" }),
      },
      aliceToken
    );
    expect(askCity.status).toBe(200);
    expect(askCity.json.message).toMatch(/Which city should I search in\?/i);

    const replyAnywhere = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({
          resumeId,
          conversationId: askCity.json.conversationId,
          message: "anywhere",
        }),
      },
      aliceToken
    );
    expect(replyAnywhere.status).toBe(200);
    expect(replyAnywhere.json.jobSearch?.location).toBe("India");
    expect(replyAnywhere.json.jobSearch?.role).toMatch(/Python developer/i);

    // 16. Rimo stages and applies section reordering via chat ("Move Projects above Work Experience")
    const moveSectionChat = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "Move Projects above Work Experience" }),
      },
      aliceToken
    );
    expect(moveSectionChat.status).toBe(200);
    expect(moveSectionChat.json.proposals?.length).toBe(1);
    expect(moveSectionChat.json.proposals[0].section).toBe("sectionOrder");

    const appliedMove = await apiJson(
      `/api/ai/proposals/${moveSectionChat.json.proposals[0].proposalId}/apply`,
      {
        method: "POST",
        body: JSON.stringify({ force: true }),
      },
      aliceToken
    );
    expect(appliedMove.status).toBe(200);
    const updatedOrder = appliedMove.json.resume?.sectionOrder as string[];
    expect(updatedOrder.indexOf("projects")).toBeGreaterThan(-1);
    expect(updatedOrder.indexOf("projects")).toBeLessThan(updatedOrder.indexOf("experience"));

    // 17. Job endpoints and chat enforce India-only locations (rejecting US/foreign locations)
    const usJobsRes = await apiJson("/jobs?role=Software%20Engineer&location=New%20York", {}, aliceToken);
    expect(usJobsRes.status).toBe(200);
    expect(usJobsRes.json.error).toBe("LOCATION_NOT_SUPPORTED");
    expect(usJobsRes.json.jobs).toEqual([]);
    expect(usJobsRes.json.message).toMatch(/located in india/i);

    const usChatRes = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "Show me Python developer jobs in USA" }),
      },
      aliceToken
    );
    expect(usChatRes.status).toBe(200);
    expect(usChatRes.json.jobSearch?.error).toBe("LOCATION_NOT_SUPPORTED");
    expect(usChatRes.json.jobSearch?.jobs).toEqual([]);
    expect(usChatRes.json.message).toMatch(/located in india/i);

    // 18. Agent adds and removes whole sections ("Add a Hackathons section" / "Remove Hackathons section")
    const addSecChat = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "Add a Hackathons section" }),
      },
      aliceToken
    );
    expect(addSecChat.status).toBe(200);
    expect(addSecChat.json.proposals?.length).toBe(1);

    const appliedAddSec = await apiJson(
      `/api/ai/proposals/${addSecChat.json.proposals[0].proposalId}/apply`,
      {
        method: "POST",
        body: JSON.stringify({ force: true }),
      },
      aliceToken
    );
    expect(appliedAddSec.status).toBe(200);
    expect(appliedAddSec.json.resume?.customSections?.some((c: any) => c.title === "Hackathons")).toBe(true);

    const rmSecChat = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "Remove Hackathons section" }),
      },
      aliceToken
    );
    expect(rmSecChat.status).toBe(200);
    expect(rmSecChat.json.proposals?.length).toBe(1);

    const appliedRmSec = await apiJson(
      `/api/ai/proposals/${rmSecChat.json.proposals[0].proposalId}/apply`,
      {
        method: "POST",
        body: JSON.stringify({ force: true }),
      },
      aliceToken
    );
    expect(appliedRmSec.status).toBe(200);
    expect(appliedRmSec.json.resume?.customSections?.some((c: any) => c.title === "Hackathons")).toBe(false);

    // 19. Agent handles swapping and rearranging sections across natural phrasings
    const beforeSwapResume = appliedRmSec.json.resume;
    const beforeProjIdx = (beforeSwapResume.sectionOrder as string[]).indexOf("projects");
    const beforeExpIdx = (beforeSwapResume.sectionOrder as string[]).indexOf("experience");

    const swapChat = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "Swap Projects and Work Experience" }),
      },
      aliceToken
    );
    expect(swapChat.status).toBe(200);
    expect(swapChat.json.proposals?.length).toBe(1);
    expect(swapChat.json.proposals[0].section).toBe("sectionOrder");

    const appliedSwap = await apiJson(
      `/api/ai/proposals/${swapChat.json.proposals[0].proposalId}/apply`,
      {
        method: "POST",
        body: JSON.stringify({ force: true }),
      },
      aliceToken
    );
    expect(appliedSwap.status).toBe(200);
    const swappedOrder = appliedSwap.json.resume?.sectionOrder as string[];
    expect(swappedOrder.indexOf("projects")).toBe(beforeExpIdx);
    expect(swappedOrder.indexOf("experience")).toBe(beforeProjIdx);

    const rearrangeChat = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({
          resumeId,
          message: "Rearrange sections: Summary, Skills, Work Experience, Projects",
        }),
      },
      aliceToken
    );
    expect(rearrangeChat.status).toBe(200);
    expect(rearrangeChat.json.proposals?.length).toBe(1);
    expect(rearrangeChat.json.proposals[0].section).toBe("sectionOrder");
    const rearrangedPreview = rearrangeChat.json.proposals[0].proposedContent as string[];
    expect(rearrangedPreview.indexOf("skills")).toBeLessThan(rearrangedPreview.indexOf("experience"));
    expect(rearrangedPreview.indexOf("experience")).toBeLessThan(rearrangedPreview.indexOf("projects"));

    // 20. Agent deletes whole sections even without typing the literal word "section"
    const deleteWholeChat = await apiJson(
      "/api/ai/resume-chat",
      {
        method: "POST",
        headers: { accept: "application/json" },
        body: JSON.stringify({ resumeId, message: "Delete all projects" }),
      },
      aliceToken
    );
    expect(deleteWholeChat.status).toBe(200);
    expect(deleteWholeChat.json.proposals?.length).toBe(1);
    expect(deleteWholeChat.json.proposals[0].section).toBe("projects");
    expect(deleteWholeChat.json.proposals[0].operation).toBe("remove");

    const appliedDeleteWhole = await apiJson(
      `/api/ai/proposals/${deleteWholeChat.json.proposals[0].proposalId}/apply`,
      {
        method: "POST",
        body: JSON.stringify({ force: true }),
      },
      aliceToken
    );
    expect(appliedDeleteWhole.status).toBe(200);
    expect(appliedDeleteWhole.json.resume?.projects).toEqual([]);
    expect(appliedDeleteWhole.json.resume?.sectionOrder).not.toContain("projects");
  });
});
