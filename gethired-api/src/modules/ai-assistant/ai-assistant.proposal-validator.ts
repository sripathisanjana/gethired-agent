import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { aiResumeProposals } from "@/db/schema";
import { getOwnedResumeRow } from "@/services/resume-snapshot";
import {
  normalizeOperationName,
  normalizeSectionName,
  sanitizeProposedPayload,
  type SupportedOperation,
  type SupportedSection,
} from "./ai-assistant.schemas";

export type ProposalRow = typeof aiResumeProposals.$inferSelect;

export async function assertResumeOwnership(resumeId: string, userId: string) {
  const owned = await getOwnedResumeRow(resumeId, userId);
  if (!owned) {
    throw new Error("RESUME_NOT_FOUND");
  }
  return owned;
}

export async function findAndVerifyProposalOwnership(input: {
  proposalId: string;
  userId: string;
  expectedResumeId?: string;
}) {
  const [proposalRow] = await db
    .select()
    .from(aiResumeProposals)
    .where(and(eq(aiResumeProposals.id, input.proposalId), eq(aiResumeProposals.userId, input.userId)))
    .limit(1);

  if (!proposalRow) {
    throw new Error("PROPOSAL_NOT_FOUND");
  }
  if (input.expectedResumeId && proposalRow.resumeId !== input.expectedResumeId) {
    throw new Error("PROPOSAL_NOT_FOUND");
  }

  const ownedResume = await getOwnedResumeRow(proposalRow.resumeId, input.userId);
  if (!ownedResume) {
    throw new Error("RESUME_NOT_FOUND");
  }

  return { proposalRow, ownedResume };
}

export function isProposalStale(
  proposalRow: Pick<ProposalRow, "baseVersion">,
  ownedResume: { updatedAt: Date }
): boolean {
  return proposalRow.baseVersion !== ownedResume.updatedAt.toISOString();
}

export function assertProposalPendingAndFresh(
  proposalRow: ProposalRow,
  ownedResume: { updatedAt: Date },
  options?: { checkStale?: boolean; force?: boolean }
) {
  if (proposalRow.status !== "pending") {
    throw new Error(`PROPOSAL_ALREADY_${proposalRow.status.toUpperCase()}`);
  }
  if (options?.checkStale && !options?.force && isProposalStale(proposalRow, ownedResume)) {
    throw new Error("VERSION_CONFLICT");
  }
}

export function validateProposalMutationInputs(input: {
  section: string;
  operation: string;
  proposedData: Record<string, unknown>;
  explanation: string;
}): {
  section: SupportedSection;
  operation: SupportedOperation;
  sanitizedChanges: Record<string, unknown>;
  explanation: string;
} {
  const section = normalizeSectionName(input.section);
  if (!section) {
    throw new Error(`Unsupported section "${input.section}".`);
  }

  const operation = normalizeOperationName(input.operation);
  if (!operation) {
    throw new Error(`Unsupported operation "${input.operation}".`);
  }

  const trimmedExplanation = (input.explanation || "").trim();
  if (!trimmedExplanation) {
    throw new Error("Unsupported empty proposal explanation.");
  }

  const sanitizedChanges = sanitizeProposedPayload(section, input.proposedData || {});
  if (Object.keys(sanitizedChanges).length === 0 && operation !== "remove") {
    throw new Error(`No allowlisted fields provided for section "${section}".`);
  }

  return {
    section,
    operation,
    sanitizedChanges,
    explanation: trimmedExplanation,
  };
}
