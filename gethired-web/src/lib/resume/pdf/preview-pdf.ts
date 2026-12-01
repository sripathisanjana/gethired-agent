"use client";

export interface RenderedPdfPage {
  pageNumber: number;
  width: number;
  height: number;
  dataUrl: string;
}

let workerInitialized = false;

export async function renderPdfBytesToImages(
  pdfBytes: Uint8Array,
  scale = 1.65
): Promise<RenderedPdfPage[]> {
  const pdfjs = await import("pdfjs-dist");
  if (!workerInitialized && typeof window !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();
    workerInitialized = true;
  }

  const loadingTask = pdfjs.getDocument({ data: pdfBytes });
  const pdfDoc = await loadingTask.promise;
  const pages: RenderedPdfPage[] = [];

  for (let i = 1; i <= pdfDoc.numPages; i += 1) {
    const page = await pdfDoc.getPage(i);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) continue;

    await page.render({ canvasContext: ctx, viewport }).promise;
    pages.push({
      pageNumber: i,
      width: Math.ceil(viewport.width),
      height: Math.ceil(viewport.height),
      dataUrl: canvas.toDataURL("image/png"),
    });
  }

  return pages;
}
