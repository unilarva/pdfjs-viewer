// SPDX-FileCopyrightText: 2022-2026 Lari Natri <lari.natri@iki.fi>
// SPDX-License-Identifier: Apache-2.0

// Qualifies every exact peer release and both build flavors through existing browser runners.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseExactPdfjsVersionUnion } from "./pdfjs-version-manifest.mjs";

const packageDir = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(await readFile(resolve(packageDir, "package.json"), "utf8"));
const versions = parseExactPdfjsVersionUnion(manifest.peerDependencies?.["pdfjs-dist"]);
const flavors = ["standard", "legacy"];
const args = process.argv.slice(2);
const separator = args.indexOf("--");
const { values, positionals: requestedScripts } = parseArgs({
  args: separator === -1 ? args : args.slice(0, separator),
  allowPositionals: true,
  options: { version: { type: "string" }, flavor: { type: "string" } },
});
if (values.version !== undefined && !versions.includes(values.version))
  throw new Error(`Unknown qualified PDF.js version: ${values.version}`);
if (values.flavor !== undefined && !flavors.includes(values.flavor))
  throw new Error(`Unknown PDF.js build flavor: ${values.flavor}`);
const { values: filters, positionals: specPaths } = parseArgs({
  args: separator === -1 ? [] : args.slice(separator + 1),
  allowPositionals: true,
  options: { grep: { type: "string" } },
});
// Rebuild the allowed filters instead of forwarding arbitrary Playwright options.
if (specPaths.some(path => path.startsWith("-"))) throw new Error("Invalid spec path after --");
const playwrightArgs = [
  ...(filters.grep === undefined ? [] : [`--grep=${filters.grep}`]),
  ...specPaths,
];
if (playwrightArgs.length && requestedScripts.length !== 1)
  throw new Error("Select one browser script suffix when narrowing by spec or test title");
if (filters.grep !== undefined && requestedScripts[0] === "csp")
  throw new Error("--grep would replace the CSP filter; use a spec path");
const scripts = requestedScripts.length
  ? requestedScripts.map(suffix => `test:browser:${suffix}`)
  : [
      "test:browser:chromium",
      "test:browser:firefox",
      "test:browser:mobile:chromium",
      "test:browser:mobile:firefox",
      "test:browser:webkit:docker",
      "test:browser:mobile:webkit:docker",
    ];
for (const script of scripts) {
  if (
    script === "test:browser:qualified" ||
    script === "test:browser:install" ||
    typeof manifest.scripts?.[script] !== "string"
  )
    throw new Error(`Unknown browser script suffix: ${script.slice("test:browser:".length)}`);
}

const workspace = await mkdtemp(resolve(tmpdir(), "pdfjs-viewer-browser-matrix-"));
try {
  // A fresh writable cache avoids user/global cache permissions, including in CI containers.
  const env = { ...process.env, npm_config_cache: resolve(workspace, "npm-cache") };
  const runStamp = `${Date.now()}-${process.pid}`;
  for (const version of values.version ? [values.version] : versions) {
    const installation = resolve(workspace, version);
    await mkdir(installation);
    await writeFile(
      resolve(installation, "package.json"),
      JSON.stringify({ private: true, type: "module" }),
    );
    execFileSync(
      "npm",
      ["install", "--ignore-scripts", "--no-package-lock", `pdfjs-dist@${version}`],
      {
        cwd: installation,
        stdio: "inherit",
        env,
      },
    );
    const pdfjsRoot = resolve(installation, "node_modules/pdfjs-dist");
    const installed = JSON.parse(await readFile(resolve(pdfjsRoot, "package.json"), "utf8"));
    if (installed.version !== version)
      throw new Error(`Installed pdfjs-dist ${installed.version}, expected ${version}`);
    for (const flavor of values.flavor ? [values.flavor] : flavors) {
      for (const script of scripts) {
        const suffix = script.slice("test:browser:".length);
        const runId = `matrix-${version}-${flavor}-${suffix.replaceAll(":", "-")}-${runStamp}`;
        const label = `PDF.js ${version} / ${flavor} / ${suffix}`;
        const rerun = `npm run test:browser:qualified -- ${suffix} --version=${version} --flavor=${flavor}`;
        console.log(`\n${label} (${runId})`);
        try {
          execFileSync("npm", ["run", script, "--", ...playwrightArgs], {
            cwd: packageDir,
            stdio: "inherit",
            env: {
              ...env,
              PDFJS_VIEWER_TEST_PDFJS_ROOT: pdfjsRoot,
              PDFJS_VIEWER_TEST_LEGACY: flavor === "legacy" ? "1" : "0",
              PDFJS_VIEWER_PLAYWRIGHT_RUN_ID: runId,
            },
          });
        } catch (error) {
          throw new Error(
            `${label} failed. See test-results/${runId}/ and any playwright-report/${runId}/.\n` +
              `Rerun the cell: ${rerun}\nAppend -- path/to/spec.ts to narrow it.` +
              (suffix === "csp" ? "" : ' Or append -- --grep "test title".'),
            { cause: error },
          );
        }
      }
    }
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
}
