// SPDX-FileCopyrightText: 2022-2026 Lari Natri <lari.natri@iki.fi>
// SPDX-License-Identifier: Apache-2.0

/** Opt-in browser probe for search indexing, input dispatch, and animation-frame gaps. */
import { expect, test } from "@playwright/test";

test.skip(process.env.PDFJS_VIEWER_SEARCH_BENCHMARK !== "1", "Opt-in live search benchmark");
test.use({ video: "off", trace: "off", screenshot: "off" });

for (const pages of [200, 600]) {
  test(`live search cost: ${pages} text-heavy pages`, async ({ page, browser }, testInfo) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await page.evaluate(async pages => {
      const { primary, pageSources } = window.fixture;
      await primary.close();
      primary.destroy();
      const viewer = pageSources.createViewer({
        rootEl: document.querySelector<HTMLElement>("#primary")!,
        ui: "default",
      });
      const result = await viewer.load({
        type: "data",
        data: pageSources.makePdf({
          labels: Array.from({ length: pages }, (_, index) => `Needle on page ${index + 1}`),
          bodyLines: Array.from({ length: 35 }, (_, index) =>
            index === 0
              ? "Needling is another word used in this fixture."
              : "Lorem ipsum dolor sit amet, consectetur adipiscing elit.",
          ),
        }),
      });
      if (!result.ok) throw new Error("Synthetic document did not load");
      if (viewer.state.searchPreparation !== "idle")
        throw new Error("Search started before sampling");
    }, pages);

    const root = page.locator("#primary");
    await expect(root.locator(".pdf-page canvas").first()).toBeVisible();
    const indexingMs = await root.evaluate(async (element, pages) => {
      const ready = new Promise<void>((resolve, reject) => {
        element.addEventListener(
          "pdf:searchindexcomplete",
          event => {
            const detail = (event as CustomEvent).detail;
            if (detail.status === "ready" && detail.indexedPages === pages) resolve();
            else reject(new Error("Search index did not publish all pages"));
          },
          { once: true },
        );
      });
      const start = performance.now();
      element.querySelector<HTMLButtonElement>(".pdf-search-toggle-btn")!.click();
      await ready;
      return performance.now() - start;
    }, pages);

    const measure = () =>
      root.evaluate(async (element, pages) => {
        const input = element.querySelector<HTMLInputElement>(".pdf-search-input")!;
        const count = element.querySelector(".pdf-search-count")!;
        const container = element.querySelector(".pdf-container")!;
        const dispatch = (query: string) => {
          input.value = query;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        dispatch("");
        let frame = 0;
        let previousFrame = 0;
        let maxFrameGapMs = 0;
        const sampleFrame = (now: number) => {
          if (previousFrame) maxFrameGapMs = Math.max(maxFrameGapMs, now - previousFrame);
          previousFrame = now;
          frame = requestAnimationFrame(sampleFrame);
        };
        await new Promise<void>(resolve =>
          requestAnimationFrame(now => {
            sampleFrame(now);
            resolve();
          }),
        );
        let finalInputAt = 0;
        let dispatchMs = 0;
        const queries = ["ne", "nee", "need", "needl", "needle"];
        const finalResultMs = await new Promise<number>(resolve => {
          const observer = new MutationObserver(() => {
            if (!finalInputAt || count.textContent !== `1/${pages}`) return;
            observer.disconnect();
            resolve(performance.now() - finalInputAt);
          });
          observer.observe(count, { childList: true });
          queries.forEach((query, index) => {
            setTimeout(() => {
              container.scrollTop += 30;
              const start = performance.now();
              if (index === queries.length - 1) finalInputAt = start;
              dispatch(query);
              dispatchMs += performance.now() - start;
            }, index * 40);
          });
        });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        cancelAnimationFrame(frame);
        return { dispatchMs, finalResultMs, maxFrameGapMs };
      }, pages);

    await measure();
    const samples: Awaited<ReturnType<typeof measure>>[] = [];
    for (let index = 0; index < 5; index++) samples.push(await measure());
    const median = (key: keyof (typeof samples)[number]) =>
      samples.map(sample => sample[key]).sort((a, b) => a - b)[2];
    const report = {
      browser: browser.version(),
      pages,
      indexingMs,
      medianMs: {
        dispatch: median("dispatchMs"),
        finalResult: median("finalResultMs"),
        maxFrameGap: median("maxFrameGapMs"),
      },
      samples,
    };
    console.log(JSON.stringify(report));
    await testInfo.attach("search.json", {
      body: JSON.stringify(report, null, 2),
      contentType: "application/json",
    });
  });
}
