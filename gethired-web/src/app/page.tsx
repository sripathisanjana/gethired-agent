"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  FileText,
  History,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import toast from "react-hot-toast";
import { useAppContext } from "@/context/AppContext";

export default function HomePage() {
  const router = useRouter();
  const { user, loginDemo } = useAppContext();
  const [startingDemo, setStartingDemo] = useState(false);

  const handleQuickDemo = async () => {
    setStartingDemo(true);
    try {
      if (!user) {
        await loginDemo();
      }
      router.push("/resumes");
    } catch {
      toast.error("Could not start demo session.");
    } finally {
      setStartingDemo(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <Link href="/" className="flex items-center gap-2.5 text-white">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-600 text-white">
              <FileText className="h-5 w-5" />
            </div>
            <span className="text-lg font-bold tracking-tight">GetHired AI Studio</span>
          </Link>

          <div className="flex items-center gap-3">
            {user ? (
              <Link
                href="/resumes"
                className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500"
              >
                Open Workspace <ArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <>
                <Link
                  href="/signin"
                  className="rounded-lg px-3.5 py-2 text-sm font-medium text-slate-300 hover:text-white"
                >
                  Sign In
                </Link>
                <Link
                  href="/signup"
                  className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500"
                >
                  Get Started
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-16">
        <div className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-sky-500/30 bg-sky-500/10 px-3.5 py-1 text-xs font-semibold text-sky-300">
            <Sparkles className="h-3.5 w-3.5" />
            Rimo AI Resume Agent • @react-pdf/renderer Engine
          </div>
          <h1 className="mt-6 text-4xl font-bold tracking-tight text-white sm:text-5xl">
            Build, tailor, and export your resume with Rimo.
          </h1>
          <p className="mt-5 text-lg text-slate-300">
            Keep your authentic history intact. Ask Rimo — your main AI Resume Agent — to refine summaries, strengthen bullets, check ATS scores, switch templates, or tailor for a job description, inspect every diff, and render live vector PDFs immediately.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <button
              type="button"
              onClick={handleQuickDemo}
              disabled={startingDemo}
              className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-sky-900/40 transition hover:bg-sky-500 disabled:opacity-60"
            >
              {startingDemo ? "Preparing Demo..." : user ? "Go to My Resumes" : "Try Live Demo Workspace"}
              <ArrowRight className="h-4 w-4" />
            </button>
            <Link
              href="/signin"
              className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-6 py-3 text-sm font-semibold text-slate-200 transition hover:bg-slate-800"
            >
              Sign In with Email
            </Link>
          </div>
        </div>

        <div className="mt-16 grid gap-6 md:grid-cols-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/10 text-sky-400">
              <Bot className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-base font-semibold text-white">Structured Proposal Cards</h2>
            <p className="mt-2 text-sm text-slate-400">
              Changes are staged as side-by-side diffs with clear explanations. Nothing mutates your database record until you click Apply Changes.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-base font-semibold text-white">Zero Fact Fabrication</h2>
            <p className="mt-2 text-sm text-slate-400">
              JD tailoring aligns existing verified skills and flags missing keywords separately rather than injecting unverified credentials.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/10 text-violet-400">
              <History className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-base font-semibold text-white">Snapshots, Undo & Vector PDF</h2>
            <p className="mt-2 text-sm text-slate-400">
              Automatic version snapshots before every AI apply, 50-state Undo/Redo stack, and instant A4 PDF rendering via GetHired&apos;s template engine.
            </p>
          </div>
        </div>

        <div className="mt-12 rounded-2xl border border-slate-800 bg-slate-900/40 p-6 text-sm text-slate-300">
          <div className="flex flex-wrap items-center gap-6">
            <span className="flex items-center gap-2 font-medium text-white">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              28 ATS & Studio Templates
            </span>
            <span className="flex items-center gap-2 font-medium text-white">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              PDF & DOCX Resume Import
            </span>
            <span className="flex items-center gap-2 font-medium text-white">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              Streaming Natural-Language Edits
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
