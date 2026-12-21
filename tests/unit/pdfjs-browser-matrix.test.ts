// SPDX-FileCopyrightText: 2022-2026 Lari Natri <lari.natri@iki.fi>
// SPDX-License-Identifier: Apache-2.0

// Test qualification filters and Playwright worker limits without launching browsers.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("matrix narrowing preserves the selected browser and CSP gate", () => {
  for (const [args, diagnostic] of [
    [["csp", "--", "--grep=smoke"], /would replace the CSP filter/],
    [["csp", "--", "-gsmoke"], /Unknown option/],
    [["chromium:non-csp", "--", "-G", "smoke"], /Unknown option/],
    [["chromium", "--", "--project=firefox"], /Unknown option/],
    [["chromium", "--", "--", "--project=firefox"], /Invalid spec path/],
    [["chromium", "firefox", "--", "navigation.spec.ts"], /Select one browser script suffix/],
  ] as const) {
    const result = spawnSync(process.execPath, ["scripts/test-pdfjs-browser-matrix.mjs", ...args], {
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, diagnostic, args.join(" "));
  }
});

test("WebKit worker limits distinguish local defaults, CI defaults, and overrides", () => {
  const configProbe = `
    import config from './playwright.config.ts';
    console.log(JSON.stringify({
      total: config.workers,
      projects: Object.fromEntries(config.projects.map(project => [project.name, project.workers])),
    }));`;
  for (const [ci, override, total, webkit] of [
    [undefined, undefined, 4, 2],
    ["true", undefined, 2, 1],
    [undefined, "1", 4, 1],
    [undefined, "4", 4, 4],
    [undefined, "2.5", 4, undefined],
  ] as const) {
    const result = spawnSync(
      process.execPath,
      ["--experimental-strip-types", "--input-type=module", "-e", configProbe],
      { encoding: "utf8", env: { ...process.env, CI: ci, PDFJS_VIEWER_WEBKIT_WORKERS: override } },
    );
    if (webkit === undefined) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /PDFJS_VIEWER_WEBKIT_WORKERS must be a positive integer/);
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        total,
        projects: { webkit, "mobile-webkit": webkit },
      });
    }
  }
});
