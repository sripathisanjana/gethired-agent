import {
  clearAuthTokens,
  getAccessToken,
  getRefreshToken,
  saveAuthTokens,
} from "@/lib/auth/token-storage";
import type {
  AiChatMessage,
  AiProposal,
  BuilderResume,
  JdTailorAnalysis,
  ResumeSummaryItem,
  ResumeVersion,
} from "@/types/resume";

export interface AuthUser {
  id: string;
  fullName: string;
  email: string;
  role?: string;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let refreshInFlight: Promise<boolean> | null = null;

async function refreshAccessToken(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) {
      clearAuthTokens();
      return false;
    }

    try {
      const res = await fetch("/api/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });

      if (!res.ok) {
        clearAuthTokens();
        return false;
      }

      const data = await res.json();
      if (data?.accessToken && data?.refreshToken) {
        saveAuthTokens(data.accessToken, data.refreshToken);
        return true;
      }
      clearAuthTokens();
      return false;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

export async function fetchApi<T = any>(
  url: string,
  options: RequestInit = {},
  retryOn401 = true
): Promise<T> {
  const headers = new Headers(options.headers);
  const token = getAccessToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(url, { ...options, headers });

  if (res.status === 401 && retryOn401) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      const retryHeaders = new Headers(options.headers);
      const nextToken = getAccessToken();
      if (nextToken) retryHeaders.set("Authorization", `Bearer ${nextToken}`);
      if (!(options.body instanceof FormData) && options.body && !retryHeaders.has("Content-Type")) {
        retryHeaders.set("Content-Type", "application/json");
      }
      const retryRes = await fetch(url, { ...options, headers: retryHeaders });
      if (!retryRes.ok) {
        const errBody = await retryRes.json().catch(() => ({}));
        throw new ApiError(
          retryRes.status,
          errBody?.message || `Request failed with status ${retryRes.status}`,
          errBody?.error
        );
      }
      if (retryRes.status === 204) return undefined as T;
      return retryRes.json();
    }
  }

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new ApiError(
      res.status,
      errBody?.message || `Request failed with status ${res.status}`,
      errBody?.error
    );
  }

  if (res.status === 204) return undefined as T;
  return res.json();
}

export async function apiSignup(input: {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
}): Promise<{ user: AuthUser; accessToken: string; refreshToken: string }> {
  const data = await fetchApi<{ user: AuthUser; accessToken: string; refreshToken: string }>(
    "/api/auth/signup",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
    false
  );
  saveAuthTokens(data.accessToken, data.refreshToken);
  return data;
}

export async function apiLogin(input: {
  email: string;
  password: string;
}): Promise<{ user: AuthUser; accessToken: string; refreshToken: string }> {
  const data = await fetchApi<{ user: AuthUser; accessToken: string; refreshToken: string }>(
    "/api/auth/login",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
    false
  );
  saveAuthTokens(data.accessToken, data.refreshToken);
  return data;
}

export async function apiDemoLogin(): Promise<{ user: AuthUser; accessToken: string; refreshToken: string }> {
  const data = await fetchApi<{ user: AuthUser; accessToken: string; refreshToken: string }>(
    "/api/auth/demo",
    { method: "POST" },
    false
  );
  saveAuthTokens(data.accessToken, data.refreshToken);
  return data;
}

export async function apiGetSession(): Promise<{ user: AuthUser } | null> {
  if (!getAccessToken() && !getRefreshToken()) return null;
  try {
    return await fetchApi<{ user: AuthUser }>("/api/auth/session");
  } catch {
    return null;
  }
}

export async function apiLogout(): Promise<void> {
  const refreshToken = getRefreshToken();
  try {
    await fetchApi("/api/auth/logout", {
      method: "POST",
      body: JSON.stringify({ refreshToken }),
    }, false);
  } catch {
    // ignore network failure during logout
  } finally {
    clearAuthTokens();
  }
}

export async function apiListResumes(): Promise<ResumeSummaryItem[]> {
  const res = await fetchApi<{ resumes: ResumeSummaryItem[] }>("/api/resumes");
  return res.resumes || [];
}

