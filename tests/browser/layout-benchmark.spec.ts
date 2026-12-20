// SPDX-FileCopyrightText: 2022-2026 Lari Natri <lari.natri@iki.fi>
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import type { createLayoutProbe } from "./layout-benchmark-fixture";

declare global {
  interface Window {
    layoutProbe: Awaited<ReturnType<typeof createLayoutProbe>>;
  }
}

test.skip(process.env.PDFJS_VIEWER_LAYOUT_BENCHMARK !== "1", "Opt-in layout benchmark");
test.use({ video: "off", trace: "off", screenshot: "off" });

for (const pages of [200, 2000]) {
  for (const layout of ["single", "double"] as const) {
    test(`canonical layout cost: ${pages} pages, ${layout}`, async ({
      page,
      browser,
    }, testInfo) => {
      test.skip(testInfo.project.name !== "chromium", "Chromium CDP timing metrics");
      test.setTimeout(120_000);
      await page.goto("/");
      const geometry = await page.evaluate(
        async ({ pages, layout }) => {
          await window.fixture.primary.close();
          window.fixture.primary.destroy();
          const probe = (window.layoutProbe = await window.fixture.createLayoutProbe(
            pages,
            layout,
          ));
          return { rows: probe.rows, nodes: probe.nodes };
        },
        { pages, layout },
      );
      expect(geometry.rows).toBe(layout === "single" ? pages : pages / 2);
      expect(geometry.nodes).toBe(1 + geometry.rows + 2 * pages);

      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const readMetrics = async () =>
        new Map(
          (await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [
            name,
            value,
          ]),
        );
      const steps = 12;
      for (const operation of ["fit-resize", "fixed-resize", "zoom"] as const) {
        const measure = () =>
          page.evaluate(({ operation, steps }) => window.layoutProbe.measure(operation, steps), {
            operation,
            steps,
          });
        await measure();
        const samples: Array<{ totalMs: number; layoutMs: number; styleMs: number }> = [];
        for (let i = 0; i < 7; i++) {
          const before = await readMetrics();
          const totalMs = await measure();
          const after = await readMetrics();
          const durationMs = (name: string) => {
            const start = before.get(name);
            const end = after.get(name);
            if (start === undefined || end === undefined)
              throw new Error(`Missing CDP metric ${name}`);
            return ((end - start) * 1000) / steps;
          };
          samples.push({
            totalMs: totalMs / steps,
            layoutMs: durationMs("LayoutDuration"),
            styleMs: durationMs("RecalcStyleDuration"),
          });
        }
        const median = (key: keyof (typeof samples)[number]) =>
          samples.map(sample => sample[key]).sort((a, b) => a - b)[3];
        const report = {
          browser: browser.version(),
          pages,
          layout,
          ...geometry,
          operation,
          steps,
          medianMs: {
            total: median("totalMs"),
            layout: median("layoutMs"),
            style: median("styleMs"),
          },
        };
        console.log(JSON.stringify(report));
        const path = testInfo.outputPath(`${operation}.json`);
        await writeFile(path, JSON.stringify({ ...report, samples }, null, 2));
        await testInfo.attach(`${operation}.json`, { path, contentType: "application/json" });
      }
    });
  }
}
