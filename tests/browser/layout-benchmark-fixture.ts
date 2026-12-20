// SPDX-FileCopyrightText: 2022-2026 Lari Natri <lari.natri@iki.fi>
// SPDX-License-Identifier: Apache-2.0

import { getDocument, PDFWorker } from "pdfjs-dist";
import { DocumentView } from "../../src/document-view";
import { makeSyntheticPdf } from "./synthetic-pdf";

/** Times synchronous canonical layout with exact PDF sizes and no rendering or follow-up frames. */
export async function createLayoutProbe(
  pageCount: number,
  layout: "single" | "double",
  workerSrc: string,
) {
  const crops = [
    [0, 0, 612, 792],
    [0, 0, 612, 480],
    [0, 0, 420, 680],
  ] as const;
  const labels = Array.from({ length: pageCount }, (_, index) => `Page ${index + 1}`);
  const pageCrops = Object.fromEntries(labels.map((_, i) => [i + 1, crops[i % crops.length]!]));
  const port = new Worker(workerSrc, { type: "module" });
  const worker = PDFWorker.create({ port });
  const loading = getDocument({ data: makeSyntheticPdf({ labels, pageCrops }), worker });
  const sizes = new Map<number, { width: number; height: number }>();
  try {
    const pdf = await loading.promise;
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
      const { width, height } = (await pdf.getPage(pageNo)).getViewport({ scale: 1 });
      sizes.set(pageNo, { width, height });
    }
  } finally {
    try {
      await loading.destroy();
    } finally {
      worker.destroy();
      port.terminate();
    }
  }

  const container = document.createElement("div");
  container.setAttribute("data-pdfjs-viewer-root", "");
  container.className = "pdf-container";
  container.style.cssText =
    "position:fixed;inset:0 auto auto 0;width:900px;height:680px;overflow:auto";
  document.body.append(container);
  const noop = () => {};
  const view = new DocumentView({
    container,
    pageLayout: layout,
    fitMode: "width",
    initialRotation: 0,
    autoFitWidthMaxHeight: 400,
    minScale: 0.2,
    maxScale: 4,
    horizontalGap: 12,
    verticalGap: 16,
    requestFrame: () => null,
    createResizeObserver: () => null,
    renderer: {
      beginSurfaceReflow: noop,
      endSurfaceReflow: noop,
      invalidateView: noop,
      reconcile: noop,
      setInteractionActive: noop,
    },
    textPresentation: {
      beginSurfaceReflow: noop,
      suspendForZoom: noop,
      resumeAfterZoom: noop,
      setViewportPages: noop,
      presentationPageNos: () => [],
      needsPresentation: () => false,
    },
  });
  view.beginDocument({
    pageCount,
    basePageSize: sizes.get(1)!,
    pageBaseSizes: sizes,
    preferredLayout: null,
  });
  return {
    rows: view.rows.length,
    nodes: container.querySelectorAll(".pdf-content *").length + 1,
    measure(operation: "fit-resize" | "fixed-resize" | "zoom", steps: number) {
      const start = performance.now();
      for (let i = 0; i < steps; i++) {
        if (operation === "zoom") view.setExplicitScale(i % 2 ? 0.9 : 1.2);
        else {
          container.style.width = i % 2 ? "900px" : "780px";
          view.resize(1, { refit: operation === "fit-resize" });
        }
      }
      return performance.now() - start;
    },
  };
}
