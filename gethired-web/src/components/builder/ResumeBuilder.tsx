"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bot,
  Check,
  Download,
  Eye,
  EyeOff,
  FileText,
  History,
  LayoutTemplate,
  Loader2,
  Palette,
  PenLine,
  Plus,
  Redo2,
  Save,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import {
  ApiError,
  apiApplyProposal,
  apiCreateResumeVersion,
  apiListProposals,
  apiListResumeVersions,
  apiRejectProposal,
  apiRestoreResumeVersion,
  apiUpdateResume,
} from "@/lib/api/api.service";
import { downloadResumePdf, generateResumePdfBytes } from "@/lib/resume/pdf/export-resume-pdf";
import { renderPdfBytesToImages, type RenderedPdfPage } from "@/lib/resume/pdf/preview-pdf";
import { RESUME_TEMPLATES } from "@/lib/resume/templates";
import {
  DEFAULT_SECTION_TITLES,
  type AiProposal,
  type BuilderResume,
  type ResumeVersion,
  type SectionKey,
} from "@/types/resume";
import { AiAssistantPanel } from "./AiAssistantPanel";
import { VersionHistoryDrawer } from "./VersionHistoryDrawer";

interface ResumeBuilderProps {
  initialResume: BuilderResume;
  initialPrompt?: string;
}

const MAX_UNDO_HISTORY = 50;

const OPTIONAL_SECTIONS: Array<{ key: string; label: string }> = [
  { key: "internships", label: "Internships" },
  { key: "certifications", label: "Certifications" },
  { key: "languages", label: "Languages" },
  { key: "achievements", label: "Achievements" },
  { key: "interests", label: "Interests" },
  { key: "references", label: "References" },
];

