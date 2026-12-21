// SPDX-FileCopyrightText: 2022-2026 Lari Natri <lari.natri@iki.fi>
// SPDX-License-Identifier: Apache-2.0

// Reject attempts to change a qualification cell before any install or browser work.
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
