"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  FileText,
  LogOut,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import toast from "react-hot-toast";
import { ConfirmModal } from "@/components/common/ConfirmModal";
import { useAppContext } from "@/context/AppContext";
import {
  ApiError,
  apiCreateResume,
  apiDeleteResume,
  apiListResumes,
  apiUploadResume,
} from "@/lib/api/api.service";
import type { ResumeSummaryItem } from "@/types/resume";

export default function ResumesPage() {
  const router = useRouter();
  const { user, isLoadingAuth, logout } = useAppContext();

  const [resumes, setResumes] = useState<ResumeSummaryItem[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [creating, setCreating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [targetRole, setTargetRole] = useState("Full-Stack Software Engineer");
  const [aiGoalPrompt, setAiGoalPrompt] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ResumeSummaryItem | null>(null);
  const [uploadAutoSuggest, setUploadAutoSuggest] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadResumes = useCallback(async () => {
    setLoadingList(true);
    try {
      const items = await apiListResumes();
      setResumes(items);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to load resumes.");
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    if (!isLoadingAuth && !user) {
      router.replace("/signin");
      return;
    }
    if (user) {
      void loadResumes();
    }
  }, [isLoadingAuth, user, router, loadResumes]);

  const handleCreate = async (seedSample: boolean, initialPrompt?: string) => {
    setCreating(true);
    try {
      const name =
        newTitle.trim() ||
        (seedSample ? "Sample Software Engineer Resume" : "Untitled Resume");
      const created = await apiCreateResume({
        name,
        targetRole: targetRole.trim() || undefined,
        template: "modern",
        seedSample,
      });
      toast.success(seedSample ? "Sample resume created!" : "Blank resume created!");
      const qs = initialPrompt?.trim()
        ? `?prompt=${encodeURIComponent(initialPrompt.trim())}`
        : "";
      router.push(`/builder/${created.resume.id}${qs}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create resume.");
    } finally {
      setCreating(false);
    }
  };

  const handleUploadChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const res = await apiUploadResume(file);
      toast.success(`Imported ${file.name} (${res.extractedCharacterCount} chars)`);
      const qs = uploadAutoSuggest
        ? `?prompt=${encodeURIComponent("Based on the resume I uploaded, suggest suitable job roles and show job openings.")}`
        : "";
      router.push(`/builder/${res.resume.id}${qs}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to parse uploaded resume.");
    } finally {
      setUploading(false);
      setUploadAutoSuggest(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiDeleteResume(deleteTarget.id);
      setResumes((prev) => prev.filter((r) => r.id !== deleteTarget.id));
      toast.success("Resume deleted.");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not delete resume.");
    } finally {
      setDeleteTarget(null);
    }
  };

  if (isLoadingAuth || (!user && loadingList)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Loading workspace...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <Link href="/" className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-600 text-white">
              <FileText className="h-4 w-4" />
            </div>
            <span className="text-base font-bold text-slate-900">GetHired Studio</span>
          </Link>

          <div className="flex items-center gap-4">
            <span className="text-sm text-slate-600">
              Signed in as <strong className="text-slate-900">{user?.fullName || user?.email}</strong>
            </span>
            <button
              type="button"
              onClick={async () => {
                await logout();
                router.push("/signin");
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="h-3.5 w-3.5" /> Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8">
        <div className="grid gap-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:grid-cols-3">
          <div className="lg:col-span-2">
            <h1 className="text-xl font-bold text-slate-900">Your Resumes & Rimo AI Studio</h1>
            <p className="mt-1 text-sm text-slate-600">
              Start directly with Rimo (our main AI Resume Agent), launch from a sample resume, start blank, or upload an existing PDF/DOCX resume.
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Resume title (e.g. Backend Engineer 2026)"
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
              />
              <input
                type="text"
                value={targetRole}
                onChange={(e) => setTargetRole(e.target.value)}
                placeholder="Target Role (optional)"
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={aiGoalPrompt}
                onChange={(e) => setAiGoalPrompt(e.target.value)}
                placeholder="Ask Rimo to start building/tailoring (e.g. 'Check my ATS score and refine summary for DevOps')..."
                className="flex-1 rounded-lg border border-sky-200 bg-sky-50/40 px-3 py-2 text-sm focus:border-sky-500 focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => handleCreate(true, aiGoalPrompt.trim() || "What is my basic ATS score?")}
                disabled={creating}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4 text-sky-400" />
                {creating ? "Launching..." : "Start with Rimo AI"}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => handleCreate(true)}
                disabled={creating}
                className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                {creating ? "Creating..." : "Create Sample Resume"}
              </button>
              <button
                type="button"
                onClick={() => handleCreate(false)}
                disabled={creating}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                Blank Resume
              </button>
            </div>
          </div>

          <div className="flex flex-col justify-center rounded-xl border border-dashed border-sky-300 bg-sky-50/50 p-5 text-center">
            <Upload className="mx-auto h-7 w-7 text-sky-600" />
            <p className="mt-2 text-sm font-semibold text-slate-900">Import Existing Resume</p>
            <p className="mt-1 text-xs text-slate-500">Supports .pdf or .docx up to 10 MB</p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx"
              onChange={handleUploadChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => {
                setUploadAutoSuggest(false);
                fileInputRef.current?.click();
              }}
              disabled={uploading}
              className="mt-3 inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {uploading ? "Parsing..." : "Upload PDF / DOCX"}
            </button>
            <button
              type="button"
              onClick={() => {
                setUploadAutoSuggest(true);
                fileInputRef.current?.click();
              }}
              disabled={uploading}
              className="mt-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-sky-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-sky-700 hover:bg-sky-100/60 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Upload &amp; Show Matching Roles / Jobs
            </button>
          </div>
        </div>

        <section className="mt-8">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
            Saved Resumes ({resumes.length})
          </h2>

          {loadingList ? (
            <div className="mt-4 rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              Loading your resumes...
            </div>
          ) : resumes.length === 0 ? (
            <div className="mt-4 rounded-xl border border-slate-200 bg-white p-10 text-center">
              <FileText className="mx-auto h-10 w-10 text-slate-300" />
              <p className="mt-3 text-base font-semibold text-slate-800">No resumes yet</p>
              <p className="mt-1 text-sm text-slate-500">
                Click &ldquo;Create Sample Resume&rdquo; above to launch the Studio with the AI Assistant.
              </p>
            </div>
          ) : (
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {resumes.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-xs transition hover:border-sky-300"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-base font-semibold text-slate-900">{r.name}</h3>
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                        {r.template}
                      </span>
                    </div>
                    {r.targetRole && (
                      <p className="mt-1 text-xs font-medium text-sky-700">{r.targetRole}</p>
                    )}
                    <p className="mt-2 text-xs text-slate-400">
                      Updated {new Date(r.updatedAt).toLocaleString()}
                    </p>
                  </div>

                  <div className="mt-5 flex items-center justify-between gap-2 pt-3 border-t border-slate-100">
                    <Link
                      href={`/builder/${r.id}`}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-700"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Open Rimo Studio
                    </Link>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(r)}
                      className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                      aria-label={`Delete ${r.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Resume"
        description={`Are you sure you want to delete "${deleteTarget?.name || ""}"? This hides it from your workspace.`}
        confirmLabel="Delete Resume"
        danger
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
