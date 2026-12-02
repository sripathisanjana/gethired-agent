"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Bot,
  Briefcase,
  CheckCheck,
  ExternalLink,
  FileUp,
  Loader2,
  Maximize2,
  Minimize2,
  Send,
  Sparkles,
  Trash2,
  User,
  Wrench,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import { ConfirmModal } from "@/components/common/ConfirmModal";
import {
  ApiError,
  apiClearAiHistory,
  apiExtractJdFile,
  apiGetAiHistory,
  apiTailorJobDescription,
  streamAiChat,
} from "@/lib/api/api.service";
import { getSavedConversationId, setSavedConversationId } from "@/lib/auth/token-storage";
import {
  DEFAULT_SECTION_TITLES,
  type AiChatMessage,
  type AiJobSearchResult,
  type AiJobSuggestions,
  type AiNavigationAction,
  type AiProposal,
  type BuilderResume,
  type JdTailorAnalysis,
} from "@/types/resume";
import { ChatMarkdown } from "./ChatMarkdown";
import { JobSearchCard } from "./JobSearchCard";
import { ProposalPreviewCard } from "./ProposalPreviewCard";
import { RoleOpeningsCard } from "./RoleOpeningsCard";
import { describeProposalChanges, formatProposalSectionLabel } from "./proposal-format";
import {
  formatChatDateBadge,
  formatMessageTime,
  getLocalDayKey,
  getTypingSuggestions,
  type TypingSuggestion,
} from "./chat-suggestions";

const TOOL_ACTIVITY_LABELS: Record<string, string> = {
  get_resume: "Reading full resume",
  get_resume_section: "Inspecting resume section",
  get_ats_score: "Calculating baseline ATS score",
  open_profile_link: "Opening profile link",
  suggest_roles_and_openings: "Finding matching roles & job openings",
  search_jobs: "Searching live job openings",
  move_resume_content: "Moving content between sections",
  manage_resume_section: "Adding or removing section",
  create_edit_proposal: "Staging edit proposal",
  get_pending_proposals: "Checking pending proposals",
  decline_edit_proposal: "Declining proposal",
  generate_resume_pdf: "Checking PDF layout",
  undo_resume_edit: "Preparing version restore",
  analyze_job_description: "Analyzing job description",
};

function openExternalProfileUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const opened = window.open(parsed.toString(), "_blank", "noopener,noreferrer");
    return Boolean(opened);
  } catch {
    return false;
  }
}

function formatToolActivity(toolName: string): string {
  return TOOL_ACTIVITY_LABELS[toolName] || toolName.replace(/_/g, " ");
}

interface AiAssistantPanelProps {
  resumeId: string;
  resumeTitle: string;
  resume?: BuilderResume;
  initialPrompt?: string;
  proposals: AiProposal[];
  onProposalsChange: React.Dispatch<React.SetStateAction<AiProposal[]>>;
  onApplyProposal: (proposalId: string, force?: boolean) => Promise<{ conflict?: boolean } | void>;
  onApplyAllProposals?: (proposalIds: string[]) => Promise<void>;
  onRejectProposal: (proposalId: string) => Promise<void>;
  onClose: () => void;
}

const SUGGESTED_PROMPTS = [
  "Show me Python developer jobs in Hyderabad",
  "Suggest roles & job openings for my resume",
  "What is my basic ATS score?",
  "Do you think I'll get jobs with this resume?",
  "Make my resume ATS-friendly",
  "Move Projects above Work Experience",
  "Improve my professional summary",
  "Add Python and TypeScript to my skills",
  "Take me to my LinkedIn profile",
  "Change heading color to navy",
];

