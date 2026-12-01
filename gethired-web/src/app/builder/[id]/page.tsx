"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Loader2 } from "lucide-react";
import { ResumeBuilder } from "@/components/builder/ResumeBuilder";
import { useAppContext } from "@/context/AppContext";
import { ApiError, apiGetResume } from "@/lib/api/api.service";
import type { BuilderResume } from "@/types/resume";

export default function BuilderRoutePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user, isLoadingAuth } = useAppContext();

  const [resume, setResume] = useState<BuilderResume | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [initialPrompt, setInitialPrompt] = useState<string | undefined>(undefined);

  const resumeId = typeof params?.id === "string" ? params.id : "";

  useEffect(() => {
    if (typeof window === "undefined") return;
    const qp = new URLSearchParams(window.location.search).get("prompt");
    if (qp && qp.trim()) {
      setInitialPrompt(qp.trim());
    }
  }, []);

  useEffect(() => {
    if (!isLoadingAuth && !user) {
      router.replace("/signin");
      return;
    }
    if (!user || !resumeId) return;

    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiGetResume(resumeId);
        if (!cancelled) {
          if (!res?.builder) {
            setError(
              "Connected backend did not return studio builder data. Make sure pdf_agent's gethired-api is running on the configured BACKEND_URL port (not an older server)."
            );
          } else {
            setResume(res.builder);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : "Could not load resume.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isLoadingAuth, user, resumeId, router]);

  if (isLoadingAuth || loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 text-slate-600">
        <Loader2 className="h-6 w-6 animate-spin text-sky-600" />
        <p className="text-sm font-medium">Loading Resume Studio & PDF Engine...</p>
      </div>
    );
  }

  if (error || !resume) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-4 text-center">
        <p className="text-base font-semibold text-slate-900">{error || "Resume not found."}</p>
        <Link
          href="/resumes"
          className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
        >
          <ArrowLeft className="h-4 w-4" /> Back to Resumes
        </Link>
      </div>
    );
  }

  return <ResumeBuilder initialResume={resume} initialPrompt={initialPrompt} />;
}
