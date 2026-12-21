// SPDX-FileCopyrightText: 2022-2026 Lari Natri <lari.natri@iki.fi>
// SPDX-License-Identifier: Apache-2.0

// A small custom integration using only the installed viewer's public surface.
import {
  PdfjsViewer,
  PdfjsViewerRuntime,
  type PdfjsViewerPageChangeEvent,
  type PdfjsViewerStateChangeEvent,
  type PdfjsViewerUiBindings,
} from "@unilarva/pdfjs-viewer";
import "@unilarva/pdfjs-viewer/core.css";
import * as pdfjs from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";

declare global {
  interface Window {
    waitForPendingPdf(): Promise<void>;
    releasePendingPdf(): Promise<void>;
  }
}

const report = document.documentElement.dataset;

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

async function runConsumerContracts(): Promise<void> {
  report.consumerScenario = "initial navigation and ready ordering";
  const toolbar = document.createElement("nav");
  const pageNumber = document.createElement("input");
  pageNumber.inputMode = "numeric";
  pageNumber.setAttribute("aria-label", "Host page number");
  const pageCount = document.createElement("span");
  const next = document.createElement("button");
  next.textContent = "Next page";
  toolbar.append(pageNumber, pageCount, next);
  const rootEl = document.createElement("section");
  const container = document.createElement("div");
  container.className = "pdf-container";
  container.style.cssText = "position: relative; width: 600px; height: 360px; overflow: auto";
  rootEl.append(container);
  document.body.append(toolbar, rootEl);

  const uiBindings = {
    container,
    navigation: { pageNumber, pageCount, next },
  } satisfies PdfjsViewerUiBindings;
  const runtime = new PdfjsViewerRuntime({ pdfjs, workerSrc });
  try {
    const viewer = new PdfjsViewer({
      rootEl,
      runtime,
      ui: { mode: "custom" },
      uiBindings,
      pageLayout: "single",
      fitMode: "width",
    });
    const ready: string[] = [];
    let lastStatus: string | undefined;
    let errors = 0;
    rootEl.addEventListener("pdf:statechange", event => {
      lastStatus = (event as PdfjsViewerStateChangeEvent).detail.status;
    });
    rootEl.addEventListener("pdf:ready", () => {
      const { status, currentPage } = viewer.state;
      const canvas = container.querySelector<HTMLCanvasElement>(
        `.pdf-page[data-page="${currentPage}"] > canvas`,
      );
      // The fixture PDF has a blue rectangle at the center of every page.
      const pixel =
        canvas?.width && canvas.height
          ? canvas
              .getContext("2d")
              ?.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data
          : undefined;
      const painted = pixel && pixel[3] === 255 && pixel[2] > pixel[0];
      ready.push(`${lastStatus}:${status}:${currentPage}:${painted ? "painted" : "blank"}`);
    });
    rootEl.addEventListener("pdf:error", () => errors++);
    const pressPageDown = () =>
      pageNumber.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", cancelable: true }));

    try {
      const first = await viewer.load("/three-pages.pdf", { initialPage: 2 });
      check(first.ok, `Initial load failed: ${JSON.stringify(first)}`);
      check(
        ready.join() === "ready:ready:2:painted",
        `Expected page 2 painted at ready before load settled, got ${ready}`,
      );
      check(
        pageNumber.value === "2" && pageCount.textContent === "3" && !next.disabled,
        "External controls did not project the initial page and count",
      );

      report.consumerScenario = "custom navigation";
      const before = container.scrollTop;
      let changedPage: number | undefined;
      rootEl.addEventListener(
        "pdf:pagechange",
        event => {
          changedPage = (event as PdfjsViewerPageChangeEvent).detail.page;
        },
        { once: true },
      );
      next.click();
      const deadline = performance.now() + 3_000;
      while (changedPage === undefined && performance.now() < deadline)
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      check(
        changedPage === 3 && viewer.state.currentPage === 3,
        `Expected page 3, got event ${changedPage} and current page ${viewer.state.currentPage} (scroll ${before} to ${container.scrollTop} of ${container.scrollHeight - container.clientHeight})`,
      );
      check(pageNumber.value === "3" && next.disabled, "Controls did not project the last page");

      report.consumerScenario = "superseded load and replacement";
      const pending = viewer.load("/pending.pdf", { initialPage: 3 });
      await window.waitForPendingPdf();
      const replacement = viewer.load("/one-page.pdf");
      await window.releasePendingPdf();
      const [superseded, latest] = await Promise.all([pending, replacement]);
      check(
        !superseded.ok && superseded.reason === "cancelled" && superseded.cause === "superseded",
        `Expected superseded cancellation, got ${JSON.stringify(superseded)}`,
      );
      check(latest.ok, `Replacement load failed: ${JSON.stringify(latest)}`);
      check(
        ready.join() === "ready:ready:2:painted,ready:ready:1:painted" && errors === 0,
        `Expected only the two successful ready events, got ready=${ready}, errors=${errors}`,
      );
      check(
        pageNumber.value === "1" && pageCount.textContent === "1" && next.disabled,
        "External controls did not reset to the replacement document",
      );
      check(!pressPageDown(), "Bound page input did not handle PageDown");
    } finally {
      viewer.destroy();
    }

    report.consumerScenario = "custom binding teardown";
    check(
      rootEl.isConnected &&
        rootEl.contains(container) &&
        toolbar.isConnected &&
        toolbar.contains(pageNumber) &&
        pageNumber.getAttribute("aria-label") === "Host page number",
      "Destroy removed or rewrote host markup",
    );
    check(pressPageDown(), "Destroyed viewer still handled a key on the host control");
  } finally {
    runtime.destroy();
  }
}

void runConsumerContracts().then(
  () => (report.consumerResult = "passed"),
  error => (report.consumerResult = String(error)),
);