export function AiAssistantPanel({
  resumeId,
  resumeTitle,
  resume,
  initialPrompt,
  proposals,
  onProposalsChange,
  onApplyProposal,
  onApplyAllProposals,
  onRejectProposal,
  onClose,
}: AiAssistantPanelProps) {
  const [activeTab, setActiveTab] = useState<"chat" | "tailor" | "proposals">("chat");
  const [expanded, setExpanded] = useState(false);
  const [panelWidth, setPanelWidth] = useState<number | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(() =>
    getSavedConversationId(resumeId)
  );
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [streamingJobSuggestions, setStreamingJobSuggestions] = useState<AiJobSuggestions | null>(null);
  const [streamingJobSearch, setStreamingJobSearch] = useState<AiJobSearchResult | null>(null);
  const [activeTools, setActiveTools] = useState<string[]>([]);
  const [providerLabel, setProviderLabel] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [isStreaming, setIsStreaming] = useState(false);
  const [applyingAll, setApplyingAll] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  // JD Tailoring state
  const [jobDescription, setJobDescription] = useState("");
  const [targetRole, setTargetRole] = useState("");
  const [analyzingJd, setAnalyzingJd] = useState(false);
  const [jdAnalysis, setJdAnalysis] = useState<JdTailorAnalysis | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const jdFileRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const initialPromptSentRef = useRef(false);

  const typingSuggestions = useMemo(
    () => (suggestionsDismissed || isStreaming ? [] : getTypingSuggestions(input, resume)),
    [input, resume, suggestionsDismissed, isStreaming]
  );

  const applyTypingSuggestion = (suggestion: TypingSuggestion, sendImmediately = false) => {
    setSuggestionsDismissed(true);
    setActiveSuggestionIdx(0);
    if (sendImmediately && suggestion.mode === "complete") {
      void sendMessage(suggestion.text);
      return;
    }
    setInput(suggestion.text);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const len = suggestion.text.length;
        el.setSelectionRange(len, len);
      }
    });
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 96), 220)}px`;
  }, [input]);

  const startResize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const aside = e.currentTarget.parentElement;
    const startWidth = aside?.getBoundingClientRect().width || 500;
    const onMove = (ev: MouseEvent) => {
      const next = Math.min(860, Math.max(420, Math.round(startWidth + (startX - ev.clientX))));
      setPanelWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingHistory(true);
      try {
        const savedConv = getSavedConversationId(resumeId);
        const hist = await apiGetAiHistory(resumeId, savedConv);
        if (cancelled) return;
        setConversationId(hist.conversationId);
        if (hist.conversationId) setSavedConversationId(resumeId, hist.conversationId);
        if (hist.provider) {
          setProviderLabel(
            hist.provider === "fallback"
              ? "Smart Local Engine"
              : hist.model
                ? `${hist.provider} · ${hist.model}`
                : hist.provider
          );
        }
        setMessages(hist.messages || []);
        if (hist.proposals?.length) {
          onProposalsChange((prev) => {
            const byId = new Map<string, AiProposal>();
            for (const item of hist.proposals) byId.set(item.proposalId, item);
            for (const item of prev) {
              if (!byId.has(item.proposalId)) byId.set(item.proposalId, item);
            }
            return Array.from(byId.values());
          });
        }
      } catch {
        // Ignore history fetch errors on initial open
      } finally {
        if (!cancelled) setLoadingHistory(false);
      }
    })();
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, [resumeId, onProposalsChange]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamingText, proposals.length]);

  const pendingProposals = useMemo(
    () => proposals.filter((p) => p.status === "pending"),
    [proposals]
  );

  const orderedPendingIds = useMemo(
    () =>
      [...pendingProposals]
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((p) => p.proposalId),
    [pendingProposals]
  );

  const handleApplyAllClick = async () => {
    if (!onApplyAllProposals || orderedPendingIds.length === 0 || applyingAll) return;
    setApplyingAll(true);
    try {
      await onApplyAllProposals(orderedPendingIds);
    } finally {
      setApplyingAll(false);
    }
  };

  const proposalById = useMemo(() => {
    const map = new Map<string, AiProposal>();
    for (const p of proposals) map.set(p.proposalId, p);
    return map;
  }, [proposals]);

  const sendMessage = async (promptText: string, attachedJd?: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || isStreaming || sendingRef.current) return;
    sendingRef.current = true;

    setErrorBanner(null);
    setSuggestionsDismissed(true);
    setActiveSuggestionIdx(0);
    setActiveTab("chat");
    const optimisticUser: AiChatMessage = {
      id: `tmp-user-${Date.now()}`,
      role: "user",
      content: trimmed,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);
    setInput("");
    setStreamingText("");
    setStreamingJobSuggestions(null);
    setStreamingJobSearch(null);
    setActiveTools([]);
    setIsStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    let accumulated = "";
    let receivedDone = false;
    const stagedIds: string[] = [];
    const turnActions: AiNavigationAction[] = [];
    const launchedUrls = new Set<string>();
    let turnJobSuggestions: AiJobSuggestions | null = null;
    let turnJobSearch: AiJobSearchResult | null = null;

    const handleNavigationAction = (action: AiNavigationAction) => {
      if (!action?.url || !/^https?:\/\//i.test(action.url)) return;
      if (!turnActions.some((a) => a.url === action.url)) {
        turnActions.push(action);
      }
      if (!launchedUrls.has(action.url)) {
        launchedUrls.add(action.url);
        const opened = openExternalProfileUrl(action.url);
        if (opened) {
          toast.success(`Opened ${action.label}`);
        } else {
          toast("Popup blocked by browser — click the Open Profile button below.", { icon: "🔗" });
        }
      }
    };

    try {
      await streamAiChat(
        resumeId,
        {
          message: trimmed,
          conversationId: conversationId || undefined,
          jobDescription: attachedJd || undefined,
          mode: attachedJd ? "tailor" : "chat",
        },
        {
          onMeta: (meta) => {
            if (meta.conversationId) {
              setConversationId(meta.conversationId);
              setSavedConversationId(resumeId, meta.conversationId);
            }
            if (meta.provider) {
              setProviderLabel(
                meta.provider === "fallback"
                  ? "Smart Local Engine"
                  : meta.model
                    ? `${meta.provider} · ${meta.model}`
                    : `${meta.provider}`
              );
            }
          },
          onTextDelta: (delta) => {
            accumulated += delta;
            setStreamingText(accumulated);
          },
          onToolCall: (tc) => {
            if (tc.toolName) {
              setActiveTools((prev) => (prev.includes(tc.toolName) ? prev : [...prev, tc.toolName]));
            }
          },
          onToolResult: (tr) => {
            if (tr.toolName === "open_profile_link" && tr.output && typeof tr.output === "object") {
              const out = tr.output as {
                found?: boolean;
                platform?: "linkedin" | "github";
                url?: string;
                label?: string;
                source?: "resume" | "query" | "search";
              };
              if (out.found && out.url && (out.platform === "linkedin" || out.platform === "github")) {
                handleNavigationAction({
                  type: "open_url",
                  platform: out.platform,
                  url: out.url,
                  label: out.label || "Open Profile",
                  source: out.source,
                });
              }
            } else if (tr.toolName === "suggest_roles_and_openings" && tr.output && typeof tr.output === "object") {
              turnJobSuggestions = tr.output as AiJobSuggestions;
              setStreamingJobSuggestions(turnJobSuggestions);
            } else if (tr.toolName === "search_jobs" && tr.output && typeof tr.output === "object") {
              turnJobSearch = tr.output as AiJobSearchResult;
              setStreamingJobSearch(turnJobSearch);
            }
          },
          onNavigation: (action) => {
            handleNavigationAction(action);
          },
          onJobSuggestions: (sug) => {
            turnJobSuggestions = sug;
            setStreamingJobSuggestions(sug);
          },
          onJobSearch: (res) => {
            turnJobSearch = res;
            setStreamingJobSearch(res);
          },
          onProposal: (prop) => {
            stagedIds.push(prop.proposalId);
            onProposalsChange((prev) => {
              const without = prev.filter((x) => x.proposalId !== prop.proposalId);
              return [prop, ...without];
            });
          },
          onDone: (doneData) => {
            receivedDone = true;
            if (Array.isArray(doneData.actions)) {
              for (const act of doneData.actions) {
                handleNavigationAction(act);
              }
            }
            const resolvedSuggestions = doneData.jobSuggestions || turnJobSuggestions || undefined;
            const resolvedJobSearch = doneData.jobSearch || turnJobSearch || undefined;
            const assistantMsg: AiChatMessage = {
              id: `assistant-${Date.now()}`,
              role: "assistant",
              content: doneData.message || accumulated,
              proposalIds: doneData.proposals?.map((p) => p.proposalId) || stagedIds,
              actions: turnActions.length > 0 ? turnActions : doneData.actions,
              ...(resolvedSuggestions ? { jobSuggestions: resolvedSuggestions } : {}),
              ...(resolvedJobSearch ? { jobSearch: resolvedJobSearch } : {}),
              createdAt: doneData.createdAt || new Date().toISOString(),
            };
            setMessages((prev) => [...prev, assistantMsg]);
            setStreamingText("");
            setStreamingJobSuggestions(null);
            setStreamingJobSearch(null);
            setActiveTools([]);
          },
          onError: (msg) => {
            setErrorBanner(msg || "AI response interrupted.");
          },
        },
        controller.signal
      );
      if (!receivedDone && accumulated) {
        setMessages((prev) => [
          ...prev,
          {
            id: `assistant-${Date.now()}`,
            role: "assistant",
            content: accumulated,
            proposalIds: stagedIds,
            actions: turnActions,
            ...(turnJobSuggestions ? { jobSuggestions: turnJobSuggestions } : {}),
            ...(turnJobSearch ? { jobSearch: turnJobSearch } : {}),
            createdAt: new Date().toISOString(),
          },
        ]);
        setStreamingText("");
      } else if (!receivedDone && !accumulated) {
        setMessages((prev) => prev.filter((m) => m.id !== optimisticUser.id));
        setInput((cur) => (cur.trim() ? cur : trimmed));
      }
    } catch (err) {
      if (!receivedDone && !accumulated) {
        setMessages((prev) => prev.filter((m) => m.id !== optimisticUser.id));
        setInput((cur) => (cur.trim() ? cur : trimmed));
      }
      if ((err as Error)?.name !== "AbortError") {
        const msg = err instanceof ApiError ? err.message : "Failed to reach Rimo (AI Resume Assistant).";
        setErrorBanner(msg);
        toast.error(msg);
      }
    } finally {
      sendingRef.current = false;
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const handleClearChat = async () => {
    try {
      await apiClearAiHistory(resumeId, conversationId);
      setMessages([]);
      setConversationId(null);
      setSavedConversationId(resumeId, null);
      setErrorBanner(null);
      toast.success("Conversation cleared. Your resume content was preserved.");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to clear conversation.");
    } finally {
      setConfirmClearOpen(false);
    }
  };

  const handleAnalyzeJd = async () => {
    if (jobDescription.trim().length < 30) {
      toast.error("Paste at least 30 characters of a job description first.");
      return;
    }
    setAnalyzingJd(true);
    try {
      const analysis = await apiTailorJobDescription(resumeId, {
        jobDescription,
        targetRole: targetRole.trim() || undefined,
      });
      setJdAnalysis(analysis);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not analyze job description.");
    } finally {
      setAnalyzingJd(false);
    }
  };

  const handleJdFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const extracted = await apiExtractJdFile(file);
      setJobDescription(extracted.text);
      if (!targetRole && extracted.title) setTargetRole(extracted.title);
      toast.success(`Loaded JD from ${file.name}`);
    } catch {
      toast.error("Could not read JD file.");
    } finally {
      if (jdFileRef.current) jdFileRef.current.value = "";
    }
  };

  useEffect(() => {
    if (loadingHistory || initialPromptSentRef.current) return;
    const trimmed = initialPrompt?.trim();
    if (!trimmed) return;
    initialPromptSentRef.current = true;
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("prompt")) {
        url.searchParams.delete("prompt");
        window.history.replaceState({}, "", url.pathname + url.search);
      }
    }
    void sendMessage(trimmed);
  });

  return (
    <aside
      style={panelWidth ? ({ "--ai-panel-w": `${panelWidth}px` } as React.CSSProperties) : undefined}
      className={`relative flex h-full flex-col border-l border-slate-200 bg-white shadow-lg ${
        panelWidth ? "" : "transition-[width] duration-200"
      } ${
        panelWidth
          ? "w-full lg:w-[var(--ai-panel-w)]"
          : expanded
            ? "w-full lg:w-[700px] xl:w-[780px] 2xl:w-[860px]"
            : "w-full lg:w-[520px] xl:w-[600px] 2xl:w-[680px]"
      }`}
    >
      {/* Drag Resize Handle (Desktop) */}
      <div
        role="separator"
        aria-orientation="vertical"
        title="Drag to resize AI Assistant"
        onMouseDown={startResize}
        className="hidden lg:block absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize hover:bg-sky-400/40 active:bg-sky-500/60"
      />

      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white shadow-2xs">
            <Bot className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="whitespace-nowrap text-sm font-bold text-slate-900">Rimo</h2>
              {providerLabel && (
                <span className="truncate whitespace-nowrap rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600 max-w-[170px]">
                  {providerLabel}
                </span>
              )}
            </div>
            <p className="truncate text-xs text-slate-500">AI Resume Assistant · {resumeTitle}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setConfirmClearOpen(true)}
            disabled={messages.length === 0 || isStreaming}
            title="Clear chat history"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-rose-600 disabled:opacity-40"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setPanelWidth(null);
              setExpanded((e) => !e);
            }}
            title={expanded ? "Compact panel" : "Expand panel"}
            className="hidden rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 lg:inline-flex"
          >
            {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close AI Assistant"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="grid grid-cols-3 border-b border-slate-200 bg-slate-50 px-4 pt-2.5 text-xs font-semibold">
        <button
          type="button"
          onClick={() => setActiveTab("chat")}
          className={`border-b-2 pb-2.5 transition ${
            activeTab === "chat"
              ? "border-sky-600 text-sky-700"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          Chat
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("tailor")}
          className={`border-b-2 pb-2.5 transition ${
            activeTab === "tailor"
              ? "border-sky-600 text-sky-700"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          Tailor for JD
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("proposals")}
          className={`flex items-center justify-center gap-1.5 border-b-2 pb-2.5 transition ${
            activeTab === "proposals"
              ? "border-sky-600 text-sky-700"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          Proposals
          {pendingProposals.length > 0 && (
            <span className="rounded-full bg-amber-100 px-1.5 py-0.2 text-[10px] font-bold text-amber-800">
              {pendingProposals.length}
            </span>
          )}
        </button>
      </div>

      {/* CHAT TAB */}
      {activeTab === "chat" && (
        <>
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {/* Greeting */}
            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sky-100 text-sky-700">
                <Sparkles className="h-4 w-4" />
              </div>
              <div className="flex-1 rounded-2xl rounded-tl-xs border border-slate-200 bg-slate-50 p-3.5 text-[13px] leading-relaxed text-slate-700">
                <p className="font-semibold text-slate-900">
                  Hi! I&apos;m Rimo — I can inspect and refine your existing resume without losing or inventing your facts.
                </p>
                <p className="mt-1 text-slate-600">
                  Every proposed edit appears as an interactive preview card below — nothing saves until you click{" "}
                  <strong>Accept &amp; Apply</strong>.
                </p>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {SUGGESTED_PROMPTS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => void sendMessage(p)}
                      disabled={isStreaming}
                      className="rounded-full border border-sky-200 bg-white px-3 py-1.5 text-xs font-medium text-sky-700 transition hover:bg-sky-50 disabled:opacity-50"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {loadingHistory && (
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading conversation...
              </div>
            )}

            {messages.map((m, idx) => {
              const linkedProposals = (m.proposalIds || [])
                .map((pid) => proposalById.get(pid))
                .filter(Boolean) as AiProposal[];
              const currentDayKey = getLocalDayKey(m.createdAt);
              const prevDayKey = idx > 0 ? getLocalDayKey(messages[idx - 1]?.createdAt) : null;
              const showDateDivider = idx === 0 || currentDayKey !== prevDayKey;
              const timeLabel = formatMessageTime(m.createdAt);

              return (
                <React.Fragment key={m.id}>
                  {showDateDivider && (
                    <div className="my-2 flex items-center gap-3">
                      <div className="h-px flex-1 bg-slate-200" />
                      <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-0.5 text-[11px] font-semibold text-slate-600 shadow-2xs">
                        {formatChatDateBadge(m.createdAt)}
                      </span>
                      <div className="h-px flex-1 bg-slate-200" />
                    </div>
                  )}
                  <div
                    className={`flex items-start gap-3 ${m.role === "user" ? "flex-row-reverse" : ""}`}
                  >
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                        m.role === "user"
                          ? "bg-slate-900 text-white"
                          : "bg-sky-100 text-sky-700"
                      }`}
                    >
                      {m.role === "user" ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                    </div>
                    <div className={`min-w-0 ${m.role === "user" ? "max-w-[90%] text-right" : "flex-1"}`}>
                      <div
                        className={`inline-block rounded-2xl px-4 py-3 text-[13.5px] leading-relaxed text-left ${
                          m.role === "user"
                            ? "whitespace-pre-wrap rounded-tr-xs bg-sky-600 text-white shadow-2xs"
                            : "w-full rounded-tl-xs border border-slate-200 bg-white text-slate-800 shadow-2xs"
                        }`}
                      >
                        {m.role === "user" ? m.content : <ChatMarkdown content={m.content} />}
                      </div>
                      {timeLabel && (
                        <div className={`mt-1 text-[10px] text-slate-400 ${m.role === "user" ? "pr-1" : "pl-1"}`}>
                          {timeLabel}
                        </div>
                      )}
                    {m.role === "assistant" && m.actions && m.actions.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {m.actions.map((action, aIdx) => (
                          <a
                            key={`${action.url}-${aIdx}`}
                            href={action.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 shadow-2xs transition hover:border-sky-300 hover:bg-sky-100"
                          >
                            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                            <span>{action.label}</span>
                          </a>
                        ))}
                      </div>
                    )}
                    {m.role === "assistant" && m.jobSuggestions && (
                      <RoleOpeningsCard
                        data={m.jobSuggestions}
                        disabled={isStreaming}
                        onTailorForRole={(roleTitle) =>
                          void sendMessage(
                            `Tailor my professional summary for a ${roleTitle} role using my existing verified resume facts without inventing anything.`
                          )
                        }
                      />
                    )}
                    {m.role === "assistant" && m.jobSearch && (
                      <JobSearchCard data={m.jobSearch} />
                    )}
                    {linkedProposals.map((prop) => (
                      <ProposalPreviewCard
                        key={prop.proposalId}
                        proposal={prop}
                        onApply={onApplyProposal}
                        onReject={onRejectProposal}
                      />
                    ))}
                    </div>
                  </div>
                </React.Fragment>
              );
            })}

            {messages.length > 0 && !isStreaming && getLocalDayKey(messages[messages.length - 1]?.createdAt) !== getLocalDayKey() && (
              <div className="my-2 flex items-center gap-3">
                <div className="h-px flex-1 bg-slate-200" />
                <span className="rounded-full border border-sky-200 bg-sky-50 px-3 py-0.5 text-[11px] font-semibold text-sky-700 shadow-2xs">
                  {formatChatDateBadge()}
                </span>
                <div className="h-px flex-1 bg-slate-200" />
              </div>
            )}

            {isStreaming && (
              <div className="flex items-start gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sky-100 text-sky-700">
                  <Loader2 className="h-4 w-4 animate-spin" />
                </div>
                <div className="flex-1 min-w-0 space-y-2">
                  {activeTools.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {activeTools.map((t) => (
                        <span
                          key={t}
                          className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600"
                        >
                          <Wrench className="h-3 w-3" />
                          {formatToolActivity(t)}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="rounded-2xl rounded-tl-xs border border-slate-200 bg-slate-50 px-4 py-3 text-[13.5px] leading-relaxed text-slate-700">
                    {streamingText ? <ChatMarkdown content={streamingText} /> : "Inspecting your resume sections..."}
                  </div>
                  {activeTools.includes("search_jobs") && !streamingJobSearch && (
                    <div className="flex items-center gap-2 rounded-2xl border border-sky-200 bg-sky-50/50 p-3 text-xs text-sky-800">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600" />
                      <span>Fetching live job openings...</span>
                    </div>
                  )}
                  {streamingJobSuggestions && (
                    <RoleOpeningsCard data={streamingJobSuggestions} disabled />
                  )}
                  {streamingJobSearch && (
                    <JobSearchCard data={streamingJobSearch} />
                  )}
                </div>
              </div>
            )}

            {errorBanner && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-[13px] text-rose-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{errorBanner}</span>
              </div>
            )}
            <div ref={scrollEndRef} />
          </div>

          {pendingProposals.length > 1 && onApplyAllProposals && (
            <div className="border-t border-emerald-200 bg-emerald-50/90 px-4 py-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-emerald-950">
                    Review {pendingProposals.length} Pending Changes Before Accepting All
                  </div>
                  <div className="text-[11px] text-emerald-800">
                    Exact edits queued across your resume:
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleApplyAllClick()}
                  disabled={applyingAll || isStreaming}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white shadow-2xs transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  {applyingAll ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="h-3.5 w-3.5" />}
                  Accept All ({pendingProposals.length})
                </button>
              </div>
              <ul className="mt-2 max-h-36 space-y-1.5 overflow-y-auto pr-1">
                {pendingProposals
                  .slice()
                  .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
                  .map((prop, idx) => {
                    const secTitle = formatProposalSectionLabel(prop);
                    const diffs = describeProposalChanges(prop);
                    return (
                      <li
                        key={prop.proposalId}
                        className="flex items-start justify-between gap-2 rounded-lg border border-emerald-200/80 bg-white px-2.5 py-1.5"
                      >
                        <div className="min-w-0 flex-1 leading-snug">
                          <div className="font-semibold text-slate-900">
                            {idx + 1}. {secTitle}{" "}
                            <span className="font-normal uppercase text-[10px] text-slate-500">
                              ({prop.operation})
                            </span>
                          </div>
                          {diffs.slice(0, 2).map((d, dIdx) => (
                            <div key={dIdx} className="mt-0.5 text-[11px] text-slate-700">
                              <span className="font-medium text-slate-800">{d.label}:</span>{" "}
                              {d.kind === "added" && (
                                <span className="font-medium text-emerald-700">+ {d.after}</span>
                              )}
                              {d.kind === "removed" && (
                                <span className="text-rose-700 line-through">{d.before}</span>
                              )}
                              {d.kind === "updated" && (
                                <>
                                  {d.before && <span className="text-rose-700 line-through">{d.before}</span>}
                                  {d.before && d.after && <span className="mx-1 text-slate-400">→</span>}
                                  {d.after && <span className="font-medium text-emerald-700">{d.after}</span>}
                                </>
                              )}
                            </div>
                          ))}
                          {diffs.length > 2 && (
                            <div className="text-[10px] text-slate-500">
                              +{diffs.length - 2} more field change{diffs.length - 2 === 1 ? "" : "s"}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1 pt-0.5">
                          <button
                            type="button"
                            onClick={() => void onApplyProposal(prop.proposalId)}
                            disabled={applyingAll || isStreaming}
                            title={`Accept ${secTitle} only`}
                            className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-40"
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            onClick={() => void onRejectProposal(prop.proposalId)}
                            disabled={applyingAll || isStreaming}
                            title={`Decline ${secTitle}`}
                            className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                          >
                            Decline
                          </button>
                        </div>
                      </li>
                    );
                  })}
              </ul>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage(input);
            }}
            className="border-t border-slate-200 bg-slate-50/70 p-3.5"
          >
            {typingSuggestions.length > 0 && (
              <div className="mb-2.5 overflow-hidden rounded-xl border border-sky-200 bg-white shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 bg-sky-50/70 px-3 py-1.5 text-[10.5px] font-semibold text-slate-600">
                  <span className="inline-flex items-center gap-1 text-sky-800">
                    <Sparkles className="h-3 w-3 text-sky-600" />
                    Suggestions while typing
                  </span>
                  <span className="text-slate-400">Tab to fill · ↑↓ select</span>
                </div>
                <ul className="divide-y divide-slate-100">
                  {typingSuggestions.map((sug, sIdx) => {
                    const isActive = sIdx === activeSuggestionIdx;
                    return (
                      <li
                        key={sug.id}
                        className={`flex items-center justify-between gap-2 px-3 py-1.5 text-xs transition ${
                          isActive ? "bg-sky-50" : "hover:bg-slate-50"
                        }`}
                      >
                        <button
                          type="button"
                          onMouseEnter={() => setActiveSuggestionIdx(sIdx)}
                          onClick={() => applyTypingSuggestion(sug, false)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                            {sug.category}
                          </span>
                          <span className="truncate font-medium text-slate-800">{sug.text}</span>
                        </button>
                        {sug.mode === "complete" && (
                          <button
                            type="button"
                            onClick={() => applyTypingSuggestion(sug, true)}
                            title="Send this suggestion"
                            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700 hover:bg-sky-100"
                          >
                            <Send className="h-2.5 w-2.5" />
                            Ask
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <div className="rounded-2xl border border-slate-300 bg-white p-3 shadow-xs transition focus-within:border-sky-500 focus-within:ring-2 focus-within:ring-sky-500/20">
              <textarea
                ref={textareaRef}
                rows={3}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setSuggestionsDismissed(false);
                  setActiveSuggestionIdx(0);
                }}
                onKeyDown={(e) => {
                  if (typingSuggestions.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setActiveSuggestionIdx((idx) => (idx + 1) % typingSuggestions.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setActiveSuggestionIdx((idx) => (idx - 1 + typingSuggestions.length) % typingSuggestions.length);
                      return;
                    }
                    if (e.key === "Tab") {
                      e.preventDefault();
                      const chosen = typingSuggestions[activeSuggestionIdx] || typingSuggestions[0];
                      if (chosen) applyTypingSuggestion(chosen, false);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setSuggestionsDismissed(true);
                      return;
                    }
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void sendMessage(input);
                  }
                }}
                placeholder="Ask Rimo to edit skills, summary, experience, move sections, or find India jobs..."
                className="min-h-[96px] max-h-[220px] w-full resize-none bg-transparent text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none"
              />
              <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                <span className="text-[11px] text-slate-400">
                  Press Enter to send · Shift+Enter for new line
                </span>
                <button
                  type="submit"
                  disabled={isStreaming || !input.trim()}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white shadow-2xs transition hover:bg-sky-700 disabled:opacity-40"
                  aria-label="Send message"
                >
                  {isStreaming ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Thinking
                    </>
                  ) : (
                    <>
                      <Send className="h-3.5 w-3.5" />
                      Send
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>
        </>
      )}

      {/* JD TAILORING TAB */}
      {activeTab === "tailor" && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 text-slate-700">
            <div className="flex items-center gap-1.5 font-semibold text-sky-900">
              <Briefcase className="h-4 w-4 text-sky-600" />
              Tailor Resume to a Job Description
            </div>
            <p className="mt-1 text-[11px] text-slate-600">
              Paste a target JD or upload a `.pdf`/`.txt` job posting. We highlight keyword matches from your real experience and strictly warn about missing keywords instead of fabricating skills.
            </p>
          </div>

          <div>
            <label className="mb-1 block font-semibold text-slate-700">Target Role (optional)</label>
            <input
              type="text"
              value={targetRole}
              onChange={(e) => setTargetRole(e.target.value)}
              placeholder="e.g. Senior Backend Engineer"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="font-semibold text-slate-700">Job Description</label>
              <input
                ref={jdFileRef}
                type="file"
                accept=".pdf,.txt,.md"
                onChange={handleJdFileUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => jdFileRef.current?.click()}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-600 hover:underline"
              >
                <FileUp className="h-3 w-3" /> Import JD File
              </button>
            </div>
            <textarea
              rows={7}
              value={jobDescription}
              onChange={(e) => setJobDescription(e.target.value)}
              placeholder="Paste full job description requirements, responsibilities, and preferred tech stack..."
              className="w-full rounded-lg border border-slate-200 p-3 text-xs focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleAnalyzeJd}
              disabled={analyzingJd}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {analyzingJd ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Analyze Keyword Match
            </button>
            <button
              type="button"
              onClick={() =>
                void sendMessage(
                  `Tailor my resume for ${targetRole.trim() || "this job description"} using my existing verified background without fabricating unpossessed skills.`,
                  jobDescription
                )
              }
              disabled={isStreaming || jobDescription.trim().length < 30}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Stage AI Tailoring
            </button>
          </div>

          {jdAnalysis && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-900">Keyword Alignment Score</span>
                <span className="rounded-full bg-sky-100 px-2.5 py-0.5 font-bold text-sky-800">
                  {jdAnalysis.matchScore}%
                </span>
              </div>

              <div>
                <div className="mb-1 text-[11px] font-semibold text-emerald-800">
                  Verified Keywords Present ({jdAnalysis.matchedKeywords.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {jdAnalysis.matchedKeywords.length > 0 ? (
                    jdAnalysis.matchedKeywords.map((kw) => (
                      <span
                        key={kw}
                        className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800"
                      >
                        {kw}
                      </span>
                    ))
                  ) : (
                    <span className="text-slate-500">No direct technical matches detected yet.</span>
                  )}
                </div>
              </div>

              <div>
                <div className="mb-1 text-[11px] font-semibold text-amber-800">
                  Missing JD Keywords (Not auto-added)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {jdAnalysis.missingKeywords.length > 0 ? (
                    jdAnalysis.missingKeywords.map((kw) => (
                      <span
                        key={kw}
                        className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900"
                      >
                        {kw}
                      </span>
                    ))
                  ) : (
                    <span className="text-slate-500">All major JD keywords already appear on your resume!</span>
                  )}
                </div>
              </div>

              {jdAnalysis.guidance.length > 0 && (
                <ul className="space-y-1 border-t border-slate-200 pt-2 text-[11px] text-slate-600">
                  {jdAnalysis.guidance.map((g, i) => (
                    <li key={i}>• {g}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {/* PROPOSALS TAB */}
      {activeTab === "proposals" && (
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {pendingProposals.length > 1 && onApplyAllProposals && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-emerald-950">
                  {pendingProposals.length} Pending Changes — Review Summary
                </span>
                <button
                  type="button"
                  onClick={() => void handleApplyAllClick()}
                  disabled={applyingAll || isStreaming}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  {applyingAll ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="h-3.5 w-3.5" />}
                  Accept All ({pendingProposals.length})
                </button>
              </div>
              <ul className="mt-2 space-y-1 text-[11px] text-emerald-900">
                {pendingProposals
                  .slice()
                  .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
                  .map((prop, idx) => {
                    const secTitle =
                      DEFAULT_SECTION_TITLES[prop.section] ||
                      (prop.section === "template"
                        ? "Template"
                        : prop.section === "sectionOrder"
                          ? "Section Order"
                          : prop.section === "theme"
                            ? "Theme Styling"
                            : prop.section);
                    const firstDiff = describeProposalChanges(prop)[0];
                    return (
                      <li key={prop.proposalId}>
                        <strong>
                          {idx + 1}. {secTitle}:
                        </strong>{" "}
                        {firstDiff?.kind === "added"
                          ? `+ ${firstDiff.after}`
                          : firstDiff?.kind === "removed"
                            ? `Remove ${firstDiff.before}`
                            : firstDiff?.before && firstDiff?.after
                              ? `${firstDiff.label} (${firstDiff.before} → ${firstDiff.after})`
                              : prop.explanation}
                      </li>
                    );
                  })}
              </ul>
            </div>
          )}
          {proposals.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
              No proposals staged yet. Ask the assistant in the Chat tab to edit a section or tailor for a role.
            </div>
          ) : (
            proposals.map((prop) => (
              <ProposalPreviewCard
                key={prop.proposalId}
                proposal={prop}
                onApply={onApplyProposal}
                onReject={onRejectProposal}
              />
            ))
          )}
        </div>
      )}

      <ConfirmModal
        open={confirmClearOpen}
        title="Clear Conversation History"
        description="This removes chat messages for this conversation. Your saved resume and version snapshots will NOT be deleted."
        confirmLabel="Clear Chat"
        danger
        onConfirm={handleClearChat}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </aside>
  );
}
