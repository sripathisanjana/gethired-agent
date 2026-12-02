"use client";

import React, { useRef, useState } from "react";
import { Check, CheckCircle2, FileDiff, Loader2, X, XCircle } from "lucide-react";
import type { AiProposal } from "@/types/resume";
import { describeProposalChanges, formatProposalBoxContent, formatProposalSectionLabel } from "./proposal-format";

interface ProposalPreviewCardProps {
  proposal: AiProposal;
  onApply: (proposalId: string, force?: boolean) => Promise<{ conflict?: boolean } | void>;
  onReject: (proposalId: string) => Promise<void>;
}

export function ProposalPreviewCard({ proposal, onApply, onReject }: ProposalPreviewCardProps) {
  const [busyAction, setBusyAction] = useState<"apply" | "reject" | null>(null);
  const [hasConflict, setHasConflict] = useState(false);
  const submittingRef = useRef(false);

  const sectionLabel = formatProposalSectionLabel(proposal);
  const exactChanges = describeProposalChanges(proposal);

  const handleApply = async (force = false) => {
    if (submittingRef.current || busyAction !== null) return;
    submittingRef.current = true;
    setBusyAction("apply");
    try {
      const res = await onApply(proposal.proposalId, force);
      if (res?.conflict) {
        setHasConflict(true);
      } else {
        setHasConflict(false);
      }
    } finally {
      submittingRef.current = false;
      setBusyAction(null);
    }
  };

  const handleReject = async () => {
    if (submittingRef.current || busyAction !== null) return;
    submittingRef.current = true;
    setBusyAction("reject");
    try {
      await onReject(proposal.proposalId);
    } finally {
      submittingRef.current = false;
      setBusyAction(null);
    }
  };

  return (
    <div
      className={`@container mt-3 rounded-xl border p-4 text-[13px] shadow-xs transition ${
        proposal.status === "applied"
          ? "border-emerald-200 bg-emerald-50/60"
          : proposal.status === "rejected"
          ? "border-slate-200 bg-slate-100/70 opacity-75"
          : "border-sky-200 bg-white"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <FileDiff className="h-4 w-4 text-sky-600" />
          <span className="font-semibold text-slate-900">{sectionLabel}</span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-600">
            {proposal.operation}
          </span>
        </div>

        {proposal.status === "applied" ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5" /> Accepted & Applied
          </span>
        ) : proposal.status === "rejected" ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
            <XCircle className="h-3.5 w-3.5" /> Declined
          </span>
        ) : (
          <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
            Pending Approval
          </span>
        )}
      </div>

      <p className="mt-2.5 text-[13px] leading-relaxed text-slate-600">{proposal.explanation}</p>

      {exactChanges.length > 0 && (
        <div className="mt-2.5 rounded-lg border border-sky-200/80 bg-sky-50/50 px-3 py-2 text-xs">
          <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-sky-800">
            Exact Changes
          </div>
          <ul className="space-y-1">
            {exactChanges.map((item, idx) => (
              <li key={idx} className="leading-snug text-slate-800">
                <span className="font-semibold text-slate-900">{item.label}:</span>{" "}
                {item.kind === "added" && (
                  <span className="font-medium text-emerald-700">+ {item.after}</span>
                )}
                {item.kind === "removed" && (
                  <span className="font-medium text-rose-700 line-through">{item.before}</span>
                )}
                {item.kind === "updated" && (
                  <>
                    {item.before && <span className="text-rose-700 line-through">{item.before}</span>}
                    {item.before && item.after && <span className="mx-1 text-slate-400">→</span>}
                    {item.after && <span className="font-medium text-emerald-700">{item.after}</span>}
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-3 grid grid-cols-1 gap-2.5 @[500px]:grid-cols-2">
        <div className="rounded-lg border border-rose-200/70 bg-rose-50/40 p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider text-rose-700">
            <span>Original Content</span>
            <span className="rounded bg-rose-100/90 px-1.5 py-0.5 text-[9px] font-semibold normal-case tracking-normal text-rose-800">
              {sectionLabel}
            </span>
          </div>
          <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-slate-700">
            {formatProposalBoxContent(proposal, "before")}
          </pre>
        </div>

        <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/50 p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider text-emerald-700">
            <span>Changed Content</span>
            <span className="rounded bg-emerald-100/90 px-1.5 py-0.5 text-[9px] font-semibold normal-case tracking-normal text-emerald-800">
              {sectionLabel}
            </span>
          </div>
          <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-slate-900">
            {formatProposalBoxContent(proposal, "after")}
          </pre>
        </div>
      </div>

      {hasConflict && proposal.status === "pending" && (
        <div className="mt-2.5 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-900">
          Your resume was modified manually after this proposal was staged. You can force accept to overwrite this section, or decline and ask again.
        </div>
      )}

      {proposal.status === "pending" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleApply(hasConflict)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
          >
            {busyAction === "apply" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Check className="h-3.5 w-3.5" />
            )}
            {hasConflict ? "Force Accept & Apply" : "Accept & Apply"}
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleReject}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
          >
            {busyAction === "reject" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <X className="h-3.5 w-3.5" />
            )}
            Decline
          </button>
        </div>
      )}
    </div>
  );
}
