# `@unilarva/pdfjs-viewer`

<p align="center">
  <img
    src="./assets/icons/unilarva-pdfjs-viewer-logo-adaptive.svg"
    alt="@unilarva/pdfjs-viewer logo"
    width="160"
  >
</p>

A framework-independent, TypeScript-first browser PDF viewer built on Mozilla PDF.js.
Use the complete responsive UI, bring your own controls, or embed just the document
surface. Your application owns the integration; the viewer handles rendering,
navigation, and interaction.

**See it in use:** [Unilaiva songbook](https://unilaiva.aavalla.net) is the real-world
application that started this project. It uses an application-owned UI, rather than
the package's default theme.

[Quick start](#quick-start) | [Default UI preview](#default-ui-preview) | [Usage guide](./USAGE.md) | [Customization](./CUSTOMIZATION.md)

## Highlights

- **Your UI, your framework:** use the complete responsive UI, select generated controls,
  bind custom markup, or embed a headless document surface. No framework adapter is required.
- **Comfortable reading across devices:** automatic single-page and book-style spreads,
  touch and touchpad pinch zoom, one-finger touch zoom, drag-to-scroll, rotation, viewer-scoped keyboard shortcuts,
  and document-local Back/Forward.
- **Adaptive, high-DPI rendering:** visible pages take priority, configurable profiles bound
  viewer-managed raster memory, and automatic detail overlays improve resolution at high zoom.
  Optional [geometric font rendering](./USAGE.md#font-rendering) helps keep larger embedded
  TrueType text visually consistent across zoom levels.
- **Find and follow content:** search with configurable case and diacritic matching, filtered
  outlines, thumbnails, internal links, optional URL-hash navigation, and cross-page text
  selection that survives view changes. Search and selection use [PDF text, not OCR](./USAGE.md#document-features).
- **Application-owned extensions:** attach [interactive DOM controls to PDF coordinates](./USAGE.md#page-anchored-dom-overlays)
  or [replace displayed pages](./USAGE.md#read-only-display-page-sources) with pages from other
  PDFs, including text and links, without modifying the original PDF or its downloads.
  Replacement printing is an explicit [opt-in](./USAGE.md#printing-display-replacements).
- **Rich PDF content:** read-only annotations and popups, attachments, document metadata,
  optional-content layers, and interactive AcroForms and pure XFA forms. Keeping edits requires
  [explicit filled-PDF export](./USAGE.md#saving-filled-forms). PDF JavaScript is never executed.
- **Present and print:** discrete-page presentation, browser fullscreen, and progressive
  [Screen Wake Lock](./USAGE.md#screen-wake-lock); controlled printing with page ranges,
  paper sizes, two-page sheets, and DPI settings on supported environments, plus browser-source
  and application-adapter routes.
- **Built for integration:** URL and in-memory loading, password handling, reusable viewers,
  shared workers, typed state and events, themeable/localizable controls, focus management,
  and reduced-motion support. See the [accessibility limitations](./CUSTOMIZATION.md#accessibility)
  when evaluating PDF content for assistive technologies.
- **SSR-friendly UI markup and DOM-based browser UI creation:** supports
  [CSP and Trusted Types-conscious deployments](./USAGE.md#strict-csp-and-browser-security-headers)
  without using HTML parsing sinks for generated browser controls.

> **Pre-1.0 status:** Public APIs, options, behavior, styling hooks, and the exact
> supported `pdfjs-dist` version set can change between minor releases. Pin exact
> versions, review release notes and `peerDependencies` before upgrading, and treat the
> peer dependency set, not this package version, as the PDF.js compatibility contract.

**PDF.js support policy:** The priority is supporting the latest PDF.js release after
qualification. Older releases are retained only when the same implementation supports
them without version-specific shims, fallback branches, or legacy adapters. While this
package is pre-1.0, a minor release may drop older PDF.js versions. Consumers can keep
an exact pinned viewer/PDF.js pair and upgrade both together, following release notes
and the new viewer release's `peerDependencies`.

## Guides

- [Usage guide](./USAGE.md): loading, lifecycle, options, profiles, public API, events,
  behavior, printing, security, and troubleshooting.
- [Customization guide](./CUSTOMIZATION.md): default, custom, and headless UI modes;
  markup bindings; styling; generated UI; and localization.
- [Architecture](./ARCHITECTURE.md): maintainer-only source, release-qualification, and
  implementation guidance.

## Default UI Preview

<img
  src="https://raw.githubusercontent.com/unilarva/pdfjs-viewer/main/assets/screenshots/default-ui-desktop-0.9.0.png"
  alt="Default PDF viewer with its outline sidebar and a fitted two-page spread on desktop."
  width="960"
/>

_Default UI in version 0.9.0, desktop Chromium, using the demo's generated sample PDF.
The viewer is cropped from the demo page; no custom viewer styling is applied._

<details>
<summary>Mobile-width preview</summary>

<img
  src="https://raw.githubusercontent.com/unilarva/pdfjs-viewer/main/assets/screenshots/default-ui-mobile-0.9.0.png"
  alt="Default PDF viewer at mobile width with compact controls and a single-column document."
  width="390"
/>

_Default UI in version 0.9.0, Chromium at a 390-pixel touch-capable viewport.
This is a responsive-layout preview, not a physical-device screenshot._

</details>

Run the [local demo](./ARCHITECTURE.md#development-and-contributing) to try the default UI
with the generated sample PDF or your own document. Screenshots are repository assets,
loaded from GitHub rather than bundled into the npm runtime package.

## Requirements

- A modern browser with ESM, private class fields, workers, `AbortController`, and
  standard DOM APIs. Distributed JavaScript targets ES2022.
- Current desktop and mobile Chromium, Firefox, and Safari/WebKit are supported.
  Automated mobile projects use desktop engine binaries with a touch-capable narrow
  viewport; they are interaction regressions, not physical Android/iOS qualification.
  Native selection handles and system print UI remain browser-owned.
- The consuming application must install an exact `pdfjs-dist` version declared in this
  release's `peerDependencies` (currently `6.4.299` or `6.5.438`). The package does not bundle PDF.js,
  its worker, fonts, CMaps, ICC data, or WASM assets.
- An ESM-capable bundler or browser setup. There is no CommonJS build.
- A browser document when constructing a viewer. SSR tooling can import the package,
  but viewer, worker, and browser UI creation must run client-side after the host exists.

| Import                                  | Purpose                                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| `@unilarva/pdfjs-viewer`                | Browser ESM runtime, utilities, and public TypeScript contracts.                          |
| `@unilarva/pdfjs-viewer/core.css`       | Functional viewer, text, annotation, XFA, and print CSS for custom/headless UI.           |
| `@unilarva/pdfjs-viewer/default-ui.css` | Functional CSS plus the complete generated default theme. Do not combine with `core.css`. |
| `@unilarva/pdfjs-viewer/package.json`   | Metadata for build tooling and compatibility checks, not a runtime module.                |

Only documented entry points are public. Implementation modules below `dist/` are not.

## Quick Start

Install the viewer and its exact PDF.js peer:

```sh
npm install --save-exact @unilarva/pdfjs-viewer pdfjs-dist@6.5.438
```

Give the host an explicit height; otherwise the scrollable document area can collapse:

```html
<div id="pdf-viewer"></div>

<style>
  #pdf-viewer {
    width: 100%;
    height: 100vh;
    height: 100svh;
    min-height: 24rem;
  }
</style>
```

For a full-viewport viewer, `svh` avoids resizing with mobile browser chrome. Use `dvh`
only when that resize is wanted. In an application shell, `height: 100%` works when every
ancestor through the shell has an explicit height.

Copy `node_modules/pdfjs-dist/build/pdf.worker.min.mjs` to your application's public
`/assets/pdf.worker.min.mjs` URL as part of the build, or use a
[bundler-specific worker recipe](./USAGE.md#worker-setup-by-bundler).
Then configure the worker, create a runtime, and pass it to the viewer:

```ts
import { PdfjsViewer, PdfjsViewerRuntime } from "@unilarva/pdfjs-viewer";
import * as pdfjs from "pdfjs-dist/build/pdf.mjs";
import "@unilarva/pdfjs-viewer/default-ui.css";

const rootEl = document.querySelector<HTMLElement>("#pdf-viewer");
if (!rootEl) throw new Error("Missing #pdf-viewer");

const runtime = new PdfjsViewerRuntime({
  pdfjs,
  workerSrc: "/assets/pdf.worker.min.mjs",
});
const viewer = new PdfjsViewer({ rootEl, runtime });

const result = await viewer.load("/documents/example.pdf");
if (!result.ok && result.reason === "error") console.error(result.error);

window.addEventListener(
  "pagehide",
  () => {
    viewer.destroy();
    runtime.destroy(); // After its last attached viewer.
  },
  { once: true },
);
```

The omitted `ui` mode is the complete default UI. Keyboard shortcuts are scoped to events
originating in the viewer; use `keyboard: false` to disable them. Import
`default-ui.css` only for default UI. Custom and headless integrations import `core.css`
only and provide their own shell styling.

The worker is intentionally not inferred, shipped, or downloaded. Keep it from the same
installed `pdfjs-dist` tree as the display API. The [usage guide worker recipes](./USAGE.md#worker-setup-by-bundler)
cover Vite, Webpack, static/CDN, and host-owned workers.

## Next Integration Steps

### Handle Readiness And Failure

Construct the viewer before starting a load so application state can subscribe to its root. Events
are dispatched directly from `rootEl`; they do not bubble, cross shadow boundaries, or cancel.
`pdf:ready` and a successful `load()` result both mean that the initial visible pages rendered.

```ts
rootEl.addEventListener("pdf:ready", () => {
  statusEl.textContent = "Ready";
});

rootEl.addEventListener("pdf:error", event => {
  const { error } = (event as CustomEvent<{ error: unknown }>).detail;
  console.error("PDF load failed", error);
  statusEl.textContent = "The PDF could not be opened.";
});

rootEl.addEventListener("pdf:statechange", event => {
  const state = (event as CustomEvent).detail;
  pageEl.textContent = `${state.currentPage} / ${state.pageCount}`;
});
```

`load()` returns an expected cancellation result when replaced, closed, destroyed, or cancelled by
a password prompt. A load failure returns an error result and emits `pdf:error`. Invalid input and
calls after `destroy()` throw or reject. See [lifecycle and readiness](./USAGE.md#lifecycle-and-readiness),
[error handling](./USAGE.md#error-handling), and [events](./USAGE.md#events) for the full contract.

### Choose A UI Mode

The default UI is a responsive complete viewer. It is the shortest route to production and can be
re-themed, localized, and composed with selected generated controls.

```ts
const viewer = new PdfjsViewer({
  rootEl,
  runtime,
  ui: {
    mode: "default",
    controls: { print: false },
  },
});
```

Use `ui: "custom"` to bind the document surface and only application-owned controls. Use
`ui: "headless"` for a package-created surface driven completely through methods and events. Both
require `core.css`, not `default-ui.css`. The [customization guide](./CUSTOMIZATION.md) documents
their CSS, DOM ownership, accessibility, and localization contracts.

### Configure Features Deliberately

Capabilities default to enabled, including search, text selection, outline, thumbnails, attachments,
annotation links/markup, forms, layers, and native-print routing. Disable capabilities that the host
does not expose, or configure them through their typed nested options:

```ts
const viewer = new PdfjsViewer({
  rootEl,
  runtime,
  pageLayout: "auto",
  fitMode: "auto",
  renderingProfile: "auto",
  features: {
    outline: { filter: true },
    thumbnails: true,
    forms: { interactive: true, xfa: true },
  },
  behavior: {
    zoomGestures: true,
    textSelectionPersistence: "sticky",
  },
});
```

PDF JavaScript is unsupported and never executed. Print, SaveAs, submission/network, rich-media, and scripting
annotation actions are filtered. Read-only markup, internal/external links, supported forms, and
optional-content layers remain independently configurable. See [common options](./USAGE.md#common-options)
for feature behavior and [security guidance](./USAGE.md#security-and-deployment-notes)
for deployment boundaries.

### Reuse And Clean Up

`close()` releases the current document while retaining the viewer and its controls for another
`load()`. `destroy()` is terminal and idempotent; generated UI is removed, while caller-owned roots
and custom markup are preserved. A viewer also destroys itself when its root disconnects.

```ts
await viewer.load("/documents/second.pdf");
await viewer.close();
await viewer.load(pdfBytes);
viewer.destroy();
runtime.destroy(); // Only after every attached viewer is destroyed.
```

One runtime normally serves every visible viewer in an application. The detailed guide covers shared
workers, multi-viewer activation, global keyboard scope, hash-backed navigation, downloads, document
queries, diagnostics, and controlled printing.

## Project History

This viewer began as part of [Unilaiva](https://unilaiva.aavalla.net), my songbook site. I
wanted readers to have a consistent experience across desktop and mobile browsers, inspired
by desktop Firefox's PDF viewer, which I felt was the best fit for reading and navigating a
songbook.

That use case shaped the priorities: an outline for finding songs, internal links, keyboard
navigation, book-like two-page presentation when space allows, and comfortable scrolling and
zoom gestures across devices. Over the years, the viewer grew beyond the original site, and I
began to see it as something other projects could use too.

In 2026, I found LLM assistance useful enough to help prepare it for that broader role,
including adding features the songbook had not needed, notably form support. That work led to
the decision to separate the viewer into a reusable open-source package. Its focus remains the
same: a comfortable reading experience, with the surrounding application free to make it its own.

## Development

Build, test, and local demo commands are in the
[maintainer guide](./ARCHITECTURE.md#development-and-contributing). Its architecture
and release-qualification guidance is not required to integrate the published package.

## License

Copyright © 2022-2026 Lari Natri. Licensed under [`Apache-2.0`](./LICENSE). PDF.js/`pdfjs-dist`
is a separate peer dependency under its own license.