export function ResumeBuilder({ initialResume, initialPrompt }: ResumeBuilderProps) {
  const [resume, setResume] = useState<BuilderResume>(initialResume);
  const [activeSection, setActiveSection] = useState<SectionKey>("personal");
  const [saveState, setSaveState] = useState<"saved" | "saving" | "unsaved" | "error">("saved");
  const [exportingPdf, setExportingPdf] = useState(false);

  // AI-First Studio Drawers / Panels (Rimo + Live PDF primary; Manual Editor toggleable)
  const [aiPanelOpen, setAiPanelOpen] = useState(true);
  const [manualEditorOpen, setManualEditorOpen] = useState(false);
  const [templateDrawerOpen, setTemplateDrawerOpen] = useState(false);
  const [themeDrawerOpen, setThemeDrawerOpen] = useState(false);
  const [versionDrawerOpen, setVersionDrawerOpen] = useState(false);
  const [mobileView, setMobileView] = useState<"editor" | "preview" | "ai">("ai");

  // AI Proposals & Versions
  const [proposals, setProposals] = useState<AiProposal[]>([]);
  const [versions, setVersions] = useState<ResumeVersion[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);

  // Live @react-pdf/renderer + pdfjs-dist preview
  const [previewPages, setPreviewPages] = useState<RenderedPdfPage[]>([]);
  const [renderingPreview, setRenderingPreview] = useState(false);
  const [previewRevision, setPreviewRevision] = useState(0);

  // 50-state Undo / Redo stacks & Autosave tracking
  const pastRef = useRef<BuilderResume[]>([]);
  const futureRef = useRef<BuilderResume[]>([]);
  const savedSnapshotRef = useRef<BuilderResume>(initialResume);
  const resumeRef = useRef<BuilderResume>(initialResume);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlightRef = useRef(false);
  const savePromiseRef = useRef<Promise<void> | null>(null);
  const syncEpochRef = useRef(0);
  const inFlightProposalsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    resumeRef.current = resume;
  }, [resume]);

  const loadVersions = useCallback(async () => {
    setLoadingVersions(true);
    try {
      const list = await apiListResumeVersions(initialResume.id);
      setVersions(list);
    } catch {
      // ignore on initial silent fetch
    } finally {
      setLoadingVersions(false);
    }
  }, [initialResume.id]);

  const loadProposals = useCallback(async () => {
    try {
      const list = await apiListProposals(initialResume.id);
      if (list.length > 0) {
        setProposals((prev) => {
          const byId = new Map<string, AiProposal>();
          for (const item of list) byId.set(item.proposalId, item);
          for (const item of prev) {
            if (!byId.has(item.proposalId)) byId.set(item.proposalId, item);
          }
          return Array.from(byId.values());
        });
      }
    } catch {
      // ignore on initial silent fetch
    }
  }, [initialResume.id]);

  useEffect(() => {
    void loadVersions();
    void loadProposals();
  }, [loadVersions, loadProposals]);

  // Live PDF preview via existing @react-pdf/renderer + pdfjs-dist pipeline
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setRenderingPreview(true);
      try {
        const bytes = await generateResumePdfBytes(resume);
        const pages = await renderPdfBytesToImages(bytes, 1.55);
        if (!cancelled) {
          setPreviewPages(pages);
        }
      } catch (err) {
        if (!cancelled) {
          console.error("[PreviewPDF] Error rendering preview:", err);
        }
      } finally {
        if (!cancelled) setRenderingPreview(false);
      }
    }, 280);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [resume, previewRevision]);

  const flushAutosave = useCallback(async (overrideNext?: BuilderResume) => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const target = overrideNext ?? resumeRef.current;
    if (JSON.stringify(target) === JSON.stringify(savedSnapshotRef.current)) {
      setSaveState("saved");
      return;
    }
    if (savePromiseRef.current) {
      await savePromiseRef.current;
      return;
    }
    saveInFlightRef.current = true;
    const epoch = syncEpochRef.current;
    setSaveState("saving");
    const run = (async () => {
      try {
        const fresh = await apiUpdateResume(savedSnapshotRef.current, target);
        if (syncEpochRef.current === epoch) {
          savedSnapshotRef.current = fresh;
          setSaveState("saved");
        }
      } catch {
        if (syncEpochRef.current === epoch) {
          setSaveState("error");
        }
      } finally {
        saveInFlightRef.current = false;
        savePromiseRef.current = null;
      }
    })();
    savePromiseRef.current = run;
    await run;
  }, []);

  const commitChange = useCallback(
    (updater: (prev: BuilderResume) => BuilderResume) => {
      setResume((prev) => {
        const next = updater(prev);
        pastRef.current = [...pastRef.current.slice(-(MAX_UNDO_HISTORY - 1)), prev];
        futureRef.current = [];
        setSaveState("unsaved");
        if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = setTimeout(() => {
          void flushAutosave(next);
        }, 900);
        return next;
      });
    },
    [flushAutosave]
  );

  const handleUndo = useCallback(() => {
    if (pastRef.current.length === 0) return;
    const prev = pastRef.current[pastRef.current.length - 1];
    pastRef.current = pastRef.current.slice(0, -1);
    futureRef.current = [resumeRef.current, ...futureRef.current.slice(0, MAX_UNDO_HISTORY - 1)];
    setResume(prev);
    setPreviewRevision((r) => r + 1);
    setSaveState("unsaved");
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(() => {
      void flushAutosave(prev);
    }, 600);
    toast.success("Undid last change");
  }, [flushAutosave]);

  const handleRedo = useCallback(() => {
    if (futureRef.current.length === 0) return;
    const next = futureRef.current[0];
    futureRef.current = futureRef.current.slice(1);
    pastRef.current = [...pastRef.current.slice(-(MAX_UNDO_HISTORY - 1)), resumeRef.current];
    setResume(next);
    setPreviewRevision((r) => r + 1);
    setSaveState("unsaved");
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(() => {
      void flushAutosave(next);
    }, 600);
    toast.success("Redid change");
  }, [flushAutosave]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (isTextInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndo, handleRedo]);

  // Apply AI Proposal -> updates DB + pushes prior state onto Undo stack + refreshes PDF
  const handleApplyProposal = useCallback(
    async (proposalId: string, force = false): Promise<{ conflict?: boolean } | void> => {
      if (inFlightProposalsRef.current.has(proposalId)) return;
      inFlightProposalsRef.current.add(proposalId);
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      try {
        if (savePromiseRef.current) {
          await savePromiseRef.current.catch(() => undefined);
        }
        syncEpochRef.current += 1;
        const res = await apiApplyProposal(resumeRef.current.id, proposalId, force);
        pastRef.current = [...pastRef.current.slice(-(MAX_UNDO_HISTORY - 1)), resumeRef.current];
        futureRef.current = [];
        savedSnapshotRef.current = res.resume;
        setResume(res.resume);
        setSaveState("saved");
        setPreviewRevision((r) => r + 1);
        setProposals((prev) => prev.map((p) => (p.proposalId === proposalId ? res.proposal : p)));
        void loadVersions();
        toast.success(`Applied changes (${res.proposal.section}) & refreshed PDF`);
      } catch (err) {
        if (err instanceof ApiError && err.code === "VERSION_CONFLICT") {
          return { conflict: true };
        }
        toast.error(err instanceof ApiError ? err.message : "Could not apply proposal.");
      } finally {
        inFlightProposalsRef.current.delete(proposalId);
      }
    },
    [loadVersions]
  );

  const handleRejectProposal = useCallback(async (proposalId: string) => {
    if (inFlightProposalsRef.current.has(proposalId)) return;
    inFlightProposalsRef.current.add(proposalId);
    try {
      const res = await apiRejectProposal(resumeRef.current.id, proposalId);
      setProposals((prev) => prev.map((p) => (p.proposalId === proposalId ? res.proposal : p)));
      toast.success("Proposal declined");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not decline proposal.");
    } finally {
      inFlightProposalsRef.current.delete(proposalId);
    }
  }, []);

  const handleApplyAllProposals = useCallback(
    async (pendingIds: string[]) => {
      if (pendingIds.length === 0) return;
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      if (savePromiseRef.current) {
        await savePromiseRef.current.catch(() => undefined);
      }
      syncEpochRef.current += 1;
      pastRef.current = [...pastRef.current.slice(-(MAX_UNDO_HISTORY - 1)), resumeRef.current];
      futureRef.current = [];

      let latestResume = resumeRef.current;
      let appliedCount = 0;

      for (let idx = 0; idx < pendingIds.length; idx += 1) {
        const pid = pendingIds[idx];
        if (inFlightProposalsRef.current.has(pid)) continue;
        inFlightProposalsRef.current.add(pid);
        try {
          const res = await apiApplyProposal(resumeRef.current.id, pid, idx > 0);
          latestResume = res.resume;
          resumeRef.current = res.resume;
          savedSnapshotRef.current = res.resume;
          setProposals((prev) => prev.map((p) => (p.proposalId === pid ? res.proposal : p)));
          appliedCount += 1;
        } catch (err) {
          if (err instanceof ApiError && err.code === "VERSION_CONFLICT" && idx === 0) {
            toast.error("Resume changed since proposals were generated. Review conflict on the first card.");
            break;
          }
          toast.error(err instanceof ApiError ? err.message : "Could not apply all staged proposals.");
          break;
        } finally {
          inFlightProposalsRef.current.delete(pid);
        }
      }

      if (appliedCount > 0) {
        setResume(latestResume);
        setSaveState("saved");
        setPreviewRevision((r) => r + 1);
        void loadVersions();
        toast.success(`Applied ${appliedCount} change${appliedCount === 1 ? "" : "s"} & refreshed PDF`);
      }
    },
    [loadVersions]
  );

  const handleRestoreVersion = useCallback(
    async (versionId: string) => {
      try {
        if (autosaveTimerRef.current) {
          clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        const res = await apiRestoreResumeVersion(resumeRef.current.id, versionId);
        pastRef.current = [...pastRef.current.slice(-(MAX_UNDO_HISTORY - 1)), resumeRef.current];
        futureRef.current = [];
        savedSnapshotRef.current = res.resume;
        setResume(res.resume);
        setSaveState("saved");
        setPreviewRevision((r) => r + 1);
        void loadVersions();
        setVersionDrawerOpen(false);
        toast.success("Version restored & PDF updated!");
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Failed to restore version.");
      }
    },
    [loadVersions]
  );

  const handleCreateCheckpoint = useCallback(
    async (label: string) => {
      try {
        await flushAutosave();
        await apiCreateResumeVersion(resumeRef.current.id, label, "User manual checkpoint");
        await loadVersions();
        toast.success("Snapshot saved");
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Could not save snapshot.");
      }
    },
    [flushAutosave, loadVersions]
  );

  const handleDownloadPdf = async () => {
    setExportingPdf(true);
    try {
      await downloadResumePdf(resume);
      toast.success("PDF exported using GetHired template engine!");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "PDF export failed.");
    } finally {
      setExportingPdf(false);
    }
  };

  const sectionLabel = (key: string) =>
    resume.sectionTitles?.[key] ||
    DEFAULT_SECTION_TITLES[key] ||
    resume.customSections.find((c) => c.id === key)?.title ||
    key;

  const moveSection = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= resume.sectionOrder.length) return;
    commitChange((prev) => {
      const nextOrder = [...prev.sectionOrder];
      const [moved] = nextOrder.splice(index, 1);
      nextOrder.splice(nextIdx, 0, moved);
      return { ...prev, sectionOrder: nextOrder };
    });
  };

  const toggleHideSection = (key: string) => {
    commitChange((prev) => {
      const exists = prev.hiddenSections.includes(key);
      return {
        ...prev,
        hiddenSections: exists
          ? prev.hiddenSections.filter((s) => s !== key)
          : [...prev.hiddenSections, key],
      };
    });
  };

  const addSectionKey = (key: string) => {
    if (!resume.sectionOrder.includes(key)) {
      commitChange((prev) => ({
        ...prev,
        sectionOrder: [...prev.sectionOrder, key],
        hiddenSections: prev.hiddenSections.filter((s) => s !== key),
      }));
    }
    setActiveSection(key);
  };

  const pendingCount = proposals.filter((p) => p.status === "pending").length;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-100 text-slate-900">
      {/* Studio Top Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5 shadow-2xs">
        <div className="flex items-center gap-3">
          <Link
            href="/resumes"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            title="Back to resumes"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <input
            type="text"
            value={resume.title}
            onChange={(e) => commitChange((prev) => ({ ...prev, title: e.target.value }))}
            aria-label="Resume title"
            className="w-48 rounded-lg border border-transparent px-2 py-1 text-sm font-bold text-slate-900 hover:border-slate-200 focus:border-sky-500 focus:outline-none sm:w-64"
          />
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
              saveState === "saved"
                ? "bg-emerald-50 text-emerald-700"
                : saveState === "saving"
                ? "bg-sky-50 text-sky-700"
                : saveState === "error"
                ? "bg-rose-50 text-rose-700"
                : "bg-amber-50 text-amber-700"
            }`}
          >
            {saveState === "saved"
              ? "Saved"
              : saveState === "saving"
              ? "Saving..."
              : saveState === "error"
              ? "Save Error"
              : "Unsaved"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            <button
              type="button"
              onClick={handleUndo}
              disabled={pastRef.current.length === 0}
              title="Undo (Ctrl+Z)"
              className="rounded-md p-1.5 text-slate-600 hover:bg-white disabled:opacity-35"
            >
              <Undo2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={futureRef.current.length === 0}
              title="Redo (Ctrl+Y)"
              className="rounded-md p-1.5 text-slate-600 hover:bg-white disabled:opacity-35"
            >
              <Redo2 className="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => void flushAutosave()}
            className="hidden items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 sm:inline-flex"
          >
            <Save className="h-3.5 w-3.5" /> Save
          </button>

          <button
            type="button"
            onClick={() => setTemplateDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <LayoutTemplate className="h-3.5 w-3.5 text-sky-600" />
            <span>Template: {resume.templateId}</span>
          </button>

          <button
            type="button"
            onClick={() => setThemeDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Palette className="h-3.5 w-3.5 text-violet-600" /> Theme
          </button>

          <button
            type="button"
            onClick={() => {
              void loadVersions();
              setVersionDrawerOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <History className="h-3.5 w-3.5 text-amber-600" />
            Versions ({versions.length})
          </button>

          <button
            type="button"
            onClick={() => {
              setManualEditorOpen((v) => !v);
              setMobileView("editor");
            }}
            className={`hidden items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition lg:inline-flex ${
              manualEditorOpen
                ? "border border-slate-300 bg-slate-900 text-white"
                : "border border-slate-200 text-slate-700 hover:bg-slate-50"
            }`}
          >
            <PenLine className="h-3.5 w-3.5" />
            {manualEditorOpen ? "Hide Manual Editor" : "Edit Manually"}
          </button>

          <button
            type="button"
            onClick={() => {
              setAiPanelOpen((v) => !v);
              setMobileView("ai");
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              aiPanelOpen
                ? "bg-sky-700 text-white shadow-xs"
                : "bg-sky-50 text-sky-700 border border-sky-200 hover:bg-sky-100"
            }`}
          >
            <Bot className="h-3.5 w-3.5" />
            Rimo AI
            {pendingCount > 0 && (
              <span className="rounded-full bg-amber-400 px-1.5 py-0.2 text-[10px] font-bold text-slate-950">
                {pendingCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={exportingPdf}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {exportingPdf ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Export PDF
          </button>
        </div>
      </header>

      {/* Mobile Tab Switcher (AI-First order) */}
      <div className="grid grid-cols-3 border-b border-slate-200 bg-white text-xs font-semibold lg:hidden">
        <button
          type="button"
          onClick={() => {
            setAiPanelOpen(true);
            setMobileView("ai");
          }}
          className={`py-2 ${mobileView === "ai" ? "border-b-2 border-sky-600 text-sky-700" : "text-slate-500"}`}
        >
          Rimo AI
        </button>
        <button
          type="button"
          onClick={() => setMobileView("preview")}
          className={`py-2 ${mobileView === "preview" ? "border-b-2 border-sky-600 text-sky-700" : "text-slate-500"}`}
        >
          PDF Preview
        </button>
        <button
          type="button"
          onClick={() => setMobileView("editor")}
          className={`py-2 ${mobileView === "editor" ? "border-b-2 border-sky-600 text-sky-700" : "text-slate-500"}`}
        >
          Manual Editor
        </button>
      </div>

      {/* Main Studio: AI-First (Live PDF + Rimo) with Toggleable Manual Form Editor */}
      <div className="flex flex-1 overflow-hidden">
        {/* Column 1: Section Outline Sidebar (shown on demand) */}
        <aside
          className={`${
            mobileView === "editor" ? "flex" : manualEditorOpen ? "hidden lg:flex" : "hidden"
          } ${aiPanelOpen ? "w-44 xl:w-48" : "w-56"} shrink-0 flex-col border-r border-slate-200 bg-white overflow-y-auto p-3`}
        >
          <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Sections
          </div>
          <div className="space-y-1">
            {resume.sectionOrder.map((key, idx) => {
              const isHidden = resume.hiddenSections.includes(key);
              const isActive = activeSection === key;
              return (
                <div
                  key={key}
                  className={`group flex items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium cursor-pointer transition ${
                    isActive
                      ? "bg-sky-50 text-sky-800 border border-sky-200"
                      : "text-slate-700 hover:bg-slate-50 border border-transparent"
                  }`}
                  onClick={() => setActiveSection(key)}
                >
                  <span className={`truncate ${isHidden ? "line-through text-slate-400" : ""}`}>
                    {sectionLabel(key)}
                  </span>
                  <div
                    className="flex items-center gap-0.5 opacity-70 group-hover:opacity-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => moveSection(idx, -1)}
                      disabled={idx === 0}
                      className="rounded p-0.5 hover:bg-slate-200 disabled:opacity-25"
                      title="Move up"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveSection(idx, 1)}
                      disabled={idx === resume.sectionOrder.length - 1}
                      className="rounded p-0.5 hover:bg-slate-200 disabled:opacity-25"
                      title="Move down"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    {key !== "personal" && (
                      <button
                        type="button"
                        onClick={() => toggleHideSection(key)}
                        className="rounded p-0.5 hover:bg-slate-200"
                        title={isHidden ? "Show in PDF" : "Hide from PDF"}
                      >
                        {isHidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-5 border-t border-slate-100 pt-3">
            <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Add Section
            </div>
            <div className="flex flex-wrap gap-1.5">
              {OPTIONAL_SECTIONS.filter((s) => !resume.sectionOrder.includes(s.key)).map((s) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => addSectionKey(s.key)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-sky-50 hover:text-sky-700"
                >
                  <Plus className="h-3 w-3" /> {s.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  const customId = `custom-${Date.now()}`;
                  commitChange((prev) => ({
                    ...prev,
                    sectionOrder: [...prev.sectionOrder, customId],
                    customSections: [
                      ...prev.customSections,
                      { id: customId, title: "Publications", content: "", items: [] },
                    ],
                  }));
                  setActiveSection(customId);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-dashed border-sky-300 bg-sky-50/50 px-2 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-100"
              >
                <Plus className="h-3 w-3" /> Custom
              </button>
            </div>
          </div>
        </aside>

        {/* Column 2: Active Section Form Editor (shown on demand) */}
        <section
          className={`${
            mobileView === "editor" ? "block" : manualEditorOpen ? "hidden lg:block" : "hidden"
          } flex-1 ${aiPanelOpen ? "min-w-[230px] p-4" : "min-w-[300px] p-5"} overflow-y-auto bg-white border-r border-slate-200`}
        >
          <SectionFormEditor
            resume={resume}
            activeSection={activeSection}
            onCommit={commitChange}
          />
        </section>

        {/* Column 3: Live A4 PDF Preview (@react-pdf/renderer + pdfjs-dist) */}
        <section
          className={`${
            mobileView === "preview" ? "flex" : "hidden lg:flex"
          } ${
            !manualEditorOpen
              ? "flex-1 p-5"
              : aiPanelOpen
                ? "w-full lg:w-[340px] xl:w-[390px] 2xl:w-[440px] p-3 shrink-0"
                : "w-full lg:w-[430px] xl:w-[490px] p-4 shrink-0"
          } flex-col bg-slate-200/80 overflow-y-auto`}
        >
          <div className={!manualEditorOpen ? "mx-auto w-full max-w-[720px]" : ""}>
          <div className="mb-3 flex items-center justify-between text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
              <FileText className="h-3.5 w-3.5 text-sky-600" />
              Live PDF Preview ({previewPages.length || 1} page{previewPages.length === 1 ? "" : "s"})
            </span>
            {renderingPreview && (
              <span className="inline-flex items-center gap-1 text-[11px] text-sky-700">
                <Loader2 className="h-3 w-3 animate-spin" /> Rendering vector PDF...
              </span>
            )}
          </div>

          <div className="space-y-4">
            {previewPages.length > 0 ? (
              previewPages.map((pg) => (
                <div key={pg.pageNumber} className="overflow-hidden rounded-lg border border-slate-300 bg-white shadow-md">
                  <img
                    src={pg.dataUrl}
                    alt={`Resume page ${pg.pageNumber}`}
                    className="h-auto w-full block"
                  />
                </div>
              ))
            ) : (
              <div className="flex h-96 flex-col items-center justify-center rounded-lg border border-slate-300 bg-white p-6 text-center text-xs text-slate-500 shadow-xs">
                <Loader2 className="h-5 w-5 animate-spin text-sky-600 mb-2" />
                Compiling A4 vector PDF via @react-pdf/renderer...
              </div>
            )}
          </div>
          </div>
        </section>

        {/* Collapsible Right Panel: Rimo AI Resume Agent */}
        {aiPanelOpen && (
          <div className={`${mobileView === "ai" ? "flex w-full" : "hidden lg:flex"} h-full shrink-0`}>
            <AiAssistantPanel
              resumeId={resume.id}
              resumeTitle={resume.title}
              resume={resume}
              initialPrompt={initialPrompt}
              proposals={proposals}
              onProposalsChange={setProposals}
              onApplyProposal={handleApplyProposal}
              onApplyAllProposals={handleApplyAllProposals}
              onRejectProposal={handleRejectProposal}
              onClose={() => {
                setAiPanelOpen(false);
                if (mobileView === "ai") setMobileView("preview");
              }}
            />
          </div>
        )}
      </div>

      {/* Template Picker Drawer */}
      {templateDrawerOpen && (
        <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/40 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">Resume Templates</h2>
                <p className="text-xs text-slate-500">All templates preserve your existing content and export clean PDFs.</p>
              </div>
              <button
                type="button"
                onClick={() => setTemplateDrawerOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {RESUME_TEMPLATES.map((tpl) => {
                const selected = resume.templateId === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => {
                      commitChange((prev) => ({
                        ...prev,
                        templateId: tpl.id,
                        theme: { ...prev.theme, primaryColor: tpl.defaultAccent },
                      }));
                      setTemplateDrawerOpen(false);
                      toast.success(`Switched template to ${tpl.name}`);
                    }}
                    className={`w-full rounded-xl border p-3.5 text-left transition ${
                      selected
                        ? "border-sky-500 bg-sky-50/70"
                        : "border-slate-200 hover:border-sky-300 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900">{tpl.name}</span>
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                          {tpl.layout}
                        </span>
                        {selected && <Check className="h-4 w-4 text-sky-600" />}
                      </div>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-600">{tpl.description}</p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Theme Customizer Drawer */}
      {themeDrawerOpen && (
        <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/40 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-sm flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-bold text-slate-900">Typography & Spacing</h2>
              <button
                type="button"
                onClick={() => setThemeDrawerOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">Accent Color</label>
                  <input
                    type="color"
                    value={resume.theme.primaryColor}
                    onChange={(e) =>
                      commitChange((prev) => ({
                        ...prev,
                        theme: { ...prev.theme, primaryColor: e.target.value },
                      }))
                    }
                    className="h-9 w-20 cursor-pointer rounded border border-slate-200"
                  />
                </div>
                <div>
                  <label className="mb-1 flex items-center justify-between font-semibold text-slate-700">
                    <span>Heading Color</span>
                    {resume.theme.headingColor && (
                      <button
                        type="button"
                        onClick={() =>
                          commitChange((prev) => {
                            const nextTheme = { ...prev.theme };
                            delete nextTheme.headingColor;
                            return { ...prev, theme: nextTheme };
                          })
                        }
                        className="text-[10px] font-normal text-sky-600 hover:underline"
                      >
                        Reset
                      </button>
                    )}
                  </label>
                  <input
                    type="color"
                    value={resume.theme.headingColor || resume.theme.primaryColor}
                    onChange={(e) =>
                      commitChange((prev) => ({
                        ...prev,
                        theme: { ...prev.theme, headingColor: e.target.value },
                      }))
                    }
                    className="h-9 w-20 cursor-pointer rounded border border-slate-200"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700">Body Font Family</label>
                <select
                  value={resume.theme.fontFamily}
                  onChange={(e) =>
                    commitChange((prev) => ({
                      ...prev,
                      theme: { ...prev.theme, fontFamily: e.target.value },
                    }))
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                >
                  <option value="Plus Jakarta Sans">Plus Jakarta Sans (Clean Sans-Serif)</option>
                  <option value="Helvetica">Helvetica (Classic Sans-Serif)</option>
                  <option value="Inter">Inter (Modern Sans-Serif)</option>
                  <option value="Times New Roman">Times New Roman (Academic Serif)</option>
                  <option value="Georgia">Georgia (Editorial Serif)</option>
                  <option value="Garamond">Garamond (Executive Serif)</option>
                  <option value="Courier">Courier (Developer Monospace)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700">Heading Font Family</label>
                <select
                  value={resume.theme.headingFont || resume.theme.fontFamily}
                  onChange={(e) =>
                    commitChange((prev) => ({
                      ...prev,
                      theme: { ...prev.theme, headingFont: e.target.value },
                    }))
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                >
                  <option value="Plus Jakarta Sans">Plus Jakarta Sans (Clean Sans-Serif)</option>
                  <option value="Helvetica">Helvetica (Classic Sans-Serif)</option>
                  <option value="Inter">Inter (Modern Sans-Serif)</option>
                  <option value="Times New Roman">Times New Roman (Academic Serif)</option>
                  <option value="Georgia">Georgia (Editorial Serif)</option>
                  <option value="Garamond">Garamond (Executive Serif)</option>
                  <option value="Courier">Courier (Developer Monospace)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 flex justify-between font-semibold text-slate-700">
                  <span>Base Font Size</span>
                  <span>{resume.theme.fontSize}pt</span>
                </label>
                <input
                  type="range"
                  min={8.5}
                  max={12}
                  step={0.5}
                  value={resume.theme.fontSize}
                  onChange={(e) =>
                    commitChange((prev) => ({
                      ...prev,
                      theme: { ...prev.theme, fontSize: Number(e.target.value) },
                    }))
                  }
                  className="w-full"
                />
              </div>

              <div>
                <label className="mb-1 flex justify-between font-semibold text-slate-700">
                  <span>Page Margin</span>
                  <span>{resume.theme.margin}pt</span>
                </label>
                <input
                  type="range"
                  min={18}
                  max={44}
                  step={2}
                  value={resume.theme.margin}
                  onChange={(e) =>
                    commitChange((prev) => ({
                      ...prev,
                      theme: { ...prev.theme, margin: Number(e.target.value) },
                    }))
                  }
                  className="w-full"
                />
              </div>

              <div>
                <label className="mb-1 flex justify-between font-semibold text-slate-700">
                  <span>Section Spacing</span>
                  <span>{resume.theme.sectionSpacing}pt</span>
                </label>
                <input
                  type="range"
                  min={6}
                  max={18}
                  step={1}
                  value={resume.theme.sectionSpacing}
                  onChange={(e) =>
                    commitChange((prev) => ({
                      ...prev,
                      theme: { ...prev.theme, sectionSpacing: Number(e.target.value) },
                    }))
                  }
                  className="w-full"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      <VersionHistoryDrawer
        open={versionDrawerOpen}
        versions={versions}
        currentResume={resume}
        loading={loadingVersions}
        onClose={() => setVersionDrawerOpen(false)}
        onCreateCheckpoint={handleCreateCheckpoint}
        onRestoreVersion={handleRestoreVersion}
      />
    </div>
  );
}

// ---------- Section Form Editor (Center Studio Column) ----------

function SectionFormEditor({
  resume,
  activeSection,
  onCommit,
}: {
  resume: BuilderResume;
  activeSection: SectionKey;
  onCommit: (updater: (prev: BuilderResume) => BuilderResume) => void;
}) {
  const [skillInput, setSkillInput] = useState("");
  const [skillCategory, setSkillCategory] = useState("backend");

  if (activeSection === "personal") {
    const fields: Array<{ key: keyof BuilderResume["personal"]; label: string; placeholder: string }> = [
      { key: "fullName", label: "Full Name", placeholder: "Alex Rivera" },
      { key: "jobTitle", label: "Headline / Target Title", placeholder: "Backend Software Engineer" },
      { key: "email", label: "Email", placeholder: "alex@example.com" },
      { key: "phone", label: "Phone", placeholder: "+1 (555) 234-5678" },
      { key: "location", label: "Location", placeholder: "San Francisco, CA" },
      { key: "linkedin", label: "LinkedIn URL", placeholder: "https://linkedin.com/in/..." },
      { key: "github", label: "GitHub URL", placeholder: "https://github.com/..." },
      { key: "website", label: "Portfolio / Website", placeholder: "https://..." },
    ];
    return (
      <div className="space-y-4">
        <h2 className="text-base font-bold text-slate-900">Personal Information</h2>
        <div className="grid gap-3.5 sm:grid-cols-2">
          {fields.map((f) => (
            <div key={f.key} className={f.key === "fullName" || f.key === "jobTitle" ? "sm:col-span-2" : ""}>
              <label className="mb-1 block text-xs font-semibold text-slate-600">{f.label}</label>
              <input
                type="text"
                value={String(resume.personal[f.key] || "")}
                placeholder={f.placeholder}
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    personal: { ...prev.personal, [f.key]: e.target.value },
                  }))
                }
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-sky-500 focus:outline-none"
              />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (activeSection === "summary") {
    return (
      <div className="space-y-3">
        <h2 className="text-base font-bold text-slate-900">Professional Summary</h2>
        <p className="text-xs text-slate-500">
          Tip: Ask the AI Assistant to rewrite your summary for ATS alignment or a specific backend/frontend role.
        </p>
        <textarea
          rows={7}
          value={resume.summary}
          onChange={(e) => onCommit((prev) => ({ ...prev, summary: e.target.value }))}
          placeholder="Concise overview of your core engineering strengths and domain outcomes..."
          className="w-full rounded-xl border border-slate-200 p-3 text-xs leading-relaxed focus:border-sky-500 focus:outline-none"
        />
      </div>
    );
  }

  if (activeSection === "skills") {
    return (
      <div className="space-y-4">
        <h2 className="text-base font-bold text-slate-900">Skills</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const additions = skillInput
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            if (additions.length === 0) return;
            onCommit((prev) => {
              const groups = [...prev.skills];
              const existingIdx = groups.findIndex((g) => g.name.toLowerCase() === skillCategory.toLowerCase());
              if (existingIdx >= 0) {
                const current = groups[existingIdx].skills;
                const merged = Array.from(new Set([...current, ...additions]));
                groups[existingIdx] = { ...groups[existingIdx], skills: merged };
              } else {
                groups.push({ id: skillCategory, name: skillCategory, skills: additions });
              }
              return { ...prev, skills: groups };
            });
            setSkillInput("");
          }}
          className="flex flex-wrap gap-2"
        >
          <select
            value={skillCategory}
            onChange={(e) => setSkillCategory(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs"
          >
            <option value="languages">Languages</option>
            <option value="frontend">Frontend</option>
            <option value="backend">Backend</option>
            <option value="database">Database</option>
            <option value="cloud">Cloud</option>
            <option value="devops">DevOps</option>
            <option value="tools">Tools</option>
          </select>
          <input
            type="text"
            value={skillInput}
            onChange={(e) => setSkillInput(e.target.value)}
            placeholder="Add comma-separated skills (e.g. Python, TypeScript)"
            className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-sky-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-700"
          >
            Add
          </button>
        </form>

        <div className="space-y-3">
          {resume.skills.map((grp) => (
            <div key={grp.id} className="rounded-xl border border-slate-200 p-3">
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-600">{grp.name}</div>
              <div className="flex flex-wrap gap-1.5">
                {grp.skills.map((sk) => (
                  <span
                    key={sk}
                    className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-800"
                  >
                    {sk}
                    <button
                      type="button"
                      onClick={() =>
                        onCommit((prev) => ({
                          ...prev,
                          skills: prev.skills
                            .map((g) =>
                              g.id === grp.id ? { ...g, skills: g.skills.filter((item) => item !== sk) } : g
                            )
                            .filter((g) => g.skills.length > 0),
                        }))
                      }
                      className="text-slate-400 hover:text-rose-600"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (activeSection === "experience" || activeSection === "internships") {
    const isInternTab = activeSection === "internships";
    const items = resume.experience.filter((e) =>
      isInternTab
        ? /intern/i.test(`${e.employmentType || ""} ${e.jobTitle}`)
        : !/intern/i.test(`${e.employmentType || ""} ${e.jobTitle}`)
    );
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">
            {isInternTab ? "Internships" : "Work Experience"}
          </h2>
          <button
            type="button"
            onClick={() =>
              onCommit((prev) => ({
                ...prev,
                experience: [
                  ...prev.experience,
                  {
                    id: `tmp-exp-${Date.now()}`,
                    jobTitle: isInternTab ? "Software Engineering Intern" : "Software Engineer",
                    company: "Company Name",
                    location: "Remote",
                    startDate: "2024-01",
                    endDate: "",
                    isCurrent: true,
                    employmentType: isInternTab ? "Internship" : "Full-time",
                    description: "",
                    bullets: [""],
                  },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
          >
            <Plus className="h-3.5 w-3.5" /> Add Role
          </button>
        </div>

        {items.map((exp) => (
          <div key={exp.id} className="space-y-3 rounded-xl border border-slate-200 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800">{exp.jobTitle || "New Role"}</span>
              <button
                type="button"
                onClick={() =>
                  onCommit((prev) => ({
                    ...prev,
                    experience: prev.experience.filter((item) => item.id !== exp.id),
                  }))
                }
                className="text-slate-400 hover:text-rose-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <input
                type="text"
                value={exp.jobTitle}
                placeholder="Job Title"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    experience: prev.experience.map((x) =>
                      x.id === exp.id ? { ...x, jobTitle: e.target.value } : x
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
              <input
                type="text"
                value={exp.company}
                placeholder="Company"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    experience: prev.experience.map((x) =>
                      x.id === exp.id ? { ...x, company: e.target.value } : x
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
              <input
                type="text"
                value={exp.startDate}
                placeholder="Start (YYYY-MM)"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    experience: prev.experience.map((x) =>
                      x.id === exp.id ? { ...x, startDate: e.target.value } : x
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
              <input
                type="text"
                value={exp.endDate}
                disabled={exp.isCurrent}
                placeholder={exp.isCurrent ? "Present" : "End (YYYY-MM)"}
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    experience: prev.experience.map((x) =>
                      x.id === exp.id ? { ...x, endDate: e.target.value } : x
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs disabled:bg-slate-100"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={exp.isCurrent}
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    experience: prev.experience.map((x) =>
                      x.id === exp.id ? { ...x, isCurrent: e.target.checked } : x
                    ),
                  }))
                }
              />
              Currently working here
            </label>
            <textarea
              rows={4}
              value={(exp.bullets.length ? exp.bullets : exp.description.split("\n")).join("\n")}
              placeholder="One achievement bullet per line..."
              onChange={(e) => {
                const lines = e.target.value.split(/\r?\n/);
                onCommit((prev) => ({
                  ...prev,
                  experience: prev.experience.map((x) =>
                    x.id === exp.id ? { ...x, bullets: lines, description: lines.join("\n") } : x
                  ),
                }));
              }}
              className="w-full rounded-lg border border-slate-200 p-2.5 text-xs focus:border-sky-500 focus:outline-none"
            />
          </div>
        ))}
      </div>
    );
  }

  if (activeSection === "projects") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">Projects</h2>
          <button
            type="button"
            onClick={() =>
              onCommit((prev) => ({
                ...prev,
                projects: [
                  ...prev.projects,
                  {
                    id: `tmp-proj-${Date.now()}`,
                    title: "New Project",
                    role: "",
                    link: "",
                    startDate: "",
                    endDate: "",
                    isOngoing: false,
                    description: "",
                    bullets: [""],
                    technologies: [],
                  },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
          >
            <Plus className="h-3.5 w-3.5" /> Add Project
          </button>
        </div>

        {resume.projects.map((proj) => (
          <div key={proj.id} className="space-y-2.5 rounded-xl border border-slate-200 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">{proj.title}</span>
              <button
                type="button"
                onClick={() =>
                  onCommit((prev) => ({
                    ...prev,
                    projects: prev.projects.filter((p) => p.id !== proj.id),
                  }))
                }
                className="text-slate-400 hover:text-rose-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <input
              type="text"
              value={proj.title}
              placeholder="Project Title"
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  projects: prev.projects.map((p) =>
                    p.id === proj.id ? { ...p, title: e.target.value } : p
                  ),
                }))
              }
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
            />
            <input
              type="text"
              value={proj.technologies.join(", ")}
              placeholder="Technologies (comma separated, e.g. React, PostgreSQL)"
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  projects: prev.projects.map((p) =>
                    p.id === proj.id
                      ? {
                          ...p,
                          technologies: e.target.value
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        }
                      : p
                  ),
                }))
              }
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
            />
            <textarea
              rows={3}
              value={(proj.bullets.length ? proj.bullets : proj.description.split("\n")).join("\n")}
              placeholder="Key deliverables or outcomes (one bullet per line)..."
              onChange={(e) => {
                const lines = e.target.value.split(/\r?\n/);
                onCommit((prev) => ({
                  ...prev,
                  projects: prev.projects.map((p) =>
                    p.id === proj.id ? { ...p, bullets: lines, description: lines.join("\n") } : p
                  ),
                }));
              }}
              className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
            />
          </div>
        ))}
      </div>
    );
  }

  if (activeSection === "education") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">Education</h2>
          <button
            type="button"
            onClick={() =>
              onCommit((prev) => ({
                ...prev,
                education: [
                  ...prev.education,
                  {
                    id: `tmp-edu-${Date.now()}`,
                    institution: "University",
                    degree: "B.S.",
                    fieldOfStudy: "Computer Science",
                    startDate: "2020-09",
                    endDate: "2024-05",
                    isCurrent: false,
                    details: "",
                  },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
          >
            <Plus className="h-3.5 w-3.5" /> Add Education
          </button>
        </div>

        {resume.education.map((edu) => (
          <div key={edu.id} className="space-y-2.5 rounded-xl border border-slate-200 p-4">
            <div className="flex justify-between">
              <span className="text-xs font-bold text-slate-800">{edu.institution}</span>
              <button
                type="button"
                onClick={() =>
                  onCommit((prev) => ({
                    ...prev,
                    education: prev.education.filter((x) => x.id !== edu.id),
                  }))
                }
                className="text-slate-400 hover:text-rose-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <input
              type="text"
              value={edu.institution}
              placeholder="Institution"
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  education: prev.education.map((x) =>
                    x.id === edu.id ? { ...x, institution: e.target.value } : x
                  ),
                }))
              }
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={edu.degree}
                placeholder="Degree"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    education: prev.education.map((x) =>
                      x.id === edu.id ? { ...x, degree: e.target.value } : x
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
              <input
                type="text"
                value={edu.fieldOfStudy}
                placeholder="Field of Study"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    education: prev.education.map((x) =>
                      x.id === edu.id ? { ...x, fieldOfStudy: e.target.value } : x
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (activeSection === "interests") {
    return (
      <div className="space-y-3">
        <h2 className="text-base font-bold text-slate-900">Interests</h2>
        <textarea
          rows={4}
          value={resume.interests}
          onChange={(e) => onCommit((prev) => ({ ...prev, interests: e.target.value }))}
          placeholder="Open-source software, distributed systems, technical mentoring..."
          className="w-full rounded-xl border border-slate-200 p-3 text-xs"
        />
      </div>
    );
  }

  const customSec = resume.customSections.find((c) => c.id === activeSection);
  if (customSec) {
    return (
      <div className="space-y-3">
        <h2 className="text-base font-bold text-slate-900">Custom Section</h2>
        <input
          type="text"
          value={customSec.title}
          onChange={(e) =>
            onCommit((prev) => ({
              ...prev,
              customSections: prev.customSections.map((c) =>
                c.id === customSec.id ? { ...c, title: e.target.value } : c
              ),
            }))
          }
          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold"
        />
        <textarea
          rows={6}
          value={(customSec.items?.length ? customSec.items : [customSec.content || ""]).join("\n")}
          placeholder="One entry or bullet per line..."
          onChange={(e) => {
            const lines = e.target.value.split(/\r?\n/);
            onCommit((prev) => ({
              ...prev,
              customSections: prev.customSections.map((c) =>
                c.id === customSec.id ? { ...c, items: lines, content: lines.join("\n") } : c
              ),
            }));
          }}
          className="w-full rounded-xl border border-slate-200 p-3 text-xs"
        />
      </div>
    );
  }

  if (activeSection === "certifications") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">Certifications</h2>
          <button
            type="button"
            onClick={() =>
              onCommit((prev) => ({
                ...prev,
                certifications: [
                  ...prev.certifications,
                  { id: `tmp-cert-${Date.now()}`, name: "New Certification", issuer: "", date: "", link: "" },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
          >
            <Plus className="h-3.5 w-3.5" /> Add Certification
          </button>
        </div>
        {resume.certifications.map((cert) => (
          <div key={cert.id} className="space-y-2 rounded-xl border border-slate-200 p-3.5">
            <div className="flex justify-between">
              <span className="text-xs font-bold text-slate-800">{cert.name}</span>
              <button
                type="button"
                onClick={() =>
                  onCommit((prev) => ({
                    ...prev,
                    certifications: prev.certifications.filter((c) => c.id !== cert.id),
                  }))
                }
                className="text-slate-400 hover:text-rose-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <input
              type="text"
              value={cert.name}
              placeholder="Certification Name"
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  certifications: prev.certifications.map((c) =>
                    c.id === cert.id ? { ...c, name: e.target.value } : c
                  ),
                }))
              }
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={cert.issuer}
                placeholder="Issuer"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    certifications: prev.certifications.map((c) =>
                      c.id === cert.id ? { ...c, issuer: e.target.value } : c
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
              <input
                type="text"
                value={cert.date}
                placeholder="Date (YYYY-MM)"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    certifications: prev.certifications.map((c) =>
                      c.id === cert.id ? { ...c, date: e.target.value } : c
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (activeSection === "languages") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">Languages</h2>
          <button
            type="button"
            onClick={() =>
              onCommit((prev) => ({
                ...prev,
                languages: [
                  ...prev.languages,
                  { id: `tmp-lang-${Date.now()}`, language: "English", proficiency: "Native" },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
          >
            <Plus className="h-3.5 w-3.5" /> Add Language
          </button>
        </div>
        {resume.languages.map((lang) => (
          <div key={lang.id} className="flex items-center gap-2 rounded-xl border border-slate-200 p-3">
            <input
              type="text"
              value={lang.language}
              placeholder="Language"
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  languages: prev.languages.map((l) =>
                    l.id === lang.id ? { ...l, language: e.target.value } : l
                  ),
                }))
              }
              className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
            />
            <input
              type="text"
              value={lang.proficiency}
              placeholder="Proficiency"
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  languages: prev.languages.map((l) =>
                    l.id === lang.id ? { ...l, proficiency: e.target.value } : l
                  ),
                }))
              }
              className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={() =>
                onCommit((prev) => ({
                  ...prev,
                  languages: prev.languages.filter((l) => l.id !== lang.id),
                }))
              }
              className="text-slate-400 hover:text-rose-600"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    );
  }

  if (activeSection === "achievements") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">Achievements</h2>
          <button
            type="button"
            onClick={() =>
              onCommit((prev) => ({
                ...prev,
                achievements: [
                  ...prev.achievements,
                  { id: `tmp-ach-${Date.now()}`, title: "New Achievement", date: "", description: "" },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
          >
            <Plus className="h-3.5 w-3.5" /> Add Achievement
          </button>
        </div>
        {resume.achievements.map((ach) => (
          <div key={ach.id} className="space-y-2 rounded-xl border border-slate-200 p-3.5">
            <div className="flex justify-between">
              <input
                type="text"
                value={ach.title}
                placeholder="Achievement Title"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    achievements: prev.achievements.map((a) =>
                      a.id === ach.id ? { ...a, title: e.target.value } : a
                    ),
                  }))
                }
                className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold mr-2"
              />
              <button
                type="button"
                onClick={() =>
                  onCommit((prev) => ({
                    ...prev,
                    achievements: prev.achievements.filter((a) => a.id !== ach.id),
                  }))
                }
                className="text-slate-400 hover:text-rose-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <textarea
              rows={2}
              value={ach.description}
              placeholder="Impact or award details..."
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  achievements: prev.achievements.map((a) =>
                    a.id === ach.id ? { ...a, description: e.target.value } : a
                  ),
                }))
              }
              className="w-full rounded-lg border border-slate-200 p-2 text-xs"
            />
          </div>
        ))}
      </div>
    );
  }

  if (activeSection === "references") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">References</h2>
          <button
            type="button"
            onClick={() =>
              onCommit((prev) => ({
                ...prev,
                references: [
                  ...prev.references,
                  { id: `tmp-ref-${Date.now()}`, name: "Reference Name", jobTitle: "", company: "", email: "", phone: "" },
                ],
              }))
            }
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
          >
            <Plus className="h-3.5 w-3.5" /> Add Reference
          </button>
        </div>
        {resume.references.map((refItem) => (
          <div key={refItem.id} className="space-y-2 rounded-xl border border-slate-200 p-3.5">
            <div className="flex justify-between">
              <input
                type="text"
                value={refItem.name}
                placeholder="Full Name"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    references: prev.references.map((r) =>
                      r.id === refItem.id ? { ...r, name: e.target.value } : r
                    ),
                  }))
                }
                className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs mr-2"
              />
              <button
                type="button"
                onClick={() =>
                  onCommit((prev) => ({
                    ...prev,
                    references: prev.references.filter((r) => r.id !== refItem.id),
                  }))
                }
                className="text-slate-400 hover:text-rose-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={refItem.jobTitle}
                placeholder="Title"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    references: prev.references.map((r) =>
                      r.id === refItem.id ? { ...r, jobTitle: e.target.value } : r
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
              <input
                type="text"
                value={refItem.company}
                placeholder="Company"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    references: prev.references.map((r) =>
                      r.id === refItem.id ? { ...r, company: e.target.value } : r
                    ),
                  }))
                }
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <h2 className="text-base font-bold text-slate-900">
        {DEFAULT_SECTION_TITLES[activeSection] || activeSection}
      </h2>
      <p className="text-xs text-slate-600">
        Ask the <strong>AI Resume Assistant</strong> on the right to add or update entries here.
      </p>
    </div>
  );
}
