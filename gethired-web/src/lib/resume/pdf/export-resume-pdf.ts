import React from "react";
import { pdf } from "@react-pdf/renderer";
import type { BuilderResume } from "@/types/resume";
import { ResumePdfDocument } from "./templates";

export async function generateResumePdfBlob(resume: BuilderResume): Promise<Blob> {
  const doc = React.createElement(ResumePdfDocument, { resume }) as any;
  const instance = pdf(doc);
  return instance.toBlob();
}

export async function generateResumePdfBytes(resume: BuilderResume): Promise<Uint8Array> {
  const doc = React.createElement(ResumePdfDocument, { resume }) as any;
  const instance = pdf(doc);
  const blobOrStream: unknown = await instance.toBlob();
  if (blobOrStream && typeof (blobOrStream as Blob).arrayBuffer === "function") {
    const ab = await (blobOrStream as Blob).arrayBuffer();
    return new Uint8Array(ab);
  }
  const buf: Buffer = await (instance as any).toBuffer();
  return new Uint8Array(buf);
}

export async function downloadResumePdf(resume: BuilderResume): Promise<void> {
  const blob = await generateResumePdfBlob(resume);
  const safeBase = (resume.personal?.fullName || resume.title || "resume")
    .replace(/[^a-z0-9_-]+/gi, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  const filename = `${safeBase || "resume"}.pdf`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
