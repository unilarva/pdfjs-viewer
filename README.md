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
  pinch zoom on touchscreens and touchpads, [one-finger touch zoom](./USAGE.md#interaction-behavior),
  drag-to-scroll, rotation, viewer-scoped keyboard shortcuts, and document-local Back/Forward.
- **Adaptive, high-DPI rendering:** visible pages take priority, configurable profiles bound
  viewer-managed raster memory, and automatic detail overlays improve resolution at high zoom.
  Optional [geometric font rendering](./USAGE.md#font-rendering) helps keep larger embedded
  TrueType text visually consistent across zoom levels.
- **Find and follow content:** search with configurable case and diacritic matching, filtered
  outlines, thumbnails, internal links, and cross-page text selection that survives view changes.
  Share links to [named PDF destinations](./USAGE.md#pdf-named-destinations-and-navigation-state)
  or [open at a destination before the first render](./USAGE.md#initial-navigation).
  Search and selection use [PDF text, not OCR](./USAGE.md#document-features).
- **Application-owned extensions:** [map clicks or taps to PDF coordinates and navigate back to those points](./USAGE.md#pdf-page-points),
  or [anchor interactive controls to the page](./USAGE.md#page-anchored-dom-overlays).
  [Replace displayed pages](./USAGE.md#read-only-display-page-sources) with pages from other PDFs,
  including text and links, without modifying the original PDF or its downloads.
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
  and reduced-motion support.
- **SSR-friendly UI markup and DOM-based browser UI creation:** supports
  [CSP and Trusted Types-conscious deployments](./USAGE.md#strict-csp-and-browser-security-headers)
  without using HTML parsing sinks for generated browser controls.

**Document accessibility:** The viewer supports accessible controls, but it does not expose
a tagged PDF's headings, reading order, or other document structure to assistive technologies.
See the [accessibility details](./CUSTOMIZATION.md#accessibility).

> **Pre-1.0 status:** Public APIs, options, behavior, styling hooks, and the exact
> supported `pdfjs-dist` versions can change between minor releases. Pin both packages
> and check the new release's `peerDependencies` and [changelog](./CHANGELOG.md) before upgrading.

## Guides

- [Usage guide](./USAGE.md): loading, lifecycle, options, profiles, public API, events,
  behavior, printing, security, and troubleshooting.
- [Customization guide](./CUSTOMIZATION.md): default, custom, and headless UI modes;
  markup bindings; styling; generated UI; and localization.
- [Device compatibility](./DEVICE-COMPATIBILITY.md): browser support and device qualification.
- [Architecture](./ARCHITECTURE.md): maintainer guide to ownership, testing, and releases.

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

- A current Chromium, Firefox, or Safari/WebKit browser. The ESM build targets ES2022;
  there is no CommonJS build. See [device compatibility](./DEVICE-COMPATIBILITY.md)
  for what is tested on desktop engines versus physical devices.
- The consuming application must install an exact `pdfjs-dist` version declared in this
  release's `peerDependencies` (currently `6.4.299` or `6.5.438`). The package does not bundle PDF.js,
  its worker, fonts, CMaps, ICC data, or WASM assets.
- A browser document when constructing a viewer. SSR tooling can import the package and
  render default UI markup, but viewer, worker, and browser UI creation run client-side.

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
import * as pdfjs from "pdfjs-dist";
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

// Call when your application unmounts this viewer.
function disposeViewer() {
  viewer.destroy();
  runtime.destroy(); // Only if this is the runtime's last attached viewer.
}
```

Omitting `ui` selects the complete default UI. The worker must come from the same PDF.js
version and build tree as the display API; see [worker setup](./USAGE.md#worker-setup-by-bundler)
for Vite, Webpack, static/CDN, and host-owned worker options.

## Next Integration Steps

### Handle Readiness And Failure

Listen on `rootEl` before calling `load()`; [viewer events](./USAGE.md#events) do not bubble.
`pdf:ready` and a successful `load()` both mean the initial visible pages rendered, not that
search and other on-demand features are prepared. See [error handling](./USAGE.md#error-handling)
to distinguish failures, expected cancellations, and invalid calls.

### Choose A UI Mode

Use the [default UI](./CUSTOMIZATION.md#ui-modes) for generated controls you can theme, localize,
or selectively omit. Use `ui: "custom"` to bind your own markup, or `ui: "headless"` for a
package-created surface driven by methods and events. Both use `core.css` instead of `default-ui.css`.

### Configure Features Deliberately

Use [options](./USAGE.md#common-options) to configure features, layout, rendering, and behavior.
Keyboard shortcuts are viewer-scoped by default; set `keyboard: false` to turn them off.
When embedding untrusted PDFs, review the [security and deployment notes](./USAGE.md#security-and-deployment-notes).

### Reuse And Clean Up

Call `close()` to release the current document and keep the viewer for another `load()`.
Call `destroy()` to end the viewer's lifetime; it preserves caller-owned markup. Multiple
viewers can share a runtime; destroy it only after the last viewer. See the
[lifecycle guide](./USAGE.md#lifecycle-and-readiness) for teardown details.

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
