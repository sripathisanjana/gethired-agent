"use client";

import React, { useMemo, useState } from "react";
import { BookmarkPlus, GitCompare, History, RotateCcw, X } from "lucide-react";
import type { BuilderResume, ResumeVersion } from "@/types/resume";

interface VersionHistoryDrawerProps {
  open: boolean;
  versions: ResumeVersion[];
  currentResume: BuilderResume;
  loading: boolean;
  onClose: () => void;
  onCreateCheckpoint: (label: string) => Promise<void>;
  onRestoreVersion: (versionId: string) => Promise<void>;
}

function summarizeDiff(current: BuilderResume, snapshot: BuilderResume | null): string[] {
  if (!snapshot) return ["Snapshot preview unavailable."];
  const diffs: string[] = [];
  if (current.templateId !== snapshot.templateId) {
    diffs.push(`Template: ${snapshot.templateId} → current "${current.templateId}"`);
  }
  if ((current.summary || "").trim() !== (snapshot.summary || "").trim()) {
    diffs.push("Professional summary differs from current resume.");
  }
  const snapSkills = snapshot.skills.flatMap((g) => g.skills);
  const curSkills = current.skills.flatMap((g) => g.skills);
  if (JSON.stringify(snapSkills) !== JSON.stringify(curSkills)) {
    diffs.push(`Skills count: ${snapSkills.length} (snapshot) vs ${curSkills.length} (current)`);
  }
  if (JSON.stringify(snapshot.experience) !== JSON.stringify(current.experience)) {
    diffs.push(
      `Experience entries: ${snapshot.experience.length} (snapshot) vs ${current.experience.length} (current)`
    );
  }
  if (JSON.stringify(snapshot.projects) !== JSON.stringify(current.projects)) {
    diffs.push(
      `Projects: ${snapshot.projects.length} (snapshot) vs ${current.projects.length} (current)`
    );
  }
  if (diffs.length === 0) {
    diffs.push("Identical to current resume state.");
  }
  return diffs;
}

export function VersionHistoryDrawer({
  open,
  versions,
  currentResume,
  loading,
  onClose,
  onCreateCheckpoint,
  onRestoreVersion,
}: VersionHistoryDrawerProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checkpointLabel, setCheckpointLabel] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const selectedVersion = useMemo(
    () => versions.find((v) => v.id === selectedId) ?? versions[0] ?? null,
    [versions, selectedId]
  );

  const diffs = useMemo(
    () => (selectedVersion ? summarizeDiff(currentResume, selectedVersion.resumeData) : []),
    [currentResume, selectedVersion]
  );

  if (!open) return null;

  const handleSaveCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = checkpointLabel.trim() || `Manual Checkpoint (${new Date().toLocaleTimeString()})`;
    setBusyId("checkpoint");
    try {
      await onCreateCheckpoint(label);
      setCheckpointLabel("");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/40 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <History className="h-5 w-5 text-sky-600" />
            <div>
              <h2 className="text-base font-bold text-slate-900">Resume Version History</h2>
              <p className="text-xs text-slate-500">
                Every AI edit automatically snapshots the previous state so you can restore anytime.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close version history"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSaveCheckpoint} className="flex gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
          <input
            type="text"
            value={checkpointLabel}
            onChange={(e) => setCheckpointLabel(e.target.value)}
            placeholder="Checkpoint label (e.g. Before Backend Tailor)"
            className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs focus:border-sky-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busyId === "checkpoint"}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <BookmarkPlus className="h-3.5 w-3.5" />
            Save Snapshot
          </button>
        </form>

        <div className="grid flex-1 overflow-hidden md:grid-cols-2">
          <div className="overflow-y-auto border-r border-slate-200 p-4 space-y-2.5">
            {loading ? (
              <p className="text-xs text-slate-500">Loading versions...</p>
            ) : versions.length === 0 ? (
              <p className="text-xs text-slate-500">No snapshots recorded yet.</p>
            ) : (
              versions.map((v) => {
                const isSelected = selectedVersion?.id === v.id;
                return (
                  <div
                    key={v.id}
                    onClick={() => setSelectedId(v.id)}
                    className={`cursor-pointer rounded-xl border p-3 transition ${
                      isSelected
                        ? "border-sky-500 bg-sky-50/70"
                        : "border-slate-200 bg-white hover:border-slate-300"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900">
                        v{v.versionNumber} · {v.label}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {new Date(v.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-600 line-clamp-2">
                      {v.changeDescription}
                    </p>
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={async (e) => {
                        e.stopPropagation();
                        setBusyId(v.id);
                        try {
                          await onRestoreVersion(v.id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="mt-2.5 inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-sky-600 hover:text-white disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {busyId === v.id ? "Restoring..." : "Restore Version"}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="overflow-y-auto bg-slate-50/60 p-4">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
              <GitCompare className="h-4 w-4 text-sky-600" />
              Compare vs Current Resume
            </div>

            {selectedVersion ? (
              <div className="mt-3 space-y-3 text-xs">
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <div className="font-semibold text-slate-900">
                    v{selectedVersion.versionNumber}: {selectedVersion.label}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {new Date(selectedVersion.createdAt).toLocaleString()}
                  </div>
                </div>

                <ul className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-3">
                  {diffs.map((d, idx) => (
                    <li key={idx} className="text-[11px] text-slate-700">
                      • {d}
                    </li>
                  ))}
                </ul>

                {selectedVersion.resumeData && (
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Snapshot Summary Preview
                    </div>
                    <p className="mt-1 text-[11px] text-slate-700">
                      {selectedVersion.resumeData.summary || "No summary in this snapshot."}
                    </p>
                    <div className="mt-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Snapshot Skills
                    </div>
                    <p className="mt-1 text-[11px] text-slate-700">
                      {selectedVersion.resumeData.skills
                        .flatMap((g) => g.skills)
                        .join(", ") || "None"}
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <p className="mt-3 text-xs text-slate-500">Select a version to inspect differences.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