export async function apiCreateResume(input: {
  name: string;
  targetRole?: string;
  template?: string;
  experienceLevel?: "fresher" | "entry" | "experienced" | "senior";
  seedSample?: boolean;
}): Promise<{ resume: ResumeSummaryItem; builder: BuilderResume }> {
  return fetchApi("/api/resumes", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function apiUploadResume(file: File): Promise<{
  resume: ResumeSummaryItem;
  builder: BuilderResume;
  extractedCharacterCount: number;
}> {
  const form = new FormData();
  form.append("file", file);
  return fetchApi("/api/resumes/upload", {
    method: "POST",
    body: form,
  });
}

export async function apiExtractJdFile(file: File): Promise<{ text: string; title: string }> {
  const form = new FormData();
  form.append("file", file);
  return fetchApi("/api/resumes/extract-jd-file", {
    method: "POST",
    body: form,
  });
}

export async function apiGetResume(id: string): Promise<{ builder: BuilderResume; resume: unknown }> {
  return fetchApi(`/api/resumes/${id}`);
}

export async function apiDeleteResume(id: string): Promise<void> {
  await fetchApi(`/api/resumes/${id}`, { method: "DELETE" });
}

function buildCustomSectionsPayload(resume: BuilderResume) {
  const list: Array<{ id: string; title: string; content?: string; items?: string[] }> = resume.customSections.map(
    (s) => ({
      id: s.id,
      title: s.title,
      content: s.content || "",
      items: Array.isArray(s.items) ? s.items : [],
    })
  );
  if (resume.interests && resume.interests.trim()) {
    list.push({
      id: "section-interests",
      title: resume.sectionTitles.interests || "Interests",
      content: resume.interests,
      items: resume.interests
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    });
  }
  if (resume.references && resume.references.length > 0) {
    list.push({
      id: "section-references",
      title: resume.sectionTitles.references || "References",
      content: JSON.stringify(resume.references),
      items: resume.references.map(
        (r) => `${r.name} | ${r.jobTitle} | ${r.company} | ${r.email} | ${r.phone}`
      ),
    });
  }
  return list;
}

export async function apiUpdateResume(
  previous: BuilderResume | null,
  next: BuilderResume
): Promise<BuilderResume> {
  const id = next.id;
  const tasks: Array<Promise<unknown>> = [];

  // Top-level resume metadata, theme, template, sectionOrder, hiddenSections, sectionTitles, languages
  tasks.push(
    fetchApi(`/api/resumes/${id}`, {
      method: "PUT",
      body: JSON.stringify({
        name: next.title,
        targetRole: next.personal.jobTitle || null,
        template: next.templateId,
        accentColor: next.theme.primaryColor,
        headingFont: next.theme.headingFont || next.theme.fontFamily,
        bodyFont: next.theme.fontFamily,
        sectionOrder: next.sectionOrder,
        hiddenSections: next.hiddenSections,
        sectionTitles: next.sectionTitles,
        theme: next.theme,
        languages: next.languages,
      }),
    })
  );

  // Personal info
  tasks.push(
    fetchApi(`/api/resumes/${id}/personal`, {
      method: "PUT",
      body: JSON.stringify({
        fullName: next.personal.fullName,
        professionalTitle: next.personal.jobTitle,
        email: next.personal.email,
        phone: next.personal.phone,
        location: next.personal.location,
        linkedin: next.personal.linkedin,
        github: next.personal.github,
        portfolio: next.personal.website,
      }),
    })
  );

  // Professional summary
  if (!previous || previous.summary !== next.summary) {
    tasks.push(
      fetchApi(`/api/resumes/${id}/summary`, {
        method: "PUT",
        body: JSON.stringify({ professionalSummary: next.summary }),
      })
    );
  }

  // Custom sections + interests + references
  tasks.push(
    fetchApi(`/api/resumes/${id}/custom-sections`, {
      method: "PUT",
      body: JSON.stringify({ customSections: buildCustomSectionsPayload(next) }),
    })
  );

  await Promise.all(tasks);

  // Sync collection tables when changed relative to previous snapshot
  if (previous) {
    await Promise.all([
      syncExperiences(id, previous.experience, next.experience),
      syncEducation(id, previous.education, next.education),
      syncProjects(id, previous.projects, next.projects),
      syncCertifications(id, previous.certifications, next.certifications),
      syncAchievements(id, previous.achievements, next.achievements),
      syncSkills(id, previous.skills, next.skills),
    ]);
  }

  const fresh = await apiGetResume(id);
  return fresh.builder;
}

async function syncExperiences(
  resumeId: string,
  prev: BuilderResume["experience"],
  next: BuilderResume["experience"]
) {
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  const nextIds = new Set(next.map((x) => x.id));
  const prevMap = new Map(prev.map((x) => [x.id, x]));

  for (const oldItem of prev) {
    if (!nextIds.has(oldItem.id)) {
      await fetchApi(`/api/resumes/${resumeId}/experiences/${oldItem.id}`, { method: "DELETE" });
    }
  }
  for (const item of next) {
    const body = JSON.stringify({
      jobTitle: item.jobTitle,
      company: item.company,
      location: item.location,
      startDate: item.startDate || null,
      endDate: item.endDate || null,
      currentlyWorking: item.isCurrent,
      description: item.description,
      bulletPoints: item.bullets,
      employmentType: item.employmentType || "Full-time",
    });
    if (prevMap.has(item.id) && !item.id.startsWith("tmp-")) {
      if (JSON.stringify(prevMap.get(item.id)) !== JSON.stringify(item)) {
        await fetchApi(`/api/resumes/${resumeId}/experiences/${item.id}`, { method: "PUT", body });
      }
    } else {
      await fetchApi(`/api/resumes/${resumeId}/experiences`, { method: "POST", body });
    }
  }
}

async function syncEducation(
  resumeId: string,
  prev: BuilderResume["education"],
  next: BuilderResume["education"]
) {
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  const nextIds = new Set(next.map((x) => x.id));
  const prevMap = new Map(prev.map((x) => [x.id, x]));

  for (const oldItem of prev) {
    if (!nextIds.has(oldItem.id)) {
      await fetchApi(`/api/resumes/${resumeId}/education/${oldItem.id}`, { method: "DELETE" });
    }
  }
  for (const item of next) {
    const body = JSON.stringify({
      institution: item.institution,
      degree: item.degree,
      fieldOfStudy: item.fieldOfStudy,
      startDate: item.startDate || null,
      endDate: item.isCurrent ? null : item.endDate || null,
      honors: item.details,
    });
    if (prevMap.has(item.id) && !item.id.startsWith("tmp-")) {
      if (JSON.stringify(prevMap.get(item.id)) !== JSON.stringify(item)) {
        await fetchApi(`/api/resumes/${resumeId}/education/${item.id}`, { method: "PUT", body });
      }
    } else {
      await fetchApi(`/api/resumes/${resumeId}/education`, { method: "POST", body });
    }
  }
}

async function syncProjects(
  resumeId: string,
  prev: BuilderResume["projects"],
  next: BuilderResume["projects"]
) {
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  const nextIds = new Set(next.map((x) => x.id));
  const prevMap = new Map(prev.map((x) => [x.id, x]));

  for (const oldItem of prev) {
    if (!nextIds.has(oldItem.id)) {
      await fetchApi(`/api/resumes/${resumeId}/projects/${oldItem.id}`, { method: "DELETE" });
    }
  }
  for (const item of next) {
    const body = JSON.stringify({
      name: item.title,
      description: item.description,
      technologies: item.technologies.join(", "),
      bulletPoints: item.bullets,
      projectUrl: item.link || null,
    });
    if (prevMap.has(item.id) && !item.id.startsWith("tmp-")) {
      if (JSON.stringify(prevMap.get(item.id)) !== JSON.stringify(item)) {
        await fetchApi(`/api/resumes/${resumeId}/projects/${item.id}`, { method: "PUT", body });
      }
    } else {
      await fetchApi(`/api/resumes/${resumeId}/projects`, { method: "POST", body });
    }
  }
}

async function syncCertifications(
  resumeId: string,
  prev: BuilderResume["certifications"],
  next: BuilderResume["certifications"]
) {
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  const nextIds = new Set(next.map((x) => x.id));
  const prevMap = new Map(prev.map((x) => [x.id, x]));

  for (const oldItem of prev) {
    if (!nextIds.has(oldItem.id)) {
      await fetchApi(`/api/resumes/${resumeId}/certifications/${oldItem.id}`, { method: "DELETE" });
    }
  }
  for (const item of next) {
    const body = JSON.stringify({
      name: item.name,
      issuer: item.issuer,
      issueDate: item.date || null,
      credentialUrl: item.link || null,
    });
    if (prevMap.has(item.id) && !item.id.startsWith("tmp-")) {
      if (JSON.stringify(prevMap.get(item.id)) !== JSON.stringify(item)) {
        await fetchApi(`/api/resumes/${resumeId}/certifications/${item.id}`, { method: "PUT", body });
      }
    } else {
      await fetchApi(`/api/resumes/${resumeId}/certifications`, { method: "POST", body });
    }
  }
}

async function syncAchievements(
  resumeId: string,
  prev: BuilderResume["achievements"],
  next: BuilderResume["achievements"]
) {
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  const nextIds = new Set(next.map((x) => x.id));
  const prevMap = new Map(prev.map((x) => [x.id, x]));

  for (const oldItem of prev) {
    if (!nextIds.has(oldItem.id)) {
      await fetchApi(`/api/resumes/${resumeId}/achievements/${oldItem.id}`, { method: "DELETE" });
    }
  }
  for (const item of next) {
    const body = JSON.stringify({
      title: item.title,
      description: item.description,
      achievementDate: item.date || null,
    });
    if (prevMap.has(item.id) && !item.id.startsWith("tmp-")) {
      if (JSON.stringify(prevMap.get(item.id)) !== JSON.stringify(item)) {
        await fetchApi(`/api/resumes/${resumeId}/achievements/${item.id}`, { method: "PUT", body });
      }
    } else {
      await fetchApi(`/api/resumes/${resumeId}/achievements`, { method: "POST", body });
    }
  }
}

async function syncSkills(
  resumeId: string,
  prev: BuilderResume["skills"],
  next: BuilderResume["skills"]
) {
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  const existing = await fetchApi<{ skills: Array<{ id: string; name: string; category: string }> }>(
    `/api/resumes/${resumeId}/skills`
  );
  const existingRows = existing.skills || [];

  const desiredPairs = new Map<string, { name: string; category: string }>();
  for (const grp of next) {
    for (const sName of grp.skills) {
      const trimmed = sName.trim();
      if (!trimmed) continue;
      desiredPairs.set(trimmed.toLowerCase(), { name: trimmed, category: grp.name || "miscellaneous" });
    }
  }

  for (const row of existingRows) {
    const desired = desiredPairs.get(row.name.toLowerCase());
    if (!desired) {
      await fetchApi(`/api/resumes/${resumeId}/skills/${row.id}`, { method: "DELETE" });
    } else {
      desiredPairs.delete(row.name.toLowerCase());
    }
  }

  for (const toAdd of desiredPairs.values()) {
    await fetchApi(`/api/resumes/${resumeId}/skills`, {
      method: "POST",
      body: JSON.stringify(toAdd),
    });
  }
}

// ---------- AI Assistant & Proposal API ----------

export interface AiStreamHandlers {
  onMeta?: (data: { conversationId: string; provider: string; model: string }) => void;
  onTextDelta?: (delta: string) => void;
  onToolCall?: (data: { toolName: string; input?: unknown }) => void;
  onToolResult?: (data: { toolName: string; output?: unknown }) => void;
  onProposal?: (proposal: AiProposal) => void;
  onNavigation?: (action: import("@/types/resume").AiNavigationAction) => void;
  onJobSuggestions?: (suggestions: import("@/types/resume").AiJobSuggestions) => void;
  onJobSearch?: (jobSearch: import("@/types/resume").AiJobSearchResult) => void;
  onDone?: (data: {
    conversationId: string;
    message: string;
    proposals: AiProposal[];
    actions?: import("@/types/resume").AiNavigationAction[];
    jobSuggestions?: import("@/types/resume").AiJobSuggestions | null;
    jobSearch?: import("@/types/resume").AiJobSearchResult | null;
    createdAt?: string;
  }) => void;
  onError?: (message: string) => void;
}

export async function apiGetAiHistory(
  resumeId: string,
  conversationId?: string | null
): Promise<{
  conversationId: string | null;
  provider?: string;
  model?: string;
  messages: AiChatMessage[];
  proposals: AiProposal[];
}> {
  const qs = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
  return fetchApi(`/api/resumes/${resumeId}/ai/chat${qs}`);
}

export async function apiClearAiHistory(
  resumeId: string,
  conversationId?: string | null
): Promise<{ cleared: boolean }> {
  const qs = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
  return fetchApi(`/api/resumes/${resumeId}/ai/chat${qs}`, { method: "DELETE" });
}

export async function streamAiChat(
  resumeId: string,
  payload: {
    message: string;
    conversationId?: string;
    jobDescription?: string;
    mode?: "chat" | "tailor";
  },
  handlers: AiStreamHandlers,
  signal?: AbortSignal
): Promise<void> {
  const doRequest = () =>
    fetch(`/api/resumes/${resumeId}/ai/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...(getAccessToken() ? { Authorization: `Bearer ${getAccessToken()}` } : {}),
      },
      body: JSON.stringify(payload),
      signal,
    });

  let res = await doRequest();
  if (res.status === 401) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      res = await doRequest();
    }
  }

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new ApiError(res.status, errBody?.message || "Failed to connect to AI assistant.", errBody?.error);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error("Streaming response body is unavailable.");
  }

  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || "";

    for (const block of blocks) {
      if (!block.trim()) continue;
      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length === 0) continue;
      let parsed: any = null;
      try {
        parsed = JSON.parse(dataLines.join("\n"));
      } catch {
        continue;
      }

      if (eventName === "meta") handlers.onMeta?.(parsed);
      else if (eventName === "text-delta" && typeof parsed?.delta === "string") handlers.onTextDelta?.(parsed.delta);
      else if (eventName === "tool-call") handlers.onToolCall?.(parsed);
      else if (eventName === "tool-result") handlers.onToolResult?.(parsed);
      else if (eventName === "proposal") handlers.onProposal?.(parsed);
      else if (eventName === "navigation") handlers.onNavigation?.(parsed);
      else if (eventName === "job-suggestions") handlers.onJobSuggestions?.(parsed);
      else if (eventName === "job-search") handlers.onJobSearch?.(parsed);
      else if (eventName === "done") handlers.onDone?.(parsed);
      else if (eventName === "error") handlers.onError?.(parsed?.message || "Assistant error");
    }
  }
}

export async function apiFetchMoreJobs(params: {
  role: string;
  location: string;
  nextPageToken?: string | null;
}): Promise<import("@/types/resume").AiJobSearchResult> {
  const qs = new URLSearchParams({
    role: params.role,
    location: params.location,
  });
  if (params.nextPageToken) {
    qs.set("next_page_token", params.nextPageToken);
  }
  return fetchApi(`/api/jobs?${qs.toString()}`);
}

export async function apiTailorJobDescription(
  resumeId: string,
  payload: { jobDescription: string; targetRole?: string }
): Promise<JdTailorAnalysis> {
  const res = await fetchApi<{ analysis: JdTailorAnalysis }>(`/api/resumes/${resumeId}/ai/tailor`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return res.analysis;
}

export async function apiListProposals(resumeId: string): Promise<AiProposal[]> {
  const res = await fetchApi<{ proposals: AiProposal[] }>(`/api/resumes/${resumeId}/ai/proposals`);
  return res.proposals || [];
}

export async function apiCreateProposal(
  resumeId: string,
  payload: {
    section: string;
    operation: "add" | "update" | "remove" | "replace";
    targetId?: string | null;
    proposedData: Record<string, unknown>;
    explanation: string;
    conversationId?: string;
  }
): Promise<AiProposal> {
  const res = await fetchApi<{ proposal: AiProposal }>(`/api/resumes/${resumeId}/ai/proposals`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return res.proposal;
}

export async function apiApplyProposal(
  resumeId: string,
  proposalId: string,
  force = false
): Promise<{
  success: boolean;
  proposal: AiProposal;
  resume: BuilderResume;
  version: { id: string; versionNumber: number; label: string; changeDescription: string; createdAt: string };
}> {
  return fetchApi(`/api/resumes/${resumeId}/ai/proposals/${proposalId}/apply`, {
    method: "POST",
    body: JSON.stringify({ force }),
  });
}

export async function apiRejectProposal(
  resumeId: string,
  proposalId: string
): Promise<{ success: boolean; proposal: AiProposal }> {
  return fetchApi(`/api/resumes/${resumeId}/ai/proposals/${proposalId}/reject`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

// ---------- Resume Version History & Restore ----------

export async function apiListResumeVersions(resumeId: string): Promise<ResumeVersion[]> {
  const res = await fetchApi<{ versions: ResumeVersion[] }>(`/api/resumes/${resumeId}/versions`);
  return res.versions || [];
}

export async function apiCreateResumeVersion(
  resumeId: string,
  label: string,
  changeDescription?: string
): Promise<ResumeVersion> {
  const res = await fetchApi<{ version: ResumeVersion }>(`/api/resumes/${resumeId}/versions`, {
    method: "POST",
    body: JSON.stringify({ label, changeDescription }),
  });
  return res.version;
}

export async function apiRestoreResumeVersion(
  resumeId: string,
  versionId: string
): Promise<{
  success: boolean;
  message: string;
  restoredVersion: Pick<ResumeVersion, "id" | "versionNumber" | "label" | "changeDescription" | "createdAt">;
  resume: BuilderResume;
}> {
  return fetchApi(`/api/resumes/${resumeId}/versions/${versionId}/restore`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}
