# `@unilarva/pdfjs-viewer` Architecture And Maintenance Guide

This guide explains ownership boundaries, dependency direction, and the procedures that
span multiple owners in `@unilarva/pdfjs-viewer`. Start with the [lifecycle map](#lifecycle-hierarchy)
to decide which lifetime owns a resource and what must settle before it can be released.
This is maintainer documentation, not a public API reference or a source-file inventory.

Consumer documentation starts in [`README.md`](./README.md), with integration and API
details in [`USAGE.md`](./USAGE.md) and UI contracts in
[`CUSTOMIZATION.md`](./CUSTOMIZATION.md). All three ship in the npm package alongside
this guide and [`DEVICE-COMPATIBILITY.md`](./DEVICE-COMPATIBILITY.md), so documentation
links remain available to consumers of an installed release.

- **Tracing an operation?** Start with [Core Procedures](#core-procedures).
- **Moving code between owners?** Use the [Complete Owner Checklist](#complete-owner-checklist).
- **Running tests or preparing a release?** See [Development And Contributing](#development-and-contributing)
  and [Release And Distribution](#release-and-distribution).

Every emitted TypeScript module has module-level TSDoc for its local role and audience.
Use the headers to find implementation owners and this guide to understand their shared
invariants. Keep both consistent with the implementation when moving a boundary.

## Contents

- [Lifecycle Hierarchy](#lifecycle-hierarchy)
- [Module Status And Audience](#module-status-and-audience)
- [Dependency Direction](#dependency-direction)
  - [Runtime And Browser Context](#runtime-and-browser-context)
  - [View, Page Sources, And Raster Work](#view-page-sources-and-raster-work)
  - [Navigation, Search, And Input](#navigation-search-and-input)
  - [Document Content And Its Presenters](#document-content-and-its-presenters)
  - [Print Jobs And Browser Handoff](#print-jobs-and-browser-handoff)
  - [Extensible Public Contracts](#extensible-public-contracts)
  - [UI And Stylesheet Ownership](#ui-and-stylesheet-ownership)
- [Lifecycle Details](#lifecycle-details)
  - [Viewer Setup And Shutdown](#viewer-setup-and-shutdown)
  - [Screen Wake Lock](#screen-wake-lock)
  - [State And Document Teardown](#state-and-document-teardown)
  - [Download](#download)
- [Core Procedures](#core-procedures)
  - [Display Page Sources](#display-page-sources)
  - [Rendering](#rendering)
  - [Thumbnail Rendering](#thumbnail-rendering)
  - [Layout Reset](#layout-reset)
  - [Search Publication](#search-publication)
  - [Text Presentation And Selection](#text-presentation-and-selection)
  - [Navigation Intent](#navigation-intent)
  - [Forms, Layers, And Printing](#forms-layers-and-printing)
- [Facade Boundary](#facade-boundary)
  - [Current Facade Coordination](#current-facade-coordination)
- [Evolving The Architecture](#evolving-the-architecture)
  - [Complete Owner Checklist](#complete-owner-checklist)
- [Future Design Readiness](#future-design-readiness)
  - [Potential Facade Decomposition](#potential-facade-decomposition)
  - [Future Feature Readiness](#future-feature-readiness)
  - [Deferred Tagged-PDF Reading View](#deferred-tagged-pdf-reading-view)
- [Release And Distribution](#release-and-distribution)
  - [Publication Boundary](#publication-boundary)
  - [Security And Browser Qualification](#security-and-browser-qualification)
  - [Standalone Publication And CI](#standalone-publication-and-ci)
  - [Qualifying A New PDF.js Release](#qualifying-a-new-pdfjs-release)
- [Development And Contributing](#development-and-contributing)
  - [Rendering Benchmarks](#rendering-benchmarks)
- [Mechanical Guardrails](#mechanical-guardrails)

## Lifecycle Hierarchy

1. **Viewer:** Construction is document-free; the viewer starts `closed`. The facade and
   viewer `LifecycleScope` own [setup and shutdown](#viewer-setup-and-shutdown), including
   control bindings, listeners, observers, and runtime registration. Close and replacement
   leave this lifetime intact; `destroy()` ends it.
2. **Load request:** Each admitted `load()` advances the request identity and settles its public
   result exactly once. The latest request wins; an older in-flight request settles as cancelled
   with a specific cause and cannot publish its proxy, state, or error into a successor.
3. **Document:** Each admitted document owns its layout, models, preparation, interaction,
   and scheduled callbacks until close, replacement, or destroy. The facade invalidates
   publication before [draining the old document](#state-and-document-teardown).
4. **Render operation:** `DocumentRenderer` owns the render-document identity; its private
   `RenderScheduler` owns per-page commit authority and physical concurrency accounting.
   [Cancellation](#rendering-and-presentation-lifecycle) revokes commit authority immediately,
   but the exact operation still counts against concurrency and retains physical resources
   until settlement. Replacement work can start when its capacity and surface checks pass.

## Module Status And Audience

The package `exports` map exposes only the package root, `core.css`, `default-ui.css`, and
`package.json`. Consumers import supported runtime values and types from
`@unilarva/pdfjs-viewer`; emitted internal files are not supported subpath APIs.

A symbol is part of the supported root API only if `src/index.ts` explicitly exports it.
Use `dist/index.d.ts` to inspect the installed release's root declarations. The
non-bundled build also emits implementation modules: emission, an exported declaration
in an internal file, or a direct source import in a package test does not grant public
status. Internal exports serve other modules or intentional test seams; constructor-local
contracts stay file-local.

In a source checkout, `scripts/source-entries.mjs` lists the explicit build entries and
the source modules contributing to the root API. It derives the private emitted set and
records the expected root runtime and type exports for validation. For a new source file,
update the manifest and its module header; change the public allowlists only for an
intentional API addition. See [Mechanical Guardrails](#mechanical-guardrails).

## Dependency Direction

`PdfjsViewer` is intentionally the facade and cross-owner coordinator. It owns public
lifecycle ordering, generated/custom control integration, cross-owner panel effects,
gesture integration, progress/events, and search presentation state. Private owners do
not import the facade. Planners, policies, and validators work on values; they do not
own viewer lifecycle or DOM orchestration.

`viewer-contracts.ts` owns public viewer structure. The facade and private owners import
those contracts directly. The sole reverse reference is type-only:
`PdfjsViewerPrintContext.viewer` names the public facade instance supplied to adapters
and emits no runtime dependency.

### Runtime And Browser Context

- `PdfjsViewerRuntime` owns the PDF.js display API identity, worker configuration and lease,
  viewer registration, and participation in package-global keyboard routing. One router
  per owning `Window` owns that window's listener and sends each event to the exact runtime
  registration most recently selected by explicit `setActive(true)`; deactivation,
  unregistration, and runtime destruction release only matching ownership. Consumers
  explicitly supply every runtime with a compatible PDF.js display API module, such as
  `pdfjs-dist/legacy/build/pdf.mjs`. That module remains runtime-owned. The facade obtains
  `getDocument()` only through its resolved runtime. A worker lease is compatible only
  when the PDF.js module and worker configuration identities all match, preventing API
  and worker build/version mixing. The first claim stages its lease privately and publishes it
  only after installing PDF.js worker globals succeeds; failed installation restores changed
  globals and terminates any package-created worker. The first successful lease captures prior
  PDF.js worker globals; final release terminates only a package-created worker and restores each
  prior value only while the global still contains the package-installed value, preserving external mutation.
  Every viewer receives an explicit runtime. A package-private `PdfjsViewerRuntimeAccess`
  capability bridge exposes registration and worker checks to the facade without presenting
  the runtime itself as a controller.
- The facade fixes the browser context at construction: one immutable `rootEl.ownerDocument`
  and its required `defaultView` define constructors, focus, selection, hit testing, media/DPR,
  timers/frames, observers, downloads, print context, and keyboard routing. Direct bindings
  must belong to that document. Exact mount documents remain the node-creation authority.
- `pdfjs-compatibility.ts` owns qualified PDF.js API-shape
  adaptations, including the `getMarkInfo()` runtime-`Map`/generated-type mismatch,
  workerPort access, optional-content cloning, annotation/XFA invocation, and policy-free
  exact render-task cancellation mechanics. State, scheduling, and lifecycle policy stay
  with the calling owners.

### View, Page Sources, And Raster Work

- `DocumentView` is the canonical view owner. Its private `PageLayoutEngine` owns
  monotonic topology and geometry revisions, reading-position policy, and the exact surface
  registration epochs; the facade does not instantiate the engine or project its state.
  `DocumentView` owns page-surface construction and attachment, canonical wrapper sizing,
  reflow, scale/fit/rotation/layout, detached render snapshots, and text viewport demand.
  The facade acquires the exact reference-row pages before committing one latest-wins
  view intent. Failed or superseded preparation cannot partially mutate the canonical
  view. Facade-owned pending rotation lets unresolved relative requests accumulate without
  stale settlement clearing a newer target.
- `DocumentPageUsage` admits usage before `getPage()` and keeps shared PDF.js page proxies
  live until every admitted use releases. Close rejects new use and awaits those users.
  The [display-source resolver](#display-page-sources) sends display-derived consumers to
  the exact canonical or auxiliary source; it does not change canonical page identity,
  layout, or destinations. Each auxiliary document retains its own page-use owner.
- `DocumentRenderer` owns [main and detail raster work](#rendering), including effective
  rendering policy, output identity, atomic canvas commit, readiness, and committed main-canvas
  sizing. Its private scheduler owns queue and operation transitions, not committed bitmap metadata.
  Admission suspensions are viewer-scoped and survive document reset/replacement. Annotation backing
  stores use exact per-canvas owner references across active renders, committed/direct/placeholder
  output, replacement, and settling presentation; a backing store is zeroed only when its final exact
  owner releases it. Named canvas arrays are flattened to exact backing stores. Output rebinding
  inherits the previous owner's references even after PDF.js presentation consumes the canvas map.
  After presentation/text eviction, `DocumentView` replaces the exact zero-sized main canvas
  and advances its surface registration. Resizing alone leaves browser-owned font/shaping caches
  alive on the retained canvas host. Replacement preserves the wrapper, overlays and geometry;
  old asynchronous leases become stale, and preserved output is never replaced by this path.
- `DocumentThumbnails` owns [thumbnail demand and rendering](#thumbnail-rendering), sharing
  page use and raster arbitration but not queues or canvases with the main renderer. Thumbnail pixel
  eviction replaces its current painted canvas with a shallow
  zero-sized clone, preserving placeholder attributes/geometry and sibling controls while
  transferring resize observation on the next viewport-demand frame only for exact-current,
  active near-visible demand, rather than creating a new target during resize delivery. Stale-item cleanup
  cannot replace or observe a successor document's canvas; active temporary writers and
  retained replacement bitmaps keep their existing physical-settlement ownership.
- `RasterWorkCoordinator` owns viewer-scoped raster arbitration. Urgent main-view pressure,
  motion, transient view work, and effective rendering/view inactivity revoke the one background lease; the
  lease remains occupied until PDF.js physically settles. Exclusive acquisition suspends both
  raster owners with exact tokens, revokes background work, awaits all captured physical drains,
  and resumes only those tokens when the exclusive lease is released.
- Page overlays live under `DocumentView`, not the raster owner. `DocumentPageOverlays`
  positions registrations in native PDF coordinates using the actual PDF.js viewport clone
  for crop boxes, user units, scale, and rotation. The facade acquires a page through
  `DocumentPageUsage`, checks the captured document token, registers the overlay, and
  immediately releases the page use. Geometry notifications follow page-surface
  transactions, not scrolling or bitmap replacement. Page-local hosts are pointer-transparent
  outside consumer elements. Host activity hides and inerts current and future hosts without
  changing consumer nodes or publishing geometry. Activity survives document reset;
  registrations do not. Disposal and reset remove registered elements and listeners from
  the viewer's surfaces. Controlled printing never consumes overlay DOM.
- Page-point hit testing checks the exact surface against the browser hit target, then
  inverts the renderer's existing PDF.js viewport using CSS-relative ratios. It acquires no
  page and caches no extra transform. Point jumps prepare canonical target-row geometry,
  validate the crop before starting a navigation intent, and install exact sizes without
  refitting. The shared destination path positions the point; pending render geometry
  preserves its scrollport offset until independent movement. Replacement-page hits map
  back into the canonical crop box using the already validated geometry.

### Navigation, Search, And Input

- `DocumentNavigation` supplies detached outline and destination models and persistence
  policy; PDF named destinations, outline destinations, and prefix-stripped navigation
  destination IDs are distinct. `DocumentNavigationHistory` owns bounded document-local
  Back/Forward stacks, not browser history, URLs, or the navigation-state adapter. It accepts
  normalized baseline rendered-page locations neutral to viewer rotation. Geometry restoration
  must succeed through `DocumentView` before stack mutation. The facade owns [movement and commit
  policy](#navigation-intent); controls and outline presentation send semantic commands without
  reading or mutating canonical geometry.
- `DocumentSearch` owns the immutable text index and query model. The facade owns
  [search publication](#search-publication), panel intent, UI match selection, ARIA, and IME behavior.
  `DocumentTextPresentation` owns exact mappings to the runtime's PDF.js `TextLayer`, highlights,
  and selection behavior on admitted surfaces. The facade owns the public mode and sequences work
  across owners; see [Text Presentation And Selection](#text-presentation-and-selection).
- `PointerScrollController` and `ZoomGestureController` own transient gesture state, not canonical
  scale or position. The facade admits DOM events, coordinates selection and touch zoom CSS, and
  sequences the sole canonical zoom commit through `DocumentView`. In text-selection mode, a
  primary mouse press on mapped text keeps native selection; paper and other textless targets
  route to ordinary drag scrolling. Safari
  WebKit gesture events take exclusive ownership if Pointer Events also report the pinch.
  Document-level terminal listeners let either stream settle when targeting changes.
  One-finger zoom uses the pinch Pointer Events lifecycle, including detached targets; cancelable
  `touchmove` lets a qualifying drag take over from native scroll. It anchors at the second tap
  and settles before a new pinch. Cancelling only the preview preserves live pointers, while
  hiding the page discards the interrupted drag.
- `ViewerFullscreen` owns the browser mechanics: it derives active state from the exact
  `document.fullscreenElement`, serializes requests toward the latest desired state, and never exits
  another element's session. The facade owns feature admission, public results/events, controls,
  and document-scoped presentation coordination. Presentation entry snapshots the canonical view
  and location, suppresses panels without discarding open/selected state, stops continuous
  gestures, requests fullscreen while activation exists, and uses the existing view transaction
  to fit one page. Entry and exit coalesce resize work until the view transition settles.
  Entry honors pending explicit page or point navigation, including to a spread's second page.
  An explicit presentation-page anchor, updated only by intentional navigation, governs resize,
  delayed measurement, scroll anchoring, and deferred view scrolling. Exit restores ordinary
  layout/fit/scale and the location reached, unless newer navigation takes precedence while exit
  waits for geometry. It then releases panel suppression, restores focus, and reconciles rendering.
  When fullscreen and presentation coexist, exiting or losing either exits both.
  Replacement, close, host deactivation, root disconnection, and destroy
  invalidate stale mode work before asynchronous fullscreen settlement can publish state.
- Presentation input bypasses continuous pointer scrolling. `PresentationInputController`
  translates keyboard, vertically dominant wheel deltas with cooldown, tap zones, bounded vertical
  flings, and overlay controls into discrete step, boundary, and exit commands. Deactivation
  synchronously clears timers, pointer state, wheel accumulation, and click suppression. This
  controller knows neither PDF.js nor fullscreen, document identity, history, or view geometry.

### Document Content And Its Presenters

- `DocumentInformation` joins lazy metadata requests, normalizes PDF.js `Map`-based custom
  and mark information and `Set`-based permissions, and caches one settled document-lifetime
  result. Public callers receive fresh detached projections; info-dictionary values, parsed XMP,
  fingerprints, explicit permissions, capabilities, and tagged-PDF flags remain distinct.
  It does not call `getDownloadInfo()` to force size discovery on range-loaded documents.
  The generated information dialog consumes this projection; custom and headless hosts own
  their own metadata UI. The presenter rejects stale results and does not query PDF.js.
- `DocumentAttachments` joins one catalog read, normalizes map keys into opaque document-scoped
  IDs, and returns detached metadata. It joins bytes per ID only while a read is in flight;
  uncancellable reads remain cleanup dependencies after public cancellation.
  `DocumentAttachmentsPresentation` owns one preparation-to-DOM handoff per document,
  localized loading/empty/error/list state, per-item feedback, and stale-result rejection.
  It emits attachment IDs, not browser actions; the facade owns
  [Blob creation and activation](#download).
- `DocumentLayers` owns display-intent optional content. It acquires the
  active proxy's initial configuration before first render, detaches order and group data,
  records loaded/default and current visibility, and publishes a monotonically
  revised fresh PDF.js configuration with its exact promise. Published configurations are
  never mutated. Atomic requests reject unknown IDs before staging and use PDF.js
  `setVisibility(..., true)` so radio-button groups retain PDF semantics. Same-turn requests
  are latest-wins while inheriting staged choices; replacement synchronously revokes them.
  Acquisition failure is a stable feature-local error: the Layers view becomes unavailable and
  ordinary rendering continues without retaining a previous document's configuration.
  `DocumentLayersPresentation` renders the detached tree as nested fieldsets and checkboxes,
  delegates one atomic mutation at a time,
  owns loading/empty/error/reset presentation and focus retention, and never accesses PDF.js.
  The facade installs each committed configuration across main raster, thumbnail, and
  annotation owners and then dispatches `pdf:layerschange`.
  Static layer hierarchy/name data is normalized once per document. Visibility projections
  share unchanged frozen branches; no-op mutations retain the revision and published tree.
  A staged configuration is transferred at commit, not cloned a second time. The layer
  panel defers checkbox creation until opened and preserves control DOM/focus thereafter;
  closed-panel visibility and text changes are applied when it is reopened.
  Authoritative presentation publication supersedes pending UI settlements, so reentrant
  consumer mutations cannot be rolled back by an older checkbox/reset result or error.
  `LayerPageDependencies` indexes caller-attested complete displayed-page effects. The facade
  validates its required opaque ready-document token and clears the index at
  load admission, replacement, close and destruction. Unknown changed IDs force global
  invalidation; known empty sets mean authoritatively no displayed-page effects. Actual
  changed IDs include implicit radio-group changes and are computed by `DocumentLayers`.
- `DocumentFormState` owns document-scoped form values, not DOM, browser activation, raster
  work, or print jobs. It captures visible loaded values from the PDF.js field-object `Map`
  plus initial annotation storage, keeps every widget binding and
  affected page for each logical ID, translates namespaced storage access, owns dirty/storage/page
  revisions, resets to loaded values, and queues uncancellable exports by revision. Equal revisions
  join one save, newer revisions queue one latest save, and every caller receives detached bytes.
  Optional field-index and metadata reads run behind a stable unavailable form facade and never gate
  ordinary document rendering. Their all-started settlement belongs to document teardown; late current
  completion publishes availability or degradation through `DocumentPresentation`.
  `DocumentPresentation` owns annotation-derived page DOM and interaction. It
  acquires annotations only through renderer-admitted exact presentation contexts and uses
  the runtime-injected PDF.js `AnnotationLayer` through a narrow package link-service adapter.
  Before PDF.js sees data, an explicit action matrix admits only safe external/internal links,
  navigation-only named actions, atomic optional-content actions, and page-local attachments;
  Print, SaveAs, submit/network, rich media, and scripting are removed. The owner
  admits notes, markup, stamps, free text, ink, popup-parent pairs, and local files according to
  `annotationMarkup`, while raster appearances stay in the page render. It owns exact layer
  instances, safe icon/download URLs, localized fallback labels, focus/open-popup placeholder
  retention, exact surface/raster/map/data/config identity, synchronous destruction, and stale-work
  rejection. Renderer presentation currentness governs asynchronous acquisition and publication
  only; once published, durable interaction is admitted by the owner's exact layer, lease, and document
  generation identity rather than by the settled renderer lane. It consumes `DocumentFormState` and emits
  semantic destination/named-navigation intents; the facade executes movement, routes optional-content
  transactions to `DocumentLayers`, and supplies lifecycle-tracked attachment reads. For forms it
  retains page DOM, focus pins, cross-page Tab continuation, and visible reset synchronization. Every
  AnnotationLayer-facing widget ID, field name, and field-object ID receives a package-owned
  per-viewer namespace; the adapter removes it before accessing original storage keys. This makes
  PDF.js's document-global `querySelector`/`getElementsByName` implementation safe without
  patching PDF.js or restricting the application to one form viewer.

### Print Jobs And Browser Handoff

The facade owns print permission, route admission, and public results. `ViewerPrintSetup`
owns the controlled-native dialog, not the print job; other routes bypass that setup.
`DocumentPrint` owns the native job up to invocation, including exclusive raster admission,
print-intent rendering, and scratch/encoded resources. On accepting an invocation,
`NativePrintCoordinator` claims its own window-scoped dialog slot and takes responsibility
for output cleanup and release of the exact exclusive raster lease, in that order. This
handoff can outlive document close or viewer destroy. See
[Forms, Layers, And Printing](#forms-layers-and-printing) for the full procedure.

### Extensible Public Contracts

Four public contracts define stable extension points for capabilities that can grow independently:

- PDF sources accept URL/byte shorthand and discriminated `url`/`data` descriptors.
  Public `load()` input is immediately normalized into one private discriminated
  source model used by state, diagnostics, generated UI, and PDF.js loading. Descriptors expose optional
  filename metadata. The viewer does not retain a second byte copy at load time. Byte-backed
  download asks the active PDF.js proxy for complete data only on demand, then uses a short-lived
  Blob URL; URL-backed download uses the source URL directly.
- Public and private search matches contain ordered source segments. `DocumentSearch` matches
  one concatenated original-text stream per page and maps each result back to exact PDF.js
  text-item UTF-16 ranges for `DocumentTextPresentation` and the detached public projection.
- The sidebar shell exposes open and selected-view state independently of each view's content.
  New managed views need their own complete owner and view-specific bindings; sharing the
  shell does not grant ownership of another view's preparation or DOM.
- Annotation and document-content policy uses separate `features.annotationLinks`,
  `features.annotationMarkup`, `features.forms`, and `features.layers` categories. `DocumentPresentation`
  keeps annotation/AcroForm and pure-XFA DOM as separate branches. Pure XFA uses only the runtime-injected
  `XfaLayer`; mixed XFA never calls `getXfa()` and uses its AcroForm fallback.

### UI And Stylesheet Ownership

The viewer creates and owns its default shell. The host owns shells it supplies, including HTML
from the pure `renderPdfjsViewerUi()` renderer; custom mode binds to those shells without adopting
them. Keep shell ownership separate from the renderer's `variant` option. See the
[markup factory and binding contract](./CUSTOMIZATION.md#pre-render-and-bind-ui-markup).
The optional document-information action and dialog are controlled by
`ui.controls.documentInformation` in default mode only. Custom and headless shells do not expose
information bindings or stable information-dialog hooks; they call the facade's detached metadata
query and own markup, translation, formatting, and lifecycle. Generated UI therefore remains
downstream of and optional to the metadata model and public API.
`ViewerDialog` handles native-modal backdrop dismissal and opener focus restoration for
the generated information dialog and controlled-native print setup.
Generated default and custom variants share `.pdf-close-layout` wrappers; the default theme
alone styles them as grid overlays for menu and modal close buttons:
the full-height `.pdf-close-content` and close-first `.pdf-close-rail` share one grid area.
The rail is sticky within the complete content, not a short header, and its close button
has a constant subtle shadow. Inert icon placeholders share the close button's intrinsic
sizing to reserve its footprint in headers and wrapping menu actions. This is default-theme presentation,
with no scroll listeners, runtime state, or changes to custom UI hook contracts.
The facade chooses document progress phases and values; `DocumentProgressFeedback` owns
projection and transition timers for the optional native `.pdf-document-progress` element.
Unknown network totals are indeterminate. Render progress ends at initial readiness, not
on later renders of the same document. `ViewerPrintSetup` owns the separate native
`.pdf-print-progress` element and its dialog-scoped lifecycle.
Preparation indicators require no package-owned spinner elements: owners publish exported
state classes on existing bound presentation elements. `default-ui.css` supplies pulsing-circle
presentation, while custom consumers may replace or omit it without changing bindings.

Custom interactive elements resolve through `viewer-ui-discovery.ts`: typed direct bindings take
precedence, then stable categorized selectors provide fallback. Every singular fallback must
match exactly one element of its required native interface; absent optional hooks resolve to
`null`, and the container is the sole required discovery hook. Directly bound controls may
live outside their panel, the control discovery scope, or `rootEl`; generated document
surfaces remain descendants of the bound container. Print descendants always resolve within the
print dialog and its form. A direct print descendant requires and must be contained by the resolved dialog; the
controlled-native setup owner receives the complete resolved print schema and never re-queries
host markup. `.pdf-search-extension` and
`.pdf-menu-extension`, also marked by `data-pdfjs-viewer-extension`, are host-owned insertion
slots in generated markup. They are not discovered viewer bindings, and the pure renderer
does not accept raw HTML. The default menu places its menu slot after primary actions and
before the Text Selection action.

`ViewerPanels` owns viewer-lifetime sidebar and toolbar-popover interaction, including
open/selected state, overlay policy, dismissal, mutual exclusion, and focus/selection
retention. Host deactivation hides and inerts the shell and every managed view, including
direct bindings outside the shell. Primary buttons use `aria-pressed`, overflow entries
use radio-menu state, and view panels remain labelled regions. The shell emits semantic
open/close effects; feature preparation and content belong to the outline, thumbnail,
attachment, and layer owners, not the shell.

`ViewerNavigationControls` receives the resolved toolbar page and history bindings as a group. It
owns their listeners, drafts and composition, press recognition, and focus/ARIA behavior. The facade
projects document readiness, current or pending page, row boundaries, and history availability, and
the controls send row steps, page jumps, and history commands back. The controls neither read the
viewer state nor choose destinations or commit history. Document replacement resets local input and
press state; the viewer scope removes listeners on destroy or construction rollback. With no bound
controls, there is no controller. Generated labels still refresh through the existing default UI
text path; direct bindings keep caller-provided labels and structure.

`generated-ui-options.ts` normalizes package labels and formatter callbacks at construction.
Package presenters consume the resulting text snapshot and refresh when it is replaced through
[`setUiText()`](./CUSTOMIZATION.md#customize-and-localize-the-ui). Locale policy stays out of
document, search, and layout models.

`core.css` is the functional viewer-surface contract: page geometry, annotations, XFA, text layers,
selection/search overlays, pinch behavior, sidebar-panel hidden state, thumbnail-canvas sizing,
pointer-scroll cursors, native print-output sheets, and custom/headless surface rules. It marks PDF.js-adapted
renderer sections separately from package-specific functional sections. It intentionally contains
no generated control, sidebar-content chrome, dialog layout, theme, backdrop, or motion rules. Custom
thumbnail UI must define `--pdf-thumbnail-width`. The build generates `default-ui.css` by appending the
`default-ui-theme.css` source fragment to `core.css`, aggregating those functional rules with the
default UI layout and theme. A custom
consumer imports `core.css` and owns control styling; importing `default-ui.css` opts into the
package theme. It is one aggregate output, so default consumers import `default-ui.css` alone;
custom/headless consumers import `core.css` alone. The neutral custom shell is intentionally outside
default-theme selectors.
The functional content geometry includes one zoom-relative leading row gap and the existing trailing
row gap. Initial layout and page-one navigation target the measured first-row top, keeping page 1
flush with the scrollport; only explicit upward scrolling reveals the leading space. The leading
inset remains part of measured DOM geometry so zoom, destinations, current-page selection, custom
CSS, and render planning do not need parallel offset rules.

`PageLayoutEngine` normalizes configured horizontal and vertical gaps against a named 600-CSS-pixel
reference-page short edge. Current canonical scale and the stable document base-page dimensions
therefore determine gap geometry without mutable Fit history: documents with different intrinsic
units but the same displayed reference-page size receive the same gaps, and both Fit-driven resizing
and explicit zoom scale them. Zero remains zero; nonzero results are bounded to 1 CSS pixel through
the greater of 1 CSS pixel and sixteen times the configured value. The engine uses the same resolved
values for DOM gaps, row bounds, overflow, visibility, Fit, and automatic spread eligibility. Both
axes use one shared multiplier, so reaching the upper bound caps them together and, outside the
intentional 1-pixel floor, preserves their configured proportion.
`DocumentView` installs the resolved values on the content wrapper; rows inherit them through
their inline gap and margin declarations. The leading inset in `core.css` gets the same vertical
value through a separate property so a host's inset override does not change spacing between rows.
Row tops and heights still come from the live DOM, including custom CSS.
The default shell names its size container `pdfjs-viewer`; toolbar, sidebar, and popover behavior
responds to the embedded viewer's dimensions rather than the page viewport. Short/narrow menus stay
absolutely positioned inside that container. Top-layer dialog outer bounds remain viewport-based,
while dialog descendants query the `pdfjs-dialog` inline-size container. Custom UI consumers own
their responsive shell and receive none of these theme breakpoints from `core.css`.

Package-owned outer selectors use the hyphenated `.pdf-*` namespace; PDF.js does not use those
exact class names. Adapted renderer sections nevertheless retain descendant classes that PDF.js
itself emits, including text-layer `.markedContent`/`.endOfContent`, annotation subtype/content
classes, and `.xfa*` structure. Those descendant names are an engine integration contract, not
package naming: every supported PDF.js version qualification or upgrade must compare its generated
DOM and `pdf_viewer.css` against these selectors and update the adapted subset together.
`PDFJS_CSS_COMPATIBILITY_MANIFEST` makes a deliberately small part of that review mechanical: it
parses the candidate stylesheet, checks required upstream declarations and their translated local
counterparts, and checks emitted-class sentinels in the exact standard or legacy runtime module.
Conditional declarations cannot satisfy base requirements. The manifest is not a stylesheet
equality test and sentinel strings are not DOM-shape proof, so real browser fixtures remain the
authority for geometry, hit testing, form controls, rotation, forced colors, and XFA display/print.
Intentional differences include package-prefixed roots, package-owned selection/search overlays,
targeted annotation interaction policy, the form-field background replacement, and omission of
unsupported editor/media/highlight rules. Each adapted-rule change requires an explicit manifest
rationale and behavioral review. The adapted subset retains the upstream `.xfaTb > div`
table-cell alignment in both display and native-print subsets.

Every functional selector is bounded by `data-pdfjs-viewer-root`, which the facade adds to its
root, owned shells, and external bound functional surfaces without removing host-preexisting
markers. Only package-namespaced native-print roots/sheets remain global because their ownership
is transferred to the document body for native printing. Package keyframes are namespaced.

Automatic two-up eligibility is an internal `DocumentView`/`PageLayoutEngine` decision for
`pageLayout: "auto"`, based on PDF preference and current geometry. There is no separate public
`behavior.autoTwoPage` option.

`ARCHITECTURE.md` ships with the package so maintainers can inspect the exact release's boundaries.
Public symbol semantics remain documented on their package-root exports. The package also ships
every runtime module and transitive declaration needed by the non-bundled graph, plus JavaScript
source maps with embedded source content for debugging. Declaration maps are omitted because their
TypeScript source targets are not published.

## Lifecycle Details

### Viewer Setup And Shutdown

Option normalization and duplicate-ID/runtime preflight precede DOM setup. Hook discovery
can still fail after root markers and generated UI are installed, triggering rollback.
The facade assigns callbacks, listeners, timers, frames, and cleanup to the viewer or
document `LifecycleScope` according to the resource's lifetime. Register permanent releases
where resources are acquired. Scope cancellation invalidates callbacks before disconnecting
observers, unregistering exact keyboard ownership, and detaching an attached runtime.
Global keyboard activation commits only after setup succeeds.

Wake lock and fullscreen stop first so mode callbacks cannot run during document teardown.
Normal destruction then invalidates the live document before cancelling the viewer scope;
failed construction instead cancels the initial document scope and cleans up only initialized
owners. Teardown removes the generated shell and package-added markers after the initialized
view is reset. It does not remove the host root or strip preexisting markers from surviving
elements. Reset leaves a caller-bound document container in place but clears all its children.
Dedicated sidebar content mounts are also viewer-managed. Keep caller-owned controls outside
managed content mounts, whose children can be replaced during use or cleared during teardown.

### Screen Wake Lock

`viewer-screen-wake-lock.ts` is a private viewer-lifetime mechanics owner, independent of PDF.js.
It receives the owning window's `navigator` and a diagnostic callback, not ambient globals or
semantic viewer state. The facade owns policy validation, selected `state.screenWakeLock`,
feature admission, public setter/state publication, UI synchronization, and semantic reconciliation.
It computes desired locking from feature availability, terminal lifetime, host `setActive()` state,
owning-document visibility, browser-authoritative exact-root fullscreen, and presentation mode.
It passes desired state to the mechanics owner and uses the existing document-visibility listener,
not a competing owner listener. Rendering's hidden-document opt-out does not bypass wake-lock
visibility eligibility. CSS/layout visibility is deliberately not inferred: host activity is explicit.

The enabled feature defaults to `true`; selected policy defaults to `"presentation-only"`.
The five-value `PdfjsViewerScreenWakeLockPolicy` is a package-root public contract.
`setScreenWakeLock(policy): void` validates even when the feature is disabled and may still update
selected policy/state, but disabled viewers create no wake-lock owner, requests, wake-lock-specific
listeners, generated controls, or active custom bindings. There is no separate getter beyond state,
nor a public held/support status projection. Generated/custom radios are policy controllers, never
Wake Lock API owners; generated-control composition is separate from feature availability.

Reconciliation retains a current sentinel while desired state remains true, including transitions
between qualifying presentation/fullscreen modes. False desired state releases only this owner's
sentinel. Pending requests remain serialized: changes update desired state and invalidate the
acquisition generation rather than starting overlapping requests. A late success from an invalidated
generation, after ineligibility, or after destruction must release its exact returned sentinel,
never publish it as current. Once pending work settles, reconciliation follows the latest desired
state. Old sentinel release events can discard only that exact current sentinel, never a newer one.
Browser-initiated release triggers reconciliation and an eligible reacquisition attempt; visibility,
activity, policy, and mode changes also reevaluate eligibility after failure.

Ownership spans construction through terminal, idempotent `destroy()`, not document reset.
`load()`, replacement, and `close()` do not independently release an otherwise eligible `"always"`
lock; mode exit can naturally invalidate mode-dependent eligibility. Destruction invalidates pending
generations, removes release listeners, and releases owned sentinels, including late acquisitions.
An owner must never discover, replace, or release application-owned or other viewers' sentinels.

Unsupported APIs, rejected requests/reacquisitions, and browser/OS releases are non-fatal progressive
enhancement. Handle asynchronous failures without unhandled rejections and report meaningful
diagnostics only through the existing optional structured logger/diagnostic callback, without noisy
successful reconciliation logs or default-UI failure feedback. Selected policy remains desired
behavior, not evidence of browser ownership; no fallback timeout-defeating hacks are used.

### State And Document Teardown

Observable facade state is a detached snapshot rather than a mirror of private owners.
The facade composes canonical view state, host activity, document capabilities, and
search/outline/attachment preparation status, compares complete snapshots, and emits
`pdf:statechange` only for a real observable change. Preparation completion events retain
counts and errors; current preparation phase belongs in state so late subscribers do not
need to reconstruct it from event history.

Nested values are immutable and value-stable: print state is reused until a scalar changes and
profile arrays are detached/frozen, so shallow publication cannot emit identity-only changes.
Renderer readiness is the sole public milestone. The facade remains loading until the immutable
initial visible cohort succeeds, changes status before `pdf:ready`, then flushes eager preparation
events and starts ready-gated work. The successful load result settles after those synchronous
notifications. Initial-cohort or setup failure first detaches the proxy and document owners, then
changes status before one `pdf:error` and settles the error result. Expected cancellation emits no
ready/error event and can settle before physically uncancellable PDF.js cleanup. Stale
replacement/close/destroy callbacks publish nothing.
Renderer callbacks wake a private document-identity waiter; public DOM events are output-only and
cannot advance lifecycle state when redispatched by a consumer. Close finalization is also guarded
by load-request identity so a newer explicit load wins over an older teardown settlement.

Replacement and teardown follow this order:

1. Invalidate request/document callbacks and call `DocumentRenderer.resetDocument()`
   first. It invalidates renderer ownership before cancellation callbacks.
2. Detach canonical document state and reset search, navigation, progress, layout, and
   DOM surfaces.
3. Start required loading-task destruction, then settle cancelled rendering/preparation, including
   uncancellable metadata and optional form reads, on-demand document-data reads, and PDF.js
   `PDFDocumentProxy.saveDocument()`. Final proxy cleanup waits for both loading-task destruction
   and every captured settlement, including canonical page-use and auxiliary source closure.
   Both close and synchronous `destroy()` detach the canonical task and runtime document-worker
   use immediately. After those dependencies drain, they await canonical proxy cleanup, destroy
   the loaded canonical task, and release its worker use in `finally`, even if cleanup fails.
   A task destroyed while still loading is not destroyed again by `destroy()`'s loaded-task lane.
   Runtime detachment alone cannot release a worker while a physical document use remains.
4. Do not block a successor on old render, preparation, or proxy cleanup when ownership
   has already been invalidated. Await loading-task destruction only where PDF.js load
   replacement requires it.

Every stale completion must fail its current identity check before mutation. Cleanup is
idempotent and cannot restore ownership.

### Download

Original URL-backed download uses the normalized source URL and requires no document-data read or
package-owned byte retention. Its anchor uses a new-tab fallback so cross-origin responses
that ignore `download` cannot navigate the host application. Byte-backed download is a
facade-owned public/UI operation.
The facade's shared data-read lane calls `PDFDocumentProxy.getData()` only after public byte access,
download, source-print, or print-adapter demand, joins concurrent consumers, and clears its read
record on settlement. `getDocumentData()` selects `original` or `with-form-values` and returns a
detached array to every successful caller. `download()` selects the same document variant and adds
only browser activation plus optional filename policy.
Each consumer independently validates document generation after the uncancellable read. A
stale download cannot create a Blob or activate a link; an invalidated print-adapter accessor
rejects with `AbortError`. Close, replacement, and destruction let public operations settle
promptly but retain the underlying read as a cleanup settlement, preventing old-proxy cleanup
from racing PDF.js. Successful byte download creates one `application/pdf` Blob, activates a
temporary anchor with the descriptor filename or `document.pdf`, and revokes the object URL
in the next task. The print adapter receives bytes, not a package-owned generated URL, so it
owns any print-specific Blob or native resource lifetime. No Blob or extracted-byte cache
survives for the document lifetime; complete PDF data and Blob storage may coexist briefly
during a requested operation. Close and destruction clear download attributes from preserved
custom controls as well as package-owned UI so native behavior cannot outlive viewer state.

The filled-document UI action calls `download({ document: "with-form-values" })` rather than owning
a separate serialization API. `DocumentFormState` supplies revision-correct bytes; the facade owns
the default `-filled.pdf` filename, busy state, generation checks, Blob/anchor activation, and
revocation. Activation never changes the loaded baseline or clears dirty state. Generated UI shows
this action for supported forms and enables it only while the form is dirty; documents without
supported forms do not expose the generated action.

Attachment download follows the same facade-owned browser boundary but uses the attachment
model's safe filename and `application/octet-stream`. Catalog metadata is prepared separately
and contains no retained bytes. One selected attachment is read lazily; generation checks run
before Blob creation and activation, and the URL is revoked in the next task. The viewer never
previews embedded HTML, SVG, PDFs, executables, or other arbitrary content.

## Core Procedures

### Display Page Sources

The read-only display-source boundary is a document-scoped `DocumentPageSources`
beside, not instead of, the canonical
base `DocumentPageUsage`. Display-derived owners acquire through the resolver:
main/detail rasters, thumbnails, text/index/search and annotation presentation. Opted-in
native printing uses a private immutable resolver scope. Base layout/page identity,
destinations, outline, information, bytes, downloads and default printing continue using
the canonical document and base page owner. No conversion engine or
application-specific schema belongs in the package.

Source preparation snapshots mutable in-memory bytes or retains a native immutable Blob
slice and validates a bounded auxiliary PDF without
publishing any page. Opaque handles carry caller ownership; releasing a handle does not
revoke installed mappings or physical readers. Mapping batches validate all logical/source
page numbers, identities, crop coordinates, intrinsic rotation and UserUnit before one
authoritative commit. Unmentioned slots remain unchanged. Logical pages and source pages
are independently 1-based. Mapping publication is not an eager render of every replacement.

An acquisition captures an immutable source identity/revision before awaiting PDF.js.
Revoking that identity prevents stale output publication but does not release its page,
fonts, temporary buffers or annotation writers. Each auxiliary document has its own
`DocumentPageUsage`. Retained snapshots are limited to 64 MiB; native Blob backing has a
separate 256 MiB logical-byte budget, not a disk-residency guarantee. The pool retains no
JavaScript byte snapshot for Blob-backed entries. Native slicing bypasses consumer Blob
overrides while accepting native cross-realm Blobs and Files and rejecting lookalikes.
Each opening reserves a live document slot and input-byte budget before materializing a
fresh transferable buffer; all open/opening/retiring documents share four slots and 64 MiB
of input bytes. These reservations survive physical disposal, independently of font-face
settlement and raster budgets. A cold reopen reads backing again, never calls a consumer
loader or storage API, and cannot run after cancellation/close during a Blob read settles.
Handle limits are `max(128, 2 * canonical page count)` to admit candidates beside installed
sources; batch limits are `max(128, canonical page count)` and source page count remains 128.
Large mapping/reset batches validate geometries serially without opening cold
sources, then publish atomically. Blob reads and pending preparations are tracked close
settlements. Eviction waits for actual page users before destroying a loading task.
The serialized opening tail retains only void settlement, never a retired document result
or rejection reason; physical document ownership remains in the entry and admitted users.
The public `PDFWorker` is explicitly shared, so destroying an auxiliary loading task cannot
destroy the base task's worker. Runtime worker release waits for the last auxiliary
physical user as well as the last compatible runtime.

The private `DocumentPageSources.snapshot()` capability captures selected logical slots
(including base slots), their revisions and the whole mapping revision synchronously.
It is not a package-root API. The print facade uses it only for the explicit
`features.print.pageSources: "display"` policy; default printing remains canonical.
A scope pins only the distinct selected entries' existing immutable
backing, not PDF readers or another byte copy. Backing-only pins are separate from physical
`uses`, so readers can still be evicted/reopened under the existing slot/input-byte limits
when a scope spans more sources than the live-reader cap. Overlapping scopes and shared
pages do not charge an entry again, but its original backing/handle admission remains
charged until every caller, mapping, scope and physical user has released and disposal
has settled. Unselected entries are not retained by the scope.
Scope acquisitions keep the captured source authority across live-map changes. Release or
abort revokes future reads, clears captured metadata, wakes queued openings and drops backing
pins, without retiring admitted physical work early. Source-owner close revokes unused
scopes synchronously and waits only the actual tracked work/disposals. A scope user must
release every acquired page and the scope itself on all exits; scope retention cannot be
used to pin the entire live-reader working set.
Cold opens share one physical demand owner, not the initiating caller's abort signal.
Cancelling an individual waiter settles it independently of queued/shared work; surviving
waiters still receive the same opening. Only the last departing waiter cancels an unfinished
open. Queued work with no remaining demand can release its backing promptly without bypassing
the earlier opening order. Blob reads, loaders and disposals already in flight remain tracked
and charged until physical settlement, including loaders that ignore cancellation and return
success late (their result is disposed rather than installed).

Auxiliary font owners are source-generation scoped. Native face copies required by mounted
text are retained separately from a live PDF proxy; geometric aliases cannot collide across
unrelated PDFs or source reopen generations. This permits PDF-document LRU eviction without
leaving mounted text dependent on a destroyed PDF.js font loader. Readiness and invalidation
must use the same exact source revision across raster, text/index and annotations. Source
changes must not remount canonical page surfaces or remove consumer page overlays.
Font preparation tracks underlying PDF reads and native face loads separately from its
prompt cancellation-facing promise. Each admitted font read retains the exact physical
document's page owner until those operations settle; base geometric fonts bind the canonical
owner, never the mutable display resolver. Closing cannot report a drained font owner while
its reads, loads, copied-byte reservations or mounted-text pins remain live.

The initial admission scope is deliberately read-only and fixed-geometry. Editable forms,
XFA, signatures, permission-bearing sources, appearance-bearing links and unsupported annotation actions must fail
explicitly, not be merged into base annotation storage. Internal links either resolve in
the source and map to one unambiguous installed logical slot, or explicitly attest numeric/
named base-document destinations. Foreign indirect references are not portable base links.
Source link clicks capture navigation intent and originating slot authority before any
destination translation. Both survive through canonical resolution and must still be current
immediately before navigation; asynchronous older links cannot override newer user navigation.

### Rendering

#### Render Planning And Admission

`render-planner.ts` is the pure policy boundary between current document/view facts and executable
raster demand. Every profile uses this same planner with different limits. It protects mandatory
visible and initial-readiness output first, admits complete nearby rows within cumulative distance,
page-count, canvas, and memory constraints, and considers retention of old off-window output last.
Consequently, disposable old canvases are evicted before new output allocation or DPR reduction.

Page layout deliberately keeps fractional CSS geometry. Exact scaled PDF dimensions preserve
continuous zoom, fit and spread calculations, scroll anchors, and alignment among canvas, text,
annotation, form, and XFA layers without accumulating per-page rounding drift. Only raster backing
stores are quantized to integer pixels. Raster quantization never changes canonical layout geometry
or feeds an integer axis ratio back into the requested quality target.

The plan uses exact integer backing dimensions and stable uniform render DPRs, models settled and
temporary replacement stores at their actual overlapping lifetimes, and reduces concurrency before
allowing direct visible rendering. If that still cannot fit the mandatory peak, permitted DPR reduction
fits the retained/temporary/commit-copy transition rather than only the final settled output. The
configured quality floor is preserved unless a per-canvas ceiling already lies below it; such pages
can be fitted further down to one covered pixel. Reused committed output keeps its actual cost and
needs no replacement reservation, so an unaffordable quality upgrade cannot force a memory overage.
For old-scale placeholders, the attached envelope charges `max(oldBytes, targetBytes)` per desired
page. Each active replacement adds `targetBytes + min(oldBytes, targetBytes)`, conservatively covering
the old bitmap, temporary raster, and attached commit copy together. Only the largest overlaps allowed
by concurrency are added; unrequested placeholders and unrelated occupancy remain fully charged.
This avoids artificially lowering initial base quality by counting every old and new spread page
simultaneously, without pinning quality or delaying detail rendering with a separate zoom policy.
Queue admission remains separate from policy: the scheduler renders
visible work first, favors the leading edge while scrolling, returns to center-out order when
stationary, and may preempt only speculative work. `PdfjsViewerRenderingProfileSettings` TSDoc is the
authoritative consumer-facing sequence for deciding which profile limits to configure; the lifecycle
below records the implementing owners and revalidation boundaries.

#### High-Resolution Details

`DocumentRenderer` owns automatic visible-region detail output above the full-page base canvas
and below the interactive presentation layers. It reuses existing scheduler operations, page-use
leases, cancellation, raster arbitration, and lifecycle currentness rather than introducing a
parallel scheduling subsystem. Initial visible-page output takes priority; visible details precede
offscreen prefetching. The base canvas stays available throughout detail preparation and fallback.
Detail output does not replace the base output's text/annotation presentation identity and must
not intercept pointer events or alter fractional page layout geometry. Thumbnails and printing
remain independent of details.
Dedicated annotation appearances remain owned by the base output's exact annotation-canvas ledger.
Detail rendering uses PDF.js's operation filter and runtime-supplied annotation operator IDs
to exclude those appearances, avoiding duplicate compositing and extra annotation allocations.
Committed output snapshots the dedicated annotation IDs before PDF.js presentation consumes
the canvas map. The qualified PDF.js operation filter supplies the exact optimized operator
list directly; no private render-task access or older-version fallback is used. The compatibility
matrix verifies this public callback contract for standard and legacy builds.
The public `getOperatorList()` is not interchangeable:
it disables operator optimization, so its indexes can differ from the display render.

`DocumentView` snapshots actual visible page-local intersections, including horizontal panning
and centered layouts. `detail-render-planner.ts` pads and quantizes these crops; the renderer
debounces movement by 100 ms and reuses covering output. Overscan is optional: shrink padding
and quantization down to the exact visible intersection
before reducing DPR. Resolution-constrained crops retain the entire visible region rather than
spending scarce pixels on padding. One canvas per visible page remains the initial policy; no
tiling owner or parallel scheduling system is introduced.
Crops use the exact committed rotated PDF.js viewport and an additional uniform DPR/translation
transform. Canvas pixel quantization
never changes canonical page geometry. The same canvas rendered off-DOM becomes the attached
overlay at commit, without a second copy. Old detail remains until replacement commits unless
hard headroom requires its release. Cancelled writers remain accounted until physical settlement.

Each base, detail, and temporary rendering canvas obeys both selected profile safety limits:
conservative 16,000,000 pixels/4096 px, balanced 32,000,000 pixels/8192 px, and aggressive
48,000,000 pixels/16384 px. The existing 256/512/1024 MiB raster budgets are unchanged. Detail
allocation and overlapping old/new replacement output must be charged to that same budget;
details cannot use the mandatory-base-output memory exception. Pressure and unsupported allocations
reduce detail resolution or skip it, with bounded failure handling and prompt resource release.
When newly exposed mandatory annotation stores need that headroom, committed details are released
and in-flight details are cancelled. Base readmission remains deferred until physical detail
settlement; cancellation alone cannot free reservations or authorize repeated admission.
Native-quality base output bypasses detail-only mandatory planning and debounce timers. Canonical
post-commit replanning remains necessary while useful detail work exists, including after offscreen
base commits, to keep speculative quality and memory distribution consistent.
The existing optional logger reports meaningful decisions and lifecycle events using the
`detail-render` event prefix, including target/achieved resolution, region, constraints, and fallback.

Device classification and profile policy remain facade-owned and unchanged. Zoom is independently
configured by `behavior.zoom` using device-category bounds, not per-profile caps: defaults are
0.2–32 desktop and 0.2–16 likely-mobile. These permit closer inspection without proportional
full-page canvas growth; the renderer stays device-agnostic and uses the selected profile.

#### Rendering And Presentation Lifecycle

1. `DocumentView` supplies dynamic view facts plus layout-owned topology and page-geometry
   revisions, measured row bounds, and scrollport geometry. `PageLayoutEngine` measures row tops
   and heights together and reuses immutable bounds until either metric changes. `DocumentView`
   observes its owned content size and coalesces custom-CSS or intrinsic row-size changes into a
   fresh measurement and reconciliation. Container resize handling updates overflow, measures rows,
   and publishes rendering demand as one owner transaction before the facade refreshes UI state.
   `DocumentView` caches its detached rotated page-size map by geometry revision and viewer rotation,
   while `PageLayoutEngine` caches horizontal envelopes by topology, geometry, page scale, rotation,
   and scrollport width. The renderer additionally detaches rows and its page-to-row index
   by topology revision, so a quarter turn cannot reuse stale width/height caches and scroll-only
   reconciliation performs no repeated whole-document geometry cloning or scanning. It combines
   the snapshot with profile, effective rendering activity, placeholder, and
   committed-output facts and calls the pure planner.
   Scroll reconciliation also carries `forward`, `backward`, or `stationary` motion.
   Vertical movement keeps direction active for 120 ms after its latest sample; idle
   expiry republishes the same viewport as stationary without repainting sufficient output.
2. The planner exclusively selects each desired page's DPR and temporary- versus
   attached-canvas execution strategy. Same-scale replacement peaks model old attached plus
   temporary output while PDF.js renders, then target attached plus temporary output during
   synchronous copy. Old-scale placeholders additionally retain a conservative old/temporary/copy
   allowance for active replacements, bounded by concurrency; inactive pages charge the larger
   old/new attached store instead of both. One shared raster-dimension resolver
   converts CSS geometry and target DPR into exact integer backing dimensions for planning,
   reservation, and execution. Near-integer products are normalized to PDF.js-compatible float
   precision before rounding so insignificant arithmetic residue cannot allocate a whole extra row
   or column. Unconstrained dimensions round upward so fractional page edges remain covered while
   preserving the requested uniform render DPR; hard canvas limits lower that scalar DPR and round
   constrained output downward. The scalar render DPR is the planning, rendering, diagnostics, and
   reuse identity. Integer coverage is a backing-store fact only and is never resolved again as a
   later quality target. PDF.js receives the same uniform X/Y transform in temporary and direct
   paths, preventing quantization from stretching page content. Native and geometric main/thumbnail
   rendering use identity destination contexts and explicit PDF.js output-scale transforms;
   pre-scaling only the context would hide HiDPI scaling from separate widget appearances.
   Known upstream limitation in both qualified releases: separate widget appearance canvases
   can omit `/UserUnit` from their backing-store dimensions, clipping appearances when
   `/UserUnit > 1` despite correct page geometry. This predates the upgrade and is not fixed
   by the shared output-DPR correction.
   Retained placeholders remain charged
   alongside the full temporary raster that replaces them. The scheduler installs the immutable
   plan and admits operation requirements. On replanning, the renderer also checks unfinished base
   work against the new rounded raster cost and direct/temporary strategy. Oversized operations
   lose authority before new admission; their physical buffers and slots remain owned until
   settlement. Committed higher-quality reuse is separate and remains charged at its actual cost.
   The renderer captures the renderer document ID, exact
   surface lease, and immutable main raster state. The facade installs main and thumbnail state as
   one admission-suspended transaction, giving future layer/form owners one atomic handoff.
   `maxBufferViewportHeights` is one total CSS-distance budget measured against the current
   scrollport height. Stationary allocation is balanced, moving allocation gives two thirds to the
   leading side, and true document-edge shortages are redistributed. Complete rows intersecting
   each interval are selected atomically, so a boundary row may extend effective coverage.
   `maxBufferPages` is an independent strict ceiling on optional desired pages; a row that cannot
   fit in the remaining allowance is not split. Page-count or memory rejection stops farther rows
   on that side rather than creating a hole, while the opposite side may continue if it fits.
   Distance, optional-page, canvas-safety, and viewer-managed memory constraints are cumulative;
   relaxing one never bypasses another. Optional and retained output cannot exceed the planner's
   hysteresis-adjusted memory growth limit. Mandatory visible and initial-readiness pages are outside
   the optional page ceiling. Mandatory visible and initial-readiness output is also the sole
   memory-limit exception: required output is preserved instead of leaving the viewport blank or
   reporting false readiness. Motion orders
   visible queue work leading-edge-first;
   stationary work remains center-out. Equal-distance preemption victims come from the trailing
   side first while moving, and no current visible base operation is eligible. Optional detail
   operations may be preempted for waiting visible base output. Existing output beyond
   desired rows stays independently eligible for memory-based retention.
3. After `getPage()`, actual geometry observation and every diagnostic callback, the
   renderer revalidates document, operation, raster-content revision, requirement, and lease identity.
4. Temporary rendering preserves prior pixels and commits copy plus output identity in
   one synchronous transition. Direct rendering records the exact producing operation as
   `direct-mutating` before resize. Its attached surface remains exclusively locked through
   physical settlement, so cancelled PDF.js work cannot overlap or clear a replacement.
   `DocumentRenderer` owns the main canvas's presentation dimensions whenever direct-mutating
   or committed output exists. It displays the backing store at `bufferWidth / renderDpr` by
   `bufferHeight / renderDpr`, aligned to the wrapper's top-left corner. Any integer-coverage
   surplus remains blank and is clipped by the exact fractional wrapper; float-normalized residue
   below CSS precision does not trigger a whole-bitmap resize. PDF content is never stretched,
   and constrained geometry lowers render DPR after its final integer fit so it cannot crop.
   `DocumentView` never rewrites those committed dimensions. Empty output uses `100%`
   dimensions. Old-scale placeholders use the committed presentation-to-viewport ratios as
   percentages, preserving uniform content scaling and clipped rounding surplus as wrappers resize.
   Planner peak-memory reservations exclude temporary replacements for committed output
   that already satisfies the target DPR, keeping buffered admission stable after commits.
   Reused higher-DPR output retains its actual allocation cost, and speculative admission
   includes the concurrent temporary buffers already reserved by desired pages.

   Opt-in geometric base/detail contexts share a `DocumentFonts` owner; the default
   native policy does not construct an owner or retain extra font data.
   Geometric document loading retains
   converted font data internally (`fontExtraProperties`), unless explicit outline
   rendering is selected. Font dependencies are acquired through the qualified
   compatibility adapter before raster mutation. Native TrueType aliases append
   `CLEAR; PUSHB[2] 1,1; INSTCTRL` to `prep`, rebuilding SFNT offsets/checksums without
   changing glyph outlines or stripping composite instructions. Only owned contexts
   substitute these family names during `fillText`/`strokeText` above 24 CSS font
   pixels, measured from the glyph-time transform divided by actual render DPR.
   A small comparison epsilon keeps base/detail policy stable at the boundary.
   Smaller text retains native hints for contrast; font state is restored even if
   a draw throws. Browser globals, original PDF.js fonts, text
   layers, and DOM form controls are untouched. Unsupported fonts and preparation
   failures retain their original path. Reset aborts preparation immediately, then
   deletes aliases after captured raster settlements. Late font loads cannot add
   aliases to a closed owner. Font metadata/aliases are not canvas-budget bytes.
   The compatibility adapter scopes a wrapped canvas factory only around synchronous
   render-task creation, then restores the transport immediately. Each task captures
   its own factory, covering transparent-page/group contexts with the same DPR/policy
   without global patches. Nested scoped factories unwrap to the original factory;
   unsupported/frozen internals fall back to ordinary rendering. Geometric base
   rendering carries DPR in explicit parameters, not only the replaced root context.
   Scheduler operation signals revoke preparation waits before task attachment,
   while shared alias loads remain available to other callers.

   **Font-policy risks:** geometric rendering is optional because it changes converted
   TrueType programs and relies on qualified PDF.js font objects and synchronous
   canvas-factory capture, not a stable public font-factory API. Browser/OS rasterizers
   may honor hint controls differently; identical pixels across platforms are not
   guaranteed. Alias preparation adds font-memory and drawing overhead outside the
   canvas budget. Unsupported formats or internals use ordinary rendering. Requalify
   these contracts on every PDF.js upgrade; production fallback is not evidence that
   geometric rendering still works. Native rendering remains the default.
   Both paths pass the same explicit display intent, injected `AnnotationMode.ENABLE_FORMS` when
   interactive AcroForms are enabled (otherwise `ENABLE`), optional-
   content configuration promise, and one per-output `annotationCanvasMap`. Commit transfers that
   exact map and raster state to presentation. A renderer-owned reference ledger counts unique map
   canvases in committed, direct-mutating, placeholder, replacement, active, and settling memory;
   immutable output-record replacement transfers ownership before release, and presentation retains
   its own reference so reset or a newer output cannot clear a backing store still in use.

5. Bitmap commit publishes PDF.js scale, user-unit, total-scale, rounding, and normalized
   rotation variables on the exact wrapper. Text, search/selection highlights, annotations,
   forms, and XFA remain in that fractional wrapper/viewport coordinate system and never inherit
   quantized canvas-box geometry. Raster scheduler admission is then released.
   A per-page single-flight presentation lane merges compatible annotation/text
   capabilities without invalidating active work. Annotation and text currentness are
   checked independently after every await; only incompatible output, scale, lease, or
   document replacement is latest-wins. Per-page text-demand revisions distinguish
   withdrawn then renewed demand from stale active text work. One page use spans the complete lane, so
   `DocumentPageUsage` retains cleanup ownership until all admitted capabilities settle. The
   facade starts annotation and text owners independently and joins them with `allSettled`, so a
   blocked annotation acquisition cannot prevent text from starting and an early failure cannot
   release shared page use while its sibling still consumes it.
   Presentation-lane currentness expires at settlement and is not a lifetime token for
   interaction with published annotation DOM; `DocumentPresentation` validates those
   interactions against its still-owned exact layer and surface lease.
   Annotation presentation clones the canvas viewport with `{ dontFlip: true }`, resolves the
   exact optional-content promise, and gives PDF.js the committed output's exact
   `annotationCanvasMap`. `AnnotationLayer.update()` is used only when the document, page,
   surface, source annotation-array identity, map, raster state/configuration, and package policy
   are all unchanged. Every other presentation constructs a replacement and destroys the prior
   instance exactly once after the replacement is ready; reset and exact eviction also destroy
   constructed in-flight instances synchronously. OCG revision changes rebuild against the exact
   immutable configuration; viewport-only changes update in place. Popup parents are admitted
   only with an admitted popup, and focus/open-popup state may retain transient placeholders.
   Form controls are retained through viewport-only updates and focused output eviction; blur
   releases a pending pin. Form edits do not cancel or reinstall main raster state. Coalesced
   affected-page changes invalidate only stale thumbnails. Thumbnails compare page-local form revisions, create one frozen
   `annotationStorage.print` snapshot per admitted job, and render with `ENABLE_STORAGE` plus
   explicit `printAnnotationStorage`.
   Renderer reset returns pre-task render and presentation settlements. Facade coordination
   between `DocumentPresentation` and `DocumentTextPresentation` isolates annotation and
   text failures: malformed annotation data cannot suppress admitted
   text work, and stale text failures emit neither diagnostics nor retry mutation.
6. Scheduler cancellation immediately revokes commit authority but retains acquisition,
   task, reservation, temporary-buffer, concurrency, and direct-surface ownership until
   the exact operation physically settles. Desired work removed for neither success nor a
   terminal failure is rebuilt from the current immutable plan. Current raster failures
   receive bounded automatic retries; terminal failures remain explicit and emit structured
   diagnostics instead of disappearing from the queue. Terminal failure in the initial
   readiness cohort publishes the facade's normal error state/event rather than false readiness.
   When visible work waits behind
   admitted buffered work, the farthest non-visible authoritative operation is preempted;
   its resources remain charged until settlement and the visible page receives the next slot.
   Settling temporary buffers do not lower canonical planned quality. If a canonical plan plus
   those physically live buffers would exceed the memory limit, admission waits for settlement
   and resumes from the same plan. This prevents temporary cancellation pressure from producing
   a reduced bitmap that is immediately replaced at higher DPR.
7. Reuse requires renderer document, page, semantic raster identity, scale, epsilon-sufficient DPR, exact backing
   dimensions, current connected lease, and `committed` state. Preserving reflow reasserts the
   renderer-owned canvas presentation dimensions on the rebound exact lease. Execution strategy
   is not result identity. Equivalent plans and lower requirements do not repaint.
8. Old-scale zoom output is explicit `placeholder` state. Its bytes remain charged but cannot
   satisfy plans/readiness. Per-page replacement accounting bounds old/new overlap by concurrency;
   visible or explicitly pinned placeholders survive grace expiry until replacement commits or
   they are no longer needed.
9. The facade presents rendering progress only for a stable cohort containing the pages
   visible in the renderer document's first valid plan. Buffered pages do not delay readiness,
   and viewport or profile changes cannot replace or enlarge that cohort. Subsequent same-document
   plans caused by navigation, zoom, layout, resize, profile, or DPR changes do not reopen
   progress UI.
   Initial raster admission stays suspended through mounting, the cancellable first geometry
   frame, and initial navigation. A provisional zero-scroll surface plan must not start page-one
   work or capture the readiness cohort when the requested initial row is elsewhere.
10. The facade derives effective rendering activity from host activity and, by default, the
    owning `Document`'s Page Visibility state. Host inactivity and a hidden owner document both
    apply the active profile's inactive buffer, disable committed offscreen retention, cancel
    undesired main work, and revoke background thumbnail admission. Visible rows remain mandatory.
    Document visibility is a viewer-lifetime input only: it does not mutate host activity,
    presentation, global-keyboard routing, navigation-state ownership, or observable facade state.
    The immutable `behavior.reduceRenderingWhenDocumentHidden` option can remove document
    visibility from this conjunction for consumers that intentionally warm hidden documents.

#### Raster Continuity And Cancellation

Visible zoom placeholders remain budget-accounted through successive zoom changes. Grace expiry
uses normal visibility, readiness, and pin reconciliation: offscreen placeholders may be evicted,
but needed visible output stays until atomic replacement. Explicit scale changes reuse surfaces
like transient zoom; rotation and topology changes do not. Direct attached rendering cannot
preserve pixels it is overwriting.

Canvas cancellation rejects the PDF.js task, but the scheduler keeps its physical slot and resources
until rejection settles. Geometric font preparation can stop waiting on abort even though a PDF.js
worker may continue an uncancellable `getOperatorList()` request. Admission, cancellation, and
settlement events expose the renderer lifecycle, not worker termination.

### Thumbnail Rendering

1. `DocumentThumbnails` creates one page item and attached zero-backing-store canvas for every
   page. CSS owns each canvas's presentation width and the fallback or observed aspect ratio,
   so the complete list is scrollable without eager page acquisition or full-document raster
   allocation. Positive rendered content-box measurements define raster identity; hidden panels
   remain unmeasurable and do not admit work.
2. The owner maintains separate near-visible and exact-visible demand. Opening the view seeds
   both synchronously, while intersection observation maintains them as the panel scrolls. The
   internal `THUMBNAIL_PREFETCH_VIEWPORTS` policy extends near-visible demand by three panel
   heights above and below the viewport and also drives the no-observer geometry fallback.
   Missing visible output preempts non-visible thumbnail work. During thumbnail motion, visible
   candidates are leading-edge-first and remaining near-visible work prefers the forward side;
   motion becomes stationary 120 ms after the latest scroll sample. Work sufficiently far behind
   current motion may be revoked.
3. `RasterWorkCoordinator` admits only one thumbnail background lease. Main-document vertical
   motion, active primary raster work, transient view work, host/view inactivity, or acquired
   exclusive work revokes that lease. Targeted optional-content reconciliation may retain an
   unaffected existing writer while blocking new background admission; this exception never
   bypasses independent interaction gates or later thumbnail viewport-demand preemption.
   While thumbnails are visible, `DocumentRenderer` suppresses
   new speculative buffering so the background lane can make progress after required visible work
   settles without overlapping PDF.js page rendering. Closing the view restores profile buffering.
   Revocation removes commit authority immediately but retains the lease, page use, temporary
   bytes, and exact PDF.js task until physical settlement.
4. Before admission, completed canvases are evicted to make room for requested quality. The
   profile's independent `thumbnailMemoryLimitMiB` cap accounts for active and committed thumbnail
   backing stores. Eviction prefers output farthest from the panel viewport, then least recently
   needed. Only when one raster cannot fit after eviction may memory lower its DPR; canvas area,
   the thumbnail-specific 384-pixel backing-dimension ceiling, profile canvas limits, device DPR,
   and `thumbnails.maxDpr` remain independent constraints.
5. PDF.js renders into a detached staging canvas. A successful current operation replaces the
   attached placeholder atomically and transfers the same byte identity into the cache. CSS-size
   changes retain the last committed bitmap until replacement, with both old and staging bytes
   counted at peak; admission may evict the retained bitmap when its budget requires that space.
   Failed, stale, or cancelled staging canvases never enter the DOM and are cleared only after
   settlement. Eviction returns an attached canvas to a zero-backing-store placeholder without
   changing list topology.
   Operations capture optional-content and page-local form-appearance revisions and pass explicit display
   intent, annotation mode, and optional-content configuration. Revision changes immediately revoke
   stale commit authority but leave ready canvases attached as non-satisfying lazy-refresh output.
   Form changes invalidate only their affected pages; unrelated ready thumbnails retain current
   identity and active main-document raster work is not cancelled. Attempts and terminal state
   restart in the new revision scope.
6. The canonical viewport reading position's row supplies highlighted pages. Opening the thumbnail
   view or changing that row starts an automatic reveal generation; exact active-page geometry may retry it after
   layout. Pointer, wheel, touch, keyboard, or scrollbar intent transfers ownership to manual
   panel scrolling and cancels later geometry retries until a new row or view opening starts a new
   reveal generation. When the complete highlighted spread fits, reveal uses the minimum scroll
   adjustment that exposes every page. Opening and host reactivation position the row immediately;
   changed document selection while the view remains visible uses smooth scrolling unless the
   viewer's reduced-motion policy resolves it to immediate scrolling. Geometry retries retain the
   reveal generation's originating behavior.

### Layout Reset

`resetDocument()` removes all document-derived geometry, topology, mappings, offsets,
and surfaces after renderer invalidation. Every same-document rebuild calls renderer
`beginSurfaceReflow()` before `PageLayoutEngine.beginReflow()`. Reflow invalidates leases
for preserve and drop paths. After registration, `endSurfaceReflow()` may explicitly
rebind committed output only when the exact canvas/wrapper and backing dimensions remain;
in-flight operations are never revived. Topology revision advances on reset/reflow; page
geometry revision advances only when valid fallback or per-page dimensions materially change.
Preserving reflow reapplies current-scale CSS geometry to every registered page before row
measurement and the final render snapshot, even when raster invalidation left no committed output.
Visibility planning therefore never depends on which pages happened to render before a Fit action.
Current raster and text-only observations update the renderer's private planning cache in O(1)
and publish the same geometry to `DocumentView`. The owner batches exact per-page wrapper
sizing and row-offset reconciliation to one document-owned frame; the renderer refreshes its
canonical detached geometry once for that batched layout revision rather than once per page.
Surface registration epochs remain separate output identity. Device DPR belongs to raster
snapshots, not layout.

### Search Publication

`DocumentSearch` prepares a private candidate index using the same extraction policy as
PDF.js text layers, validates and copies text items with their original text-layer indices,
builds one concatenated original-string stream plus immutable item offsets per page, keeps
indexed empty pages distinct from missing pages, and releases each admitted shared
page use exactly once. `DocumentPageUsage` alone decides when proxy cleanup is safe. Search
atomically publishes a copied, frozen complete index only after every expected
page succeeds and the document/reset identity remains current. Acquisitions use the shared
document page-usage owner, so search cannot clean a proxy still used by rendering or text
presentation. Failure or cancellation
cannot expose partial candidate state. Queries return detached results; the facade owns UI
match selection while `DocumentTextPresentation` freezes and indexes result sets by page.
Matches never cross pages and introduce no synthetic separators: source whitespace remains
searchable when PDF.js includes it in an item. Each page-stream match is projected by binary
search and a short forward scan to its smallest ordered set of exact source-item segments.

For live edits against a ready index, the facade owns one pending scan on the document
lifetime. It waits briefly for newer input, advances the same page matcher in short tasks,
and projects counts and highlights only when the scan is complete. Query edits, search panel
close, document teardown, and source changes drop pending work. Enter/F3 and result buttons
finish a pending scan before stepping. Newer reading movement suppresses the delayed live
jump without discarding the results. Detached queries and the initial index-to-UI handoff
still consume complete results synchronously once preparation is ready. Index extraction and
page ownership are unchanged.

Active-match changes use stable page/segment keys and toggle cached node classes;
they do not rebuild ranges or replace nodes. The active match independently pins and demands
its page until navigation moves or clears it, so scrolling and asynchronous viewport updates
cannot leave the current result without text presentation.

### Text Presentation And Selection

`DocumentTextPresentation` creates package-owned builder adapters around the resolved
runtime's PDF.js `TextLayer` constructor from current renderer-mediated page contexts.
The adapter preserves the upstream text-div/string mapping, end-of-content sentinel,
append timing, cancellation, and normalized copy ownership required by package selection
semantics. It deliberately does not import `pdfjs-dist/web/pdf_viewer.mjs`: that helper
reads `globalThis.pdfjsLib` during module evaluation, so it cannot reliably follow an
application-selected standard or legacy display API and can fail before runtime injection
is established. No package path requires or writes that global. The facade supplies the
same resolved PDF.js module to document loading, worker globals, and text presentation;
tests and custom builder injection remain the only alternate adapter boundary.
Logical cancellation stops text publication immediately, but the default adapter retains
its admitted page use while draining the underlying text reader to EOF/error. Both qualified
PDF.js releases can lose a stream-cancellation acknowledgement when cancellation crosses
the final stream close. The adapter therefore never cancels that underlying reader or waits
for its acknowledgement; one shared drain serializes with an in-flight pull and discards
remaining chunks. Residual extraction may continue after cancellation, without buffering
the whole page or releasing document/worker ownership before physical settlement.
Builder completion and owner presentation completion are separate lifecycle states. A text
builder may finish after its renderer context becomes stale; that preserves its reusable DOM and
mapping but does not mark the page presented. Only a current context may index the mapping,
materialize search and selection state, and record the finalized scale. Demand remains active for
an unfinished same-scale presentation, allowing the renderer's serial lane to finalize it without
requiring an incidental scale change.

Transient zoom transforms existing mirrors without touching
text layout. Canonical scale commit preserves one stable PDF.js glyph-layout basis and scales it
through inherited page variables; it does not remeasure glyph `scaleX` values at each zoom.
Rotation and surface replacement still rebuild text layout. The facade supplies only visible
rows plus one adjacent row as viewport candidates. The owner demands all such pages in selection
mode, only matched candidates in search-only mode, the current search match as an independent pin,
and every page crossed by a semantic selection as independent pins. Active-match pin changes
synchronously reconcile facade demand; selection pin changes release unowned records and schedule
one facade reconciliation frame. Raster planning and admission happen before the atomic demand snapshot
starts text presentation, so inactive text features cannot delay the first current-scale bitmap.

Search matches map retained original item indices and UTF-16 spans to the builder's unchanged
text nodes; mapping disagreement suppresses only that page's highlights and never falls back to
proportional geometry. Result sets are immutable and page-indexed. Active navigation toggles
classes on nodes cached by stable match key, without recreating ranges or highlight DOM. Search
publication advances an owner revision, and each retained page records the revision whose exact
DOM geometry it has materialized. Geometry completion is tracked per source segment rather than
per logical match. Geometry that is temporarily unavailable immediately after text-layer
attachment receives an identity-checked post-layout retry rather than publishing an empty cache
indefinitely. Zoom suspension leaves an unmaterialized revision dirty; resume schedules a
zoom-commit-safe post-layout pass, so geometry cannot depend on a later incidental scale change.
Search matches and selection mirrors paint only from text-only, page-local DOM ranges. Cross-page
mirror geometry partitions semantic bookmarks into start, intermediate, and end page ranges, rejects
rectangles outside the owning text layer, and never uses rectangles from a document-wide range
that crosses wrappers or canvases. Selection-change capture is frame-coalesced, redraws only
page-local partitions whose ordered semantic bounds changed, batches DOM replacement, and uses
sorted line merging followed by an exact non-overlapping rectangle union, so overlapping PDF text
items cannot darken the same selected area twice. During mouse dragging, a capture-phase
`mousemove` guard cancels Chromium's native range update while the pointer is over unmapped paper,
before the page-sized end marker can paint. The package adapter retains upstream-compatible sentinel DOM ordering,
but package functional CSS intentionally omits upstream's page-sized `.selecting`
expansion and use `!important` zero-area/non-selectable rules to outrank its later inline mutation
before browser paint.
Synchronous `selectionchange` restoration and a post-mouse RAF remain defensive fallbacks before
mirror capture. Native
selection paint is suppressed by making the otherwise-transparent owned text layer fully
transparent; the semantic native range remains available for clipboard normalization and mobile
handles.

Mode changes alter interactivity, not text-layer existence. Raster eviction may release an
unselected text page; pages intersecting the logical selection remain pinned, then are released
when demand and selection ownership both end. Selection bookmarks retain page, item index,
UTF-16 offset, affinity, anchor, and focus. Native range ownership is explicitly viewer-scoped
despite the document-global browser `Selection`; ordinary presentation never restores a range,
and one viewer cannot clear or replace another viewer's range. Search/menu retention is one
tokenized transaction: transfer invalidates an older completion, both panels close symmetrically,
and any noncollapsed host or other-viewer selection yields ownership rather than being overwritten.
Reflow and scale transactions likewise restore only their own bookmarks.

Primary-mouse arbitration uses the text owner's exact node mapping rather than the page-sized text
layer bounds. A mapped text target starts browser-native selection; textless paper, canvases, page
gaps, and other unmapped presentation retain the viewer's normal drag-scroll and fling behavior.

Every canonical scale transition, including API zoom, fit, slider input, page-layout reflow,
resize fit, and transient gesture commit, first completes the mirror and clears only the managed
native range. Overlays transform with `.pdf-content` on the transient fast path. Restoration
waits for every selected page at the canonical scale and never calls `scrollIntoView()`. Full
topology replacement snapshots bookmarks before cancellation; reset cancels every builder so
PDF.js global selection bookkeeping remains balanced. Edge autoscroll begins only after a real
owned noncollapsed mouse drag and retains the last valid endpoint while crossing blank gaps.

Committed canonical scales are rounded once to six decimal places at `DocumentView`'s sole scale
writer. Transient gesture samples remain unquantized. Layout, raster planning, PDF.js viewports,
text presentation, annotations, state, and diagnostics all observe the same normalized committed
value, preventing arithmetically equivalent fit and gesture results from creating distinct render
identities without browser interpolation of an existing bitmap.
During zoom, a selected page that is still required by the render plan also pins its old
raster placeholder until the replacement bitmap commits, preventing a mirror-only gap.
The facade commits transient zoom as one layout transaction: it installs normalized scale,
updates scale-dependent page geometry, restores the source-scale offset from the page under the
gesture or the geometrically nearest page for a gesture that began outside page bounds, and only
then publishes a render snapshot. Resolving that offset against the page's actual target rectangle
absorbs accumulated page/gap rounding and horizontal row-centering changes while targeting the
gesture's latest client-space center. No intermediate new-scale plan may observe the old scroll
coordinate. Old-scale placeholders are retained only for currently visible pages and pages
explicitly pinned by selection; other cached placeholders are evicted before quality planning so
obsolete backing stores do not force avoidable DPR reduction.

Horizontal transient placement uses the same document envelope as canonical layout: the widest
installed row determines content width, centering inset, and scroll limits. The gesture controller
captures that immutable envelope once and projects each visual scale arithmetically. It never
clamps against the row under the gesture, because a narrower singleton row in book mode is centered
inside the wider document and is not a horizontal document boundary. This keeps factor-one
transforms at identity, preserves row centering through the fit threshold, and limits edge
constraint behavior to actual document edges.
Scale-dependent page geometry also publishes `--pdf-page-scale` before raster reconciliation.
Consumer page chrome uses this layout-owned value rather than renderer-owned PDF.js output
variables, so it cannot lag between transient-transform removal and replacement bitmap commit.
Canonical page dimensions and row gaps retain fractional CSS pixels so their geometry remains
continuous with the transform-only phase; integer rounding is confined to raster backing stores.
`DocumentView` owns canonical wrapper geometry. `DocumentRenderer` owns the canvas CSS dimensions
that account for backing-store quantization, including for old-scale placeholders. Those dimensions
do not feed back into wrapper or overlay layout.

The transient phase is transform-only. Gesture start snapshots invariant container and anchor-row
geometry and disables content transitions. Continuous pinch, touchpad, and slider samples coalesce
to one matrix-transform write per frame; continuous pixel-wheel touchpad input uses its own lower
sensitivity without affecting the other inputs. Discrete physical-wheel steps instead update the
final target immediately and interpolate only the visual transform through a short bounded frame
loop; commit flushes that loop to the target before canonical layout/raster work begins. Touch-scroll
lock events, including a scroll RAF queued before pinch ownership, cannot enter motion tracking or
render reconciliation; suppressed scroll-derived state is replayed after ownership ends. Resize or
row-topology mutation aborts the transient session before changing cached geometry. Commit/reset
restores the consumer's prior inline transition value.
Target-scale text failure requests one deferred retry after the active presentation lane settles.
A second failure ends suspension with retained mirror semantics and a structured diagnostic; a
later successful presentation may restore the native range without changing scroll position.
Managed `until-copy` completion is observed only on a current owned text layer after PDF.js writes
the clipboard payload; prior host cancellation and input copy do not complete it. Browser tests
assert normalized clipboard data directly; WebKit uses a semantic three-page range because its
synthetic mouse driver is unstable across three separate text-layer islands.

### Navigation Intent

`DocumentNavigation` prepares a detached outline and named-destination index, resolves
destinations, and atomically publishes immutable document-order targets, page ranges,
and stable-key lookup alongside each prepared model. Untrusted outline shape is normalized with
explicit iterative stacks: malformed nodes are skipped, ancestor cycles fail the feature locally,
and compact preorder keys avoid path-string quadratic growth. At most four outline destinations
resolve concurrently; invalidation stops workers from claiming queued jobs, and only the final
current generation publishes. Public cloning/filtering and `DocumentOutlinePresentation` DOM
rendering/filtering are iterative as well, so depth does not consume the JavaScript call stack.
Package-generated untitled fallbacks can be relabelled in place without re-resolving destinations;
PDF-authored titles remain source-owned. Active selection and persistence use
binary or page-local scans rather than rebuilding global projections. It owns sticky
semantic selection and persistence synchronization, checks document/timer identity before
publication or writes, and returns semantic movement intents. The facade maps those intents
to current layout and scroll movement and emits public events. `DocumentOutlinePresentation`
renders and filters outline UI. When document movement changes the active outline item,
that owner reveals it through the outline's own scroll owner; it
does not reapply the reveal while the same item remains active, preserving manual
outline scrolling. Opening through `ViewerPanels` defers an immediate reveal until the panel's CSS
transition and optional filter focus have settled, so it uses the final custom-UI viewport.
Terminal CSS transition objects drive this synchronization; panels without an active transition
reveal on the next animation frame. Selection changes while the outline remains visible use the
viewer motion policy. Lazy preparation republishes current semantic selection after installing DOM,
so opening never depends on a later incidental document scroll. Pointer, wheel, touch, and keyboard
intent cancel a pending opening reveal; layout-generated scroll events during sidebar transitions do
not take manual ownership or suppress final positioning. User takeover interrupts native smooth
reveal both immediately and on the next frame, without retaining changes to host scroll styles.

`DocumentView` derives one canonical reading position from measured page rectangles. Its anchor is
horizontally centered and 35 percent down the scrollport, favoring content in the leading part of
the viewport. The page containing the anchor wins; a gap uses the nearest page, then greatest
viewport intersection, a previously selected spread page, and document order as deterministic
fallbacks. The resulting page-local `(page, yRatio, xRatio)` position drives public current page,
active thumbnail row, outline selection, and persisted named-destination selection. Outline and
named-destination indexes choose the latest target at or before that position in document order,
so a chapter remains active throughout later pages until the anchor crosses the next chapter.
Explicit navigation remains sticky until its selected destination has entered and then left the
viewport. Scroll, container resize, and observed page-geometry transactions all schedule the same
derived-state reconciliation.

For an admitted explicit jump, the facade captures that reading position before movement. One shared
facade navigation generation makes every newer semantic request authoritative over pending named
destinations, annotations, IME callbacks, animation frames, and timers. Synchronous movement records
the departure without publishing, installs the validated target, synchronizes controls, and only then
publishes deduplicated state. Deferred movement retains the departure without mutating history until
its current-generation callback executes. Neutral reading and live-search movement never advances
that semantic generation. A deferred neutral movement observes both the current semantic generation
and explicit-movement commit revision, so it cannot cancel an unresolved semantic request or execute
after that request commits. `DocumentView` converts displayed ratios to normalized
baseline rendered-page space on capture and back through the current viewer rotation on restore.
Back/Forward selects without mutation, restores precise geometry, commits the stack transition, and
then publishes. It keeps current zoom, rotation, viewport, and spread layout, aligns the saved point
with the same 50%/35% anchor, and remains history-neutral. Missing or zero geometry changes neither
scroll position nor stacks, so the same entry can be retried.

History records public page and named-destination jumps, page-number commits, outline and thumbnail
selection, internal annotation destinations, explicit search-result stepping, and explicit
first/last-page commands. Ordinary scrolling, row-by-row reading controls, Page Up/Down, arrows,
Space, view/zoom/layout/rotation changes, initial or host-persisted navigation, and Back/Forward
restoration do not add entries. A new explicit jump after Back clears Forward. Document replacement,
close, and destroy reset both stacks before publishing the resulting state.

The facade owns bounded smooth programmatic page and positioned-destination animation rather than
relying on browser smooth-scroll timing or retargeting. It treats the target as the baseline for
subsequent relative next/previous requests until that target is reached or expires; each request retargets
from the current physical scroll position and restarts the bounded animation. Rapid
button and keyboard navigation therefore extends one destination without skipping pages,
while reduced-motion navigation remains synchronous. Direct pointer or wheel input cancels
the programmatic target so native user scrolling wins. The document lifecycle also cancels
this facade-owned animation before replacing or closing its document.
When one explicit smooth destination is superseded by another, the first installed semantic target is
settled before capturing the second departure; history never retains an animation-intermediate point.

### Forms, Layers, And Printing

#### Form Presentation And XFA

`DocumentPresentation` is the only extension point for annotation-derived and XFA page interaction.
Its pure-XFA branch consumes `DocumentFormState` for live annotation storage and dirty/reset/export policy while retaining exact surface lifetime,
safe links, focus pinning, and in-place viewport updates with the AcroForm branch without conflating
their PDF.js presentation APIs. Hybrid XFA is reported as `hybrid-acroform-fallback` because PDF.js
does not expose mixed XFA HTML.

The package supplies deterministic control names and direct label/ARIA ID relationships, but it does
not construct a PDF tagged-structure tree for annotation or XFA DOM. `AnnotationLayer` is intentionally
created without PDF.js `StructTreeLayer`/`TextAccessibilityManager`; therefore logical reading order
and relationships that exist only in a tagged PDF structure are not projected beyond relationships
already exposed by PDF.js field/XFA data. A browser IME composition session itself cannot be moved to
new DOM, although the committed value, focus, selection, and relevant control state survive a required
exact-identity rebuild.

`DocumentXfaPrintSnapshot` is preparation, not fake canvas printing. At job start it copies `allXfaHtml`,
derives immutable page-point geometry through the injected `XfaLayer.getPageViewport`, and freezes structural
field values behind a read-only adapter. It never uses `PrintAnnotationStorage` as an XFA DOM value
provider. `DocumentPrint` materializes a fresh mutable structure for every page, computes physical
contain scale, and creates the render viewport at `96 / 72 * containScale` in exact sheet slots;
ordinary pages use sequential canvas rendering and encoded sheet images.

#### Print Admission And Snapshots

The facade reserves one controlled print attempt synchronously with a first-wins identity before
permission or geometry work; concurrent controlled calls return cancelled without duplicate PDF
work. Document invalidation releases that admission for a successor while stale `finally` blocks
cannot clear newer ownership. The admitted operation then resolves permission and exact page
geometry while repeatedly checking document generation and revalidates post-layout native support.
After those waits it captures detached
layer visibility, AcroForm print storage, pure-XFA values, and their corresponding revisions as one
identity-validated job snapshot before events, exclusive-raster acquisition, or page work. Later
form, layer, or geometry changes belong to the next job and diagnostics identify the exact admitted
revisions. A pre-aborted caller or document signal is rejected before either admission stage.

#### Layer Transactions

Optional-content groups require a separate `DocumentLayers` owner. It must own the
detached hierarchy, visibility mutation and revision, PDF.js optional-content
configuration and loaded-default reset policy. It does not own consumer persistence or
sidebar DOM. The primary renderer,
thumbnail owner, and print owner consume immutable configuration plus revision;
none owns layer UI or mutates configuration independently.

The full immutable configuration and a page's raster-content validity are separate identities.
Each targeted transaction installs the latest full configuration for future work but advances
only affected page generations. Earlier cached/in-flight outputs on unaffected pages are
visually equivalent and retain commit authority; they must not be invalidated just because
the global OCG revision/promise changed. Main, detail and thumbnail validity use these local
generations. Affected staging work loses authority, while old committed pixels remain until
atomic replacement and offscreen work refreshes lazily. Annotation presentation follows the
affected output identity. The facade does not globally suspend raster admission for targeted
OCG transactions. Unknown dependencies and unrelated global changes retain full suspension
and invalidation safeguards. Dependency correctness is caller-attested, not inferred from PDF
positions or operator-list scans. Managed raster estimates exclude PDF.js internal resources;
OCG count never multiplies canvas-memory budgets.

See [Rendering Benchmarks](#rendering-benchmarks) for reproducible layer and raster probes.

#### Native Print Planning And Preparation

The facade reads catalog `PageLayout` once through `catalog-page-layout.ts` and hands its two
projections to `DocumentView`: viewer topology and print preference. Neither `DocumentView` nor
print geometry reinterprets raw PDF.js strings or derives one projection from the other. Automatic
print spreads always require the PDF spread preference and every selected page must fit one half of the
selected sheet at unscaled physical size. Under automatic orientation, the planner evaluates
side-by-side placement on a landscape sheet and stacked placement on a portrait sheet, then selects the
candidate with the strongest minimum page scale. Explicit portrait selects stacked placement and
explicit landscape selects side-by-side placement. The boundary retains a one-millimetre edge epsilon;
missing or non-fitting
geometry uses single sheets unless explicitly overridden.
Single-page automatic orientation uses the same minimum-scale comparison across all selected source
pages, so landscape source pages resolve a landscape logical sheet rather than being placed on portrait
paper. Explicit single-page orientation remains authoritative.

`DocumentPrint` owns one cancellable job through preflight and preparation. A null PDF.js
permission list is unrestricted; explicit permission lists require ordinary or high-quality
print permission. The pure planner caps ordinary permission at 150 DPI and searches downward from
the permission-aware request to the highest safe integer DPI, stopping at 72. `maxSheets` is a
configurable pre-allocation workload, DOM, and system print-dialog safety guard, not an intrinsic printing
requirement; its profile default is 350 and profiles may raise it after browser-specific testing. Sheet
count is a hard non-DPI limit and is counted arithmetically before sheet arrays. Permission, canvas,
and one phase-aware package-controlled print raster envelope check happen before page
acquisition. It then freezes one base form snapshot, creates a fresh base print-intent OCG configuration,
holds an exclusive `RasterWorkCoordinator` lease, renders each page directly at its contained
sheet-slot resolution through `DocumentPageUsage`, and enforces actual Blob bytes after every
sheet. Cancellation is rechecked after uncancellable encoding before any progress publication.
Image decode and font-readiness waits are abort-raced: browser-owned promises remain observed, but
document replacement or caller cancellation can promptly release package DOM, URLs, and raster
admission without waiting for them to settle.
Scratch backing stores are released before native invocation. It never widens viewport raster
buffers or adds a print mode to `DocumentRenderer`.

The planner resolves strict A3, A4, A5, US Letter, and US Legal presets from their canonical metric or inch
dimensions before orientation normalization. Reported DPI always describes the final physical
sheet raster. Every job uses one explicit preset or custom logical sheet; spreads contain both pages
within that fixed sheet. Package defaults are A4, `fit`, automatic orientation, and a 300 DPI
target. Viewer-level defaults are normalized once and shared by generated/custom setup, direct calls,
source-warning analysis, and adapters; per-call options override them. `fit` enlarges or reduces a
page into its slot, while `shrink-to-fit` caps placement scale at one and reduces only oversized pages.
Both policies center after scaling and use the same geometry for raster and XFA output. Package
print-page margins remain zero.

Logical sheet geometry is separate from browser-facing native transport geometry. A
`portrait-and-landscape` capability passes either logical orientation through unchanged. A `portrait`
capability preserves portrait output but maps every logical landscape sheet to swapped portrait
dimensions and rotates the complete composition 90 degrees counterclockwise. Ordinary printing applies the
transform while drawing into the one reusable portrait sheet canvas, so encoded image dimensions,
sheet DOM, and `@page` all agree. Pure-XFA printing places the same logical slot tree in a transformed
content wrapper inside the portrait transport sheet. Pixel area, final-on-sheet DPI, page ordering,
spread parity, and logical result orientation remain unchanged. Duplex guidance follows logical rather
than transport orientation: long-edge flipping for portrait and short-edge flipping for landscape.

The active [rendering profile](./USAGE.md#rendering-profiles) supplies `maxCanvasPixels` and
`maxCanvasDimension` for main pages, thumbnails, and native print, plus nested print workload limits.
The immutable print snapshot also captures the profile's `memoryLimitMiB`. Preparation accounts for
retained PNG Blobs, reusable page and sheet canvases, and the larger of annotation or encoding scratch;
invocation accounts for retained Blobs and decoded final images. The larger phase plus its safety
margin sets admission, and the budget is recalculated from actual encoded sizes after each sheet.
The Blobs and their object URLs remain available through the native print lifecycle.

#### Replacement Pages And Browser-Source Output

For `pageSources: "display"`, the facade captures a selected-page source scope synchronously
before permission/geometry awaits and submission logs/UI events. Later live-map revisions do
not invalidate that admitted mapping. Geometry and permissions remain canonical. Each
replacement acquisition obtains a fresh Print configuration from its own live PDF; it never
receives base OCG visibility IDs or base annotation storage, and no job-wide strong source-PDF
cache defeats pool eviction. Replacement geometry relies on the immutable source's existing
view/rotation/userUnit admission checks, rather than a stricter physical-viewport comparison;
canonical pages retain their stale-geometry guard with a `1e-4` tolerance. Every page use
releases after drawing, before acquiring its
two-up neighbor, so even a one-reader pool can progress. The source scope releases immediately
after the last draw, before final encoding/image readiness, and on abort/error/finally. This
revokes future opens while admitted physical reads settle under the existing accounting.
Retained native images, URLs and exclusive raster resources remain separately window-owned.
Preflight only plans and never pins source backing. No full-document export is performed.

The optional constructor `printOutputProvider` is synchronous admission, not composition.
In the same submission turn as native mapping capture, before awaits or reentrant public
events, the facade passes `operationId`, `documentId`, `pageSources`, `pageSourcesRevision`
and the operation `signal`. It rechecks document/map identity after callback reentrancy.
The host retains immutable inputs in the returned closure; the ID is correlation, not a
public resumable snapshot or a reason to retain a global history. Preflight never invokes
the provider or retains source backing. Default consumers incur no new callback/byte read.

`resolveSource()` is lazy and byte-only (`Uint8Array`, `ArrayBuffer` or `Blob`, synchronous
or asynchronous); successful native printing performs zero calls/full-document exports.
The viewer owns current-output navigation Blob URLs, so no host-URL lease protocol or
composition engine belongs here. Auto source output uses the provider when configured,
for URL and in-memory bases alike; explicit source-only `document: "current"` requires it.
Current direct navigation is unsupported before resolution. Without a provider, active
display-policy replacements fail closed instead of falling back to the base. Null admission
is unsupported even without replacements; throwing/malformed/thenable admissions and failed
or empty/invalid byte results are `export-failed`. Explicit original/form-value requests
bypass the provider; downloads, document-data variants, form saving, adapters and legacy
`printSourceResolver` URL precedence remain unchanged.

Each actual submission has one fresh admission. Capability-selected browser routes reserve
their tab synchronously during user activation and use that single closure. Native jobs
reserve no popup; later capability loss may fail explicitly. A within-operation continuation
must reuse its admitted closure/revisions or cancel, never admit again or read live host
state. A later setup Source action is a new submission. Source navigation rechecks abort,
document/form/source authority and child closure after every await and immediately before
navigation; stale completions stay observed but cannot navigate. Unused reservations close.
A preparation-only child-closure monitor aborts admission even while host export is unresolved;
it is removed on every exit, leaving successful URL retention to the existing window owner.

Host `release()` is idempotent and invoked exactly once on completion/failure/abort. The
operation signal aborts on cancellation, load/close/destroy and completion; host detached
work must obey it. This ownership is separate from the earlier native source-scope release,
retained native images and window-owned browser Blob URLs, which keep their existing
child-close retention after navigation.

#### Exclusive Raster Ownership

PDF.js caches, browser internals, and
GPU resources are excluded. The facade captures profile identity, revision, and immutable limits for each
preflight/job. Preflight itself is observational. After exclusive admission drains physical work, `DocumentPrint`
evicts all renderer-owned main output, including visible, placeholder, and annotation backing stores, plus all
thumbnail backing stores. It reclaims safely releasable settled annotation owners, accounts every remaining
output, active, and presentation-lane backing store, and requires `residualRasterBytes === 0` before allocating
print resources. On successful native invocation the exclusive lease transfers with the retained native resources;
cleanup revokes URLs and removes the print root before the settlement callback releases that lease, so normal
reconciliation cannot overlap print rasters.

Public controlled-print failures preserve their admission cause: `too-many-sheets` carries exact
`sheetCount` and `maxSheets`; `memory-limit` covers preflight aggregate-envelope exhaustion, observed/projected
PNG Blob growth, and annotation resource overage; `too-large` is reserved for structural XFA or canvas
dimension/pixel impossibility. The generated and custom-dialog owner maps these three discriminants to its
sheet formatter, memory label, and generic structural-unavailable label respectively.

#### Print Route And Setup

The private pure `print-route.ts` boundary resolves `off`, compatibility-supported controlled
native, browser source, and adapter routes. Constructor setup ownership, print-button actions,
`state.canPrint`, and `print()` all consume that decision; there is no adapter-precedence branch
outside it. `off` is operationally disabled. Browser routes reserve a popup synchronously. Adapter
routes skip native setup, preflight, planning, and limits. Only controlled native instantiates
`ViewerPrintSetup`; generated inactive setup markup is removed while caller-owned markup is left
unbound. Every button action logs `print-route-selected` before routing.

The public `preflightPrint()` projection performs the same allocation-free planning for package
and host setup dialogs on the controlled-native route. Generated print activation first closes the options menu through
`ViewerPanels`; adapter and browser routes bypass setup/preflight. The default setup
resets at successful document replacement and before its first open for that generation, reports
live sheet count and resolved quality from immutable latest-wins form snapshots, reports only sheet
progress during preparation, and sends requested/resolved DPI, estimates, exceeded limits, sheet
count, and actual retained bytes to the opt-in structured debug logger.
Generated setup exposes 300 and 600 DPI targets while the direct numeric API retains its 72-600 range;
permission and resource admission may resolve either target downward.
The [print setup UI contract](./CUSTOMIZATION.md#print-setup-ui) covers generated layout, help,
and custom bindings. Switching to Automatic spreads or Two pages resets Orientation to Automatic
before preflight; a later explicit orientation change wins. Enter blurs an editable input instead
of submitting, without interrupting IME composition or changing native select/button behavior.

#### Native Print Handoff And Capabilities

At invocation, the top-document print root, constructed stylesheet, and Blob URLs transfer to the sole `NativePrintCoordinator` for the
same-origin top-level `Window` (or the local window below a cross-origin ancestor).
All engines retain until an observed `afterprint`; user agent and `print()` return timing never
select cleanup. The coordinator accepts invocation after focus and publishes `printinvoked`
immediately before calling native `print()`, so even synchronous `afterprint` preserves
`start -> progress -> invoked -> cleanup` ordering. Replacement and viewer destruction cancel preparation but cannot
release transferred resources. A second native invocation is rejected while that window lease
is retained. Detached roots may be recovered conservatively and cleanup is idempotent. Test-only
print-owner construction may retain diagnostics, but the production facade exposes no artifact-retention
option or release method.

The public pure `device-compatibility.ts` boundary owns generic browser/device classification and
immutable compatibility rules, independently of print routing. The device guide defines the
[classification dimensions and policy semantics](DEVICE-COMPATIBILITY.md#policy-layers),
[package print defaults](DEVICE-COMPATIBILITY.md#default-records), and
[deterministic selector matching and host-rule normalization](DEVICE-COMPATIBILITY.md#deterministic-matching).
The generic record model keeps compatibility policy deterministic without coupling classification
to print routing.

`PdfjsViewerNativePrintCapabilities` combines the resolved `unsupported`, `portrait`, or `portrait-and-landscape`
policy with constructed-CSSOM checks, but owns no lifetime. Unknown compatibility engines, no matching
policy, or failed mechanical checks resolve unsupported. Both supported values permit every layout;
capability policy controls only native transport orientation. The setup owner derives
portrait-transport and duplex guidance from the successful preflight's logical orientation and
capability. The facade uses the same viewer-local detached and frozen rule list for setup, preflight,
native admission, and the callback passed to `DocumentPrint`; no global registry mutation or
cross-viewer policy is permitted. Explicit source fallback navigates only HTTP(S), Blob, or data URLs;
other source schemes are materialized into a package-owned PDF Blob before the reserved tab is
navigated. Authenticated URL loads materialize unless a host resolver supplies reproducible
navigation, and fallback results identify range, layer-state, and spread-parity losses. If cached
exact page geometry is incomplete, a spread-preferring automatic request is conservatively
parity-sensitive because native preparation may admit the spread.

Native `browserFallback` is a separate host distribution policy, not device compatibility. When false,
unsupported native resolves to an internal unavailable route, `state.canPrint` is false, explicit
source opening is disabled, and preflight plus late `DocumentPrint` failures carry false fallback
availability. This policy does not alter mechanical capability resolution.

## Facade Boundary

### Current Facade Coordination

The following responsibilities intentionally remain in `PdfjsViewer` because each
currently coordinates multiple independent owners or combines public policy with DOM
effects:

- Keep `#closeDocument` in the facade. It orders request/document invalidation,
  renderer settlement, search/navigation/progress reset, layout and DOM detachment,
  public state/UI changes, and PDF.js loading-task/proxy cleanup across several owners.
- Keep transient-zoom coordination in the facade. It bridges gesture state, transient DOM
  styles, lifecycle timers/frames, fit UI, outline state, and navigation-state
  synchronization, while `DocumentView.commitTransientZoom()` owns the canonical scale,
  surface geometry, anchor restoration, and renderer reconciliation transaction.
- Keep coordination between annotation and text presentation in the facade.
  `DocumentRenderer` publishes one exact post-commit context and keeps one admitted page
  use alive while `DocumentPresentation` and `DocumentTextPresentation` settle independently.
  `DocumentPageUsage` remains the sole page-proxy cleanup owner. The facade owns semantic
  navigation execution, not annotation DOM or listener lifecycle.
  These are legitimate facade responsibilities, not unfinished mechanical extractions.
  Moving one requires a complete replacement owner for the entire relevant state and
  policy rather than a facade-shaped host or thin method delegates.

## Evolving The Architecture

### Complete Owner Checklist

Adding or extracting a stateful owner is accepted only when the proposal identifies all of the
following:

- Cohesive state and invariants that the new module exclusively owns.
- Explicit lifecycle, reset procedure, asynchronous identity, and stale-work behavior.
- Narrow stable dependencies, preferably immutable values, semantic intents, and
  detached results instead of a facade projection.
- Encapsulated mutation and a deliberate readonly/snapshot/query API.
- Defined error, cancellation, cleanup, and settlement semantics.
- Focused unit tests and browser integration coverage across the facade boundary.
- A concrete facade responsibility that is removed, not copied or delegated through
  policy-free wrappers.
- Explicit build-entry and private/public API treatment for every new source module.
- A PDF.js compatibility extraction must contain the qualified API-shape casts and
  capability diagnostics without taking policy, lifecycle, or facade coordination ownership.

Reject proposals justified mainly by line count, copied methods, generic `Manager` or
`Service` naming, or a large host interface that mirrors the facade. A helper may remain
a pure helper; an owner must own the complete relevant state and policy.

## Future Design Readiness

This section records design possibilities rather than a committed roadmap. Any follow-up must
satisfy the [complete-owner checklist](#complete-owner-checklist), preserve document lifecycle and
cancellation behavior, preserve custom/headless ownership, and add exact package and browser-consumer
coverage. Do not introduce a generic plugin system merely to anticipate a feature.

### Potential Facade Decomposition

These are private implementation candidates, not public extension points or a commitment to perform
every extraction. Published consumers must continue to observe only the package-root API, documented
DOM/CSS hooks, state and event ordering, and generated/custom/headless ownership contracts. A private
refactor is not behavior-neutral merely because its classes are unexported.

#### Recommended Extraction Order

If these extractions are pursued, use the following order:

1. Extract a complete navigation coordinator after first capturing the current navigation behavior in
   focused tests. This has the clearest remaining state cluster and gives UI controls one semantic
   navigation boundary instead of facade methods and fields.
2. Consider a viewer UI controller only after the navigation boundary has settled. It is conditional,
   need not block the first stable release, and should proceed only when it removes complete control-DOM
   ownership rather than relocating listener wiring.
3. Consider a document lifecycle coordinator last, if the earlier boundaries leave a demonstrably
   cohesive lifecycle owner. It has the highest coupling and stale-work risk and is not a general target
   for reducing facade line count.

Do not perform the navigation and broad UI extractions in one change. Each step must leave a complete,
qualified boundary and must be independently revertible. Dogfood the packed package through the parent
application between steps; workspace-source use alone does not exercise the publication boundary.

#### Navigation Coordinator

A private navigation coordinator could own the complete transaction currently divided between
`DocumentNavigation`, `DocumentNavigationHistory`, `DocumentView` capabilities, and facade navigation
state. It should own:

- Semantic request identity and latest-wins generations for page, row, positioned destination,
  named-destination, annotation, outline, thumbnail, search-result, Back, and Forward commands.
- Pending explicit targets, smooth-motion state and frames, direct-input cancellation, reduced-motion
  settlement, IME/visual-viewport deferral, and commit revisions used by neutral deferred movement.
- Departure capture, history admission classification, transactional Back/Forward selection and commit,
  branch clearing, and history-availability publication.
- Scroll/resize/geometry-triggered reading-position reconciliation and the semantic result needed to
  update current page, outline, thumbnails, persisted navigation state, and public state.
- Document-lifetime reset that synchronously invalidates timers, frames, destination resolution, pending
  movement, history, and deferred callbacks before replacement geometry can become visible.

The coordinator must compose, not absorb, the existing owners. `DocumentNavigation` remains the detached
outline/destination and persistence model; `DocumentNavigationHistory` may remain its bounded stack
component; `DocumentView` remains the only canonical geometry and scroll-location authority. The
coordinator receives narrow capabilities for capture, restore, target resolution, and physical movement
and returns detached semantic outcomes. It must not import the facade, publish DOM events, mutate public
state, own outline/thumbnail DOM, or become a facade-shaped host interface.

Before extraction, characterization coverage must lock down at least: rapid smooth retargeting, same-page
positioned destinations, history admission exclusions, reentrant state listeners, named-destination
supersession, neutral versus semantic generations, IME deferral, reduced motion, direct-input takeover,
replacement/close invalidation, URL-state writes, and exact state/event ordering. Generated controls,
custom bindings outside `rootEl`, keyboard input, annotations, outline, thumbnails, and the public methods
must all route through the same semantic commands. No compatibility alias should preserve an old private
facade path after the new owner is installed.

#### Viewer UI Controller

The toolbar navigation controls already use a dedicated owner. Other package-managed controls may
follow that boundary in cohesive domains where it removes coordination. A further extraction would
project facade state into generated and custom controls and send semantic intents back. Candidates include:

- The structured discovered-control references instead of exploding them into parallel facade fields.
- Viewer-lifetime control listeners and exact teardown, readiness/disabled state, pressed/selected values,
  page and zoom control values, rendering-profile controls, download presentation, and control-local ARIA.
- Runtime label/formatter refresh for control text while leaving document-content presentation with its
  existing feature owners.
- Semantic callbacks such as navigate, set layout/fit/rotation/zoom/profile, search, download, print,
  enter presentation, and toggle selection, without direct access to PDF.js or mutable facade internals.

This controller must not become a second public-state owner or a catch-all presentation layer.
`ViewerPanels`, `ViewerPrintSetup`, `ViewerDocumentInformation`, outline/attachment/layer presentation,
`PresentationInputController`, and dialog owners retain their complete existing domains. The facade
continues to compose the public immutable state snapshot, validate public calls, dispatch browser events,
and coordinate cross-feature effects. Headless mode must not pay for or instantiate visible-control
ownership.

The extraction must preserve caller-owned custom markup, direct bindings outside `rootEl`, owner-document
identity, typed element validation, generated DOM and stable hook structure, host extension slots, focus
restoration, keyboard scope, `hidden`/`inert`/ARIA timing, dynamic localization, and destroy semantics.
Characterization tests must cover default, generated-custom, caller-custom, minimal-container, headless,
multi-viewer, iframe-owner-document, RTL, reduced-motion, CSP/Trusted Types, and disconnected-root cases.
Move cohesive control domains in reviewable steps only when every intermediate commit has one explicit
owner; do not leave duplicate listeners or dual state publication during a prolonged migration.

#### Document Lifecycle Coordinator

A document lifecycle coordinator could absorb the complete close/replacement procedure currently
implemented by `#closeDocument`. To be complete, it would need to own:

- Document-generation identity and synchronous invalidation of document callbacks, renderer work,
  preparation, gesture state, and deferred navigation.
- Ordered reset of rendering, search, navigation, progress, layout, presentation, and document-owned
  DOM resources.
- Detached settlement of cancelled render/preparation work and exactly-once cleanup of PDF.js loading
  tasks, proxies, pages, object URLs, and abort controllers.
- Latest-wins replacement behavior, including which cleanup may proceed without blocking a successor
  and which loading-task destruction must be awaited.
- A detached lifecycle result that lets the public facade update state, controls, and events without
  exposing facade internals to the coordinator.

This extraction has the highest coupling risk because ordering independent owners is a core reason for
a facade. It is justified only if the coordinator owns the actual lifecycle resources and invariants;
wrapping `#closeDocument` behind a large host interface would make the design worse. It should not begin
until navigation and any UI-control extraction have established their own reset APIs; otherwise the
lifecycle coordinator would merely reproduce the facade's current knowledge of their internal state.

#### Resulting Facade Boundary

If one or more of these owners become complete, `PdfjsViewer` should lose the corresponding mutable
state and policy. The long-term facade would primarily retain:

- Public constructor and method validation, public state snapshots, and browser events.
- Application-facing policy, semantic UI intent admission, labels, and public accessibility contracts;
  a complete UI controller may own control-DOM projection while existing presentation owners retain
  their domains.
- Coordination between genuinely independent owners where no single owner should absorb the others.

An extraction is incomplete if the facade still decides the moved subsystem's lifecycle, result
identity, reset policy, or mutation ordering through thin delegate methods.

### Future Feature Readiness

"Ready" means a feature can use an existing owner and normally extend the public API additively; it
does not mean the feature is implemented.

| Possible feature                                                                | Current seam                                                                                                                                                                                  | Readiness and required work                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial named destination, explicit open parameters, or initial zoom            | The load attempt owns its initial position. Explicit and persisted names use the same PDF resolver before raster admission.                                                                   | **Named destination supported.** Explicit names override restoration without changing sharing ownership. Initial zoom and other open parameters are not supported.                                                                                                                                                                              |
| Additional authenticated loading options                                        | `defaultDocumentOptions` plus per-load `documentOptions` already copy and shallowly override PDF.js loading options, with whole-object header replacement.                                    | **Additive-ready for qualified PDF.js options.** Continue to validate/copy admitted values. A custom range/network transport is not an escape-hatch option: add a validated source-descriptor union member with explicit cancellation and ownership.                                                                                            |
| Offline/cache integration                                                       | URL/data source descriptors and explicit load results provide a clean application boundary.                                                                                                   | **Host-ready, package storage not designed.** Applications can resolve cached bytes before `load()`. Package-owned persistent caching would need document identity, eviction, credential isolation, quota failure, and stale-version policy.                                                                                                    |
| Live localization, locale-specific number/date formatting, and catalog adapters | `setUiText()` replaces package-owned labels/formatters in place while host custom markup remains host-owned.                                                                                  | **Ready.** Catalog/plural adapters should remain above `PdfjsViewerUiTextOptions`; do not couple presenters to one i18n library or add package-specific keys to custom markup.                                                                                                                                                                  |
| Additional detached document queries or export formats                          | Document information, outline, search, attachments, layers, forms, and load/print APIs already use detached discriminated results.                                                            | **Additive-ready when an existing owner has the data.** Preserve immutable snapshots, structured unavailable/error reasons, current-generation checks, and no hidden download or preparation side effects.                                                                                                                                      |
| Annotation editing and comments                                                 | `DocumentPresentation`, `DocumentFormState`, exact surface identity, raster invalidation, and annotation-storage compatibility adapters are usable internal seams.                            | **Not ready as a flag.** A complete editor owner must define tool state, undo/redo, focus, persistence/export, modified-page invalidation, security, accessibility, memory, replacement, and PDF.js compatibility. Read-only annotations remain the supported contract.                                                                         |
| Digital signatures, submissions, and PDF JavaScript                             | Form state and export expose only values PDF.js can serialize; PDF JavaScript execution is never admitted.                                                                                    | **Requires a security architecture.** Signature validity/trust, key custody, sandboxing, network submission, user consent, audit state, unsupported XFA semantics, and teardown cannot be delegated to incidental PDF.js callbacks. Do not introduce a PDF JavaScript flag opportunistically.                                                   |
| Tagged-PDF structure, richer screen-reader reading order, or semantic reflow    | Current text, annotation, XFA, and form presentation owns visual page-local DOM and deterministic relationships, but intentionally omits PDF.js `StructTreeLayer`/`TextAccessibilityManager`. | **Requires a semantic document model.** Tagged structure, logical reading order, focus routing, virtualized semantics, and reflow are not a small presentation option and must be designed separately from visual page topology.                                                                                                                |
| Page-DOM virtualization for extremely large documents                           | Raster work, page use, render leases, and viewport-height buffering are bounded; page and surface identities are exact.                                                                       | **Partially ready.** Raster virtualization is strong, but `DocumentView` currently attaches all page wrappers. Detaching page DOM requires explicit pinning for focus, native/managed selection, search matches, forms, annotations, destinations, print snapshots, and accessibility before any wrapper can leave the document.                |
| Managed sidebar views beyond outline, thumbnails, attachments, and layers       | Each current view has a complete owner; custom markup has static search/menu extension slots.                                                                                                 | **Host extensions are ready; managed views are not generic.** Static extension slots suit application-owned content. Add another package-managed view with its own state, preparation, bindings, accessibility, reset, and styling. Introduce a typed view registry only after a concrete second external view proves the abstraction.          |
| Layer/form preference persistence                                               | Layers and forms expose detached state, revisions, mutation/reset results, and lifecycle events.                                                                                              | **Host integration is possible, automatic persistence is not designed.** A package adapter must be document-keyed, versioned, cancellation-aware, and explicit about default/reset semantics and storage failures; it must not reuse navigation-state ownership implicitly.                                                                     |
| Framework wrappers or a Web Component                                           | Synchronous document-free construction, explicit `load()` results, direct bindings, runtime text updates, frozen state, and deterministic `destroy()` provide suitable lifecycle seams.       | **Wrapper-ready.** A wrapper subscribes directly to non-bubbling/non-composed root events and may re-emit framework events. It must preserve one root/owner document, call `destroy()` on unmount, and avoid treating generated DOM as framework-owned children.                                                                                |
| Alternate raster backends, worker pooling, or off-main-thread preparation       | `DocumentRenderer`, `RasterWorkCoordinator`, page-use leases, rendering profiles, and exact PDF.js runtime ownership isolate most scheduling policy.                                          | **Internally extensible, not a public backend contract.** Add a real second backend first, preserve cancellation/memory accounting/surface identity, and expose only capabilities proven common to both. Do not publish renderer internals preemptively.                                                                                        |
| More print layouts, booklet/imposition, or additional physical controls         | The sheet planner, normalized adapter context, geometry snapshots, final-on-sheet DPI semantics, and native capability admission are explicit.                                                | **Planner-ready with physical constraints.** Every layout needs deterministic sheet order, parity, orientation, memory estimates, source fallback, and tests. Never imply control over system print-dialog settings the package cannot enforce.                                                                                                 |
| Additional qualified PDF.js releases                                            | Exact version policy, standard/legacy API probes, adapted-CSS manifest, runtime sentinels, real browser fixtures, and candidate tarball tests are in place.                                   | **Process-ready, never range-ready.** Follow [Qualifying a New PDF.js Release](#qualifying-a-new-pdfjs-release) and add only releases that pass. `allow-unqualified` remains an unsupported application-owned experiment.                                                                                                                       |
| Multiple simultaneous documents, tabs, or comparison views inside one facade    | Runtime worker sharing and global keyboard routing already support multiple independent viewer instances.                                                                                     | **Use one `PdfjsViewer` per document today.** One facade owning several active documents would require a new lifecycle, state partition, cache/memory arbitration, navigation identity, UI ownership, and print model; reusable `load()` does not imply this architecture.                                                                      |
| Richer mobile gestures beyond discrete-page presentation mode                   | Presentation reuses stable rows, single-page contain fit, canonical view/location snapshots, presentation-first input routing, and a private exact-root fullscreen owner.                     | **Feature-specific design required.** Browser-native touch scrolling and selection stay browser-owned; synthetic automation does not justify custom OS gesture emulation. Any additional gesture must preserve destination, form, selection, search, focus, history, lifecycle, and preparation behavior already enforced by presentation mode. |

The strongest current seams are explicit lifecycle/results, detached query models, complete feature
owners, exact page/surface identities, rendering/print planners, runtime text replacement, and the
qualified PDF.js boundary. The largest deliberate gaps are semantic/tagged structure, editable
annotation security and persistence, page-DOM virtualization, and multi-document ownership.

**Wake-lock status:** Consider a quiet, localized status next to the generated selector to distinguish
an active lock from a temporary release, lack of browser support, or a denied request. Derive it from
[`ViewerScreenWakeLock`](#screen-wake-lock) without a second caller or repeated live announcements.
Keep `state.screenWakeLock` as the requested policy; expose a separate optional status only if custom
UI needs it.

### Deferred Tagged-PDF Reading View

A standalone prototype demonstrated an opt-in, read-only view for a subset of well-tagged PDFs.
The demo was removed after evaluation. There is no package implementation or public API commitment.

- **Approach:** Only on request, walk pages in page order and match `getStructTree()` content IDs
  to the marked items from `getTextContent({ includeMarkedContent: true })`. Project headings and
  paragraphs into native HTML in tag order, independent of page rendering, and return to the same
  visual page on close. Decline untagged PDFs and unsupported structures rather than guessing or
  silently omitting content. No PDF.js viewer-layer helpers were needed, but identifying decorative
  artifacts relied on the undocumented `tag` field on marked-content items. Requalify that behavior
  through the package's PDF.js compatibility boundary if revisited.
- **Evidence:** Chromium, Firefox, and WebKit checks passed with the standard builds of PDF.js
  `6.4.299` and `6.5.438`. A two-column fixture used a different paint order from its tag order and
  exposed the next page's heading without drawing the page. Checks also covered cancellation,
  replacement, and unsupported input. These were browser accessibility snapshots and focus checks,
  not real screen-reader testing.
- **Before shipping:** Try representative tagged PDFs with real screen readers. Verify heading
  navigation and continuous reading across pages, measure time and memory on dense documents, and
  define how unsupported structures are reported. If links or forms are in scope, establish focus
  behavior without duplicate tab stops. Keep preparation tied to the current document and off the
  normal loading path.

## Release And Distribution

### Publication Boundary

This package release qualifies exact `pdfjs-dist 6.4.299` and `6.5.438` through one shared
implementation, without version-specific compatibility scaffolding. The public frozen version set and ordered
exact peer union are mechanically kept identical; compatibility installers and CI iterate the peer
union, while the package development pin selects its newest entry. `pdfjs-compatibility.ts`
is the complete owner for all PDF.js compatibility casts and capability checks. CI exercises every
qualified release's standard and legacy display modules
and fails on missing `TextLayer`, `AnnotationLayer`, `XfaLayer`, `AnnotationStorage`,
`OptionalContentConfig.fromSerializable`, page display methods, or incompatible annotation modes.
Compatibility tests install that exact peer independently for both module trees. The peer range
must not widen until the same matrix passes for every newly admitted release.

As historical evidence, the 2026-11-05 qualification retained both releases after all four version/build
combinations passed desktop and mobile Chromium, Firefox, and Docker WebKit,
including CSP and native/geometric font tests: 5,852 browser passes and 232 existing
optional/engine skips, with no failures. Shared source unit tests and strict installed
consumers also passed against both peers. Physical system-print dialogs and private-PDF
opt-in diagnostics were not requalified; existing device-print policy was not widened.

PDF.js 6.5 renderer workers are deliberately disabled in all package-owned document
loads, including auxiliary display sources. The existing main-thread raster owners,
context/font adaptation, memory admission, and physical-settlement policy remain
authoritative. The parsing worker configuration and peer-dependency model are unchanged.

Generated browser UI is constructed through `createPdfjsViewerUi()` using element, attribute,
text-node, and append operations. The SSR-only `renderPdfjsViewerUi()` returns an escaped string,
not `TrustedHTML`; client insertion of that string is a host policy boundary. Controlled print uses
DOM/CSSOM construction and a constructed stylesheet. A real Chromium response-header test enforces
`require-trusted-types-for 'script'` and records CSP violations.

### Security And Browser Qualification

`DocumentFormState` resets to loaded values rather than AcroForm `/DV`, and its export queue only
promises values PDF.js can serialize. Public byte access and download require an explicit
`with-form-values` document variant for modified bytes and do not claim proprietary scripts,
signatures, submissions, or unsupported XFA semantics.
Print permission treats a null PDF.js list as unrestricted for admission, while document metadata
continues to expose null as unknown/no-list rather than proof about encryption validity.

Automated browser tests cover current Chromium, Firefox, and WebKit desktop projects plus synthetic
touch projects with a 390x844 viewport, DPR 3, and touch enabled without a mobile UA or `isMobile` emulation.
They cannot qualify a native system print dialog, printer driver, physical MediaBox, or native mobile
selection handles. Production compatibility is defined by the package baseline and host refinements
documented in `DEVICE-COMPATIBILITY.md`; unmatched classes use source fallback when host policy allows it.

### Standalone Publication And CI

`.github/workflows/ci.yml` and `.gitlab-ci.yml` define standalone CI. Their browser matrix jobs
use the official Playwright image for desktop and mobile Chromium, Firefox, and direct WebKit
execution. GitHub's exact-pack job instead installs Chromium on the runner. Tag qualification
installs Chromium and Firefox on the runner and runs WebKit through Docker.

Contributor tooling declares Node `>=22.13.0`; CI covers the minimum and current
supported lines where appropriate. `.github/workflows/release.yml` runs only for version tags,
requires exact `v${package.version}` equality, and pins every referenced GitHub Action to an
immutable commit. Its unprivileged `qualify` job runs the complete release gate and uploads one
checksummed candidate. A separate `publish` job has no source checkout or project dependency
installation, revalidates that downloaded candidate, and receives `id-token: write` only through
the protected `npm` environment before publishing with npm Trusted Publishing and provenance.

Publication runs strict Bundler and NodeNext declaration consumers without `skipLibCheck`, exact
dist/API/map/CSS validation, emitted public-API TSDoc coverage, and an exact `npm pack`
allowlist followed by a clean tarball installation. The pack audit enforces
license/provenance metadata, adapted PDF.js CSS attribution,
CSS and tarball size budgets, side-effect declarations, root exports, and private subpath rejection.
Bundler/NodeNext typechecks and esbuild/Vite/Webpack builds resolve from that clean installation.
Before the wider bundler smokes, the Vite custom consumer checks initial navigation, the
order of ready state, `pdf:ready` and load settlement, superseded loading, and external control
projection and teardown. It uses only the package-root API and `core.css` with Chromium and the
installed standard PDF.js build. CI retains the exact tarball and checksum for diagnosis even
if this check fails; the release workflow uploads failures separately from the publishable
candidate. The broader packed-consumer smokes and browser matrix still cover the wider set of
peers, build flavors, and browser projects.
Sequential browser smokes pair the installed standard and legacy display modules with matching
installed workers, explicitly load a generated visible PDF, observe `pdf:ready` and a successful
load result, and verify worker construction, painted canvas pixels, and each separate CSS entry
contract without checkout self-resolution.

### Qualifying A New PDF.js Release

PDF.js compatibility is an explicit qualified-version set, not a semver range. Do not
use `6.4.*`, `^6.4.299`, or another open range: PDF.js patch releases can change the
underdocumented DOM, CSS, and private surfaces used by forms, annotations, XFA, optional
content, and printing.

Prioritize qualifying the latest PDF.js release. Retain older qualified releases only
while the same implementation supports them without version-specific shims, fallback
branches, or legacy adapters; do not add scaffolding solely to preserve older-version
support. If adapting to the latest release makes an older release incompatible, remove
the older release from the qualified set and peer union and document the required
upgrade pairing. During pre-1.0 development, dropping older PDF.js versions in a minor
release is permitted. Consumers can pin an exact viewer/PDF.js pair and upgrade both
together. Every retained release must still pass qualification.

1. Discover the candidate exact release and its standard and legacy display/worker build
   pair. Keep the API and worker from that same installed package tree. Read the candidate's
   entry in the [PDF.js release notes](https://github.com/mozilla/pdf.js/releases) and compare
   its source with the currently qualified release. Inspect every API change and every change
   touching an API, generated DOM, stylesheet section, or rendering path consumed by this
   package; release-note summaries are an index, not a complete compatibility review.
2. Before editing package policy, run isolated candidate capability and CSS checks for both
   builds. The third argument is an
   intentional candidate and may be outside the peer set:
   `node ./scripts/test-pdfjs-compatibility.mjs standard 6.5.438` and
   `node ./scripts/test-pdfjs-compatibility.mjs legacy 6.5.438`. With no third argument,
   the command subprocesses every exact version in the peer union. A passing command proves
   only the capabilities, return-shape assertions, manifest entries, and sentinels that the
   scripts currently encode; it does not establish that those checks remain complete for the
   candidate. Keep populated fixtures for collection-valued APIs so an assertion cannot pass
   through an ambiguous `null` result.
   The gate also uses a populated embedded TrueType fixture from the candidate's
   own font asset. It checks `OPS.setFont`, shared-object callback resolution,
   retained family/data with `fontExtraProperties`, and mutable/restorable factory
   capture before asynchronous transparent drawing. These are drift alarms,
   not font-quality or browser-rasterizer validation.
   The demo may also be run provisionally with
   `PDFJS_VIEWER_DEMO_PDFJS_VERSION_POLICY=allow-unqualified`; this is exploratory evidence only.
3. Manually review the small `PDFJS_CSS_COMPATIBILITY_MANIFEST` even when phase 2 passes.
   Compare the currently qualified and candidate `web/pdf_viewer.css` sections adapted by
   `core.css`, and inspect the candidate runtime code that emits the corresponding text,
   annotation, form, and XFA DOM. Validate the manifest's upstream selectors and declarations,
   translated local rules, and static runtime class sentinels in the exact standard or legacy
   `build/pdf.mjs` being checked. Add or change focused requirements when the candidate changes
   a behavior-critical contract used locally. Sentinels are drift alarms,
   not proof of emitted DOM shape. Record every intentional divergence with an identifier
   and reason. Do not turn this into a full stylesheet equality test.
4. On a dedicated qualification branch, provisionally add the candidate to
   `PDFJS_VIEWER_QUALIFIED_PDFJS_VERSIONS` and the ordered exact `pdfjs-dist` peer union.
   Remove older releases that would require compatibility scaffolding under the policy above.
   Pin it as the newest package development dependency and update the lockfile. This provisional
   change is required so the actual full package, browser, tarball, and clean-consumer suites use
   the candidate; it is not a compatibility
   declaration until all evidence below passes.
5. Run the [complete package gate](#development-and-contributing) with `npm run test:everything`.
   Review real text, annotations, forms, optional content, XFA, rendering, and native print coverage.
   In both display builds, include `tests/browser/font-geometry.spec.ts` with geometric mode on and
   off, especially transparent/grouped pages and cleanup. Successful capability checks alone do
   not qualify the opt-in font behavior. When native printing is relevant, qualify it on the
   supported physical browser/platform combinations; the automated gate cannot do that.
6. Revert the provisional qualification branch on any failure. When every check passes,
   retain it, document the evidence, keep CI matrix behavior driven by the peer union
   rather than literals, and update release documentation, changelog, package metadata,
   and release notes before publishing. The retained qualified list is the public
   consumer contract.

`pdfjsVersionPolicy: "allow-unqualified"` exists only for an application that has
independently qualified a version and used its package manager's peer override. It logs a
debug diagnostic, is unsupported, and carries no guarantees. It bypasses version-set
membership only; display, document, and adapter capability checks remain mandatory.

## Development And Contributing

These commands are for a source checkout, not the installed npm package. Maintainers
changing ownership boundaries or source modules should read the relevant sections of
this guide. Controlled-native print qualification is documented in
[`DEVICE-COMPATIBILITY.md`](./DEVICE-COMPATIBILITY.md).

Contributor tooling requires Node `>=22.13.0`. From the package directory,
install the exact lockfile, run the complete source validation gate, and build:

```sh
npm ci
npm run validate
npm run build
```

`npm run typecheck` is the aggregate static gate beneath validation. It checks published source,
unit tests, the Playwright browser harness, and the Vite source-consumer fixture through separate
TypeScript projects so each environment receives only its own globals and module-resolution rules.
`tsconfig.build.json` remains the declaration-only published-source project;
`tsconfig.test.json` checks `src/` and `tests/unit/`, permits inference for the few imported `.mjs`
demo/test helpers, and emits nothing. Browser and consumer fixtures retain their scoped configs.
The esbuild-based unit runner remains a separate runtime concern: bundling and executing a test is
not a substitute for TypeScript semantic checking.

To inspect the viewer interactively, start the development demo. It binds only
`127.0.0.1` by default:

```sh
npm run demo
```

Then open `http://127.0.0.1:8047`. Use `PDFJS_VIEWER_DEMO_PORT=9000` to select another port.
To deliberately expose it on a development LAN, set an explicit host such as
`PDFJS_VIEWER_DEMO_HOST=0.0.0.0 npm run demo`; this server is not a production host. The source
under `examples/` includes both the minimal default integration and the interactive
URL-loading demo.

README previews use the generated `sample.pdf` and the unmodified default theme. When
refreshing them, capture only the viewer element after visible pages finish rendering;
never use private documents. Keep the image filenames and captions versioned, and state
the browser and viewport context rather than implying physical-device qualification.
The PNGs under `assets/screenshots/` are repository-only documentation assets, served from GitHub in
the README and intentionally excluded from the npm tarball.

For exploratory PDF.js compatibility and device-print testing, select native mode and, when needed,
opt into an unqualified PDF.js version. To force the public compatibility policy to portrait-only
or portrait-and-landscape native transport on every recognized engine, set
`PDFJS_VIEWER_DEMO_NATIVE_PRINT_SUPPORT`:

```sh
npm run demo:print-test
```

Combine it with `PDFJS_VIEWER_DEMO_PDFJS_VERSION_POLICY=allow-unqualified` when testing an
unqualified installed PDF.js release.

The native-print setting forces demo print mode to native and supplies viewer-local compatibility
rules for Chromium, Firefox, and WebKit; it does not recognize unknown engines or bypass mechanical
checks. The PDF.js candidate must still be installed in the demo checkout. These test settings do not
qualify a PDF.js release or device by themselves.

Install Playwright browser engines once, then run the Chromium and Firefox suite:

```sh
npm run test:browser:install
npm run test:browser
```

After the browser installation, `npm run test:everything` is the single complete local package
gate. It runs source validation, both qualified PDF.js compatibility builds, and `test:pack`,
which builds the package once, validates the distribution and declarations, and tests the exact
publishable tarball against every peer. Then it runs desktop Chromium/Firefox including CSP,
mobile Chromium/Firefox, and desktop/mobile WebKit through Docker. It intentionally
requires Docker and does not install browsers or system dependencies itself.

Local desktop and mobile WebKit runs use up to two workers per project; CI defaults to one.
Chromium/Firefox and the overall Playwright worker budget stay at four locally and two in CI.
Set `PDFJS_VIEWER_WEBKIT_WORKERS` to a positive integer to override the WebKit project limit in
native and Docker runs. This also applies to the sequential cells in `test:everything`:

```sh
PDFJS_VIEWER_WEBKIT_WORKERS=4 npm run test:everything
PDFJS_VIEWER_WEBKIT_WORKERS=1 npm run test:browser:webkit:docker
```

Playwright's `--workers` sets the overall budget, so it can also lower the effective WebKit
limit on direct browser invocations. It does not raise the WebKit project limit.

`npm run test:browser:qualified` installs each exact peer into isolated temporary storage
and runs that complete browser matrix with both standard and legacy display/worker/font
assets. An optional existing browser-script suffix, for example
`npm run test:browser:qualified -- chromium:non-csp`, selects one engine group for CI.
GitHub and GitLab CI split desktop WebKit into standard and legacy jobs with `--flavor`. Each
job runs every exact peer declared in `package.json` with one worker, so changes to the peer
list do not require CI edits.
Failed cells retain Playwright output under `test-results/matrix-<peer>-<flavor>-<script>-*/`
and CI HTML reports under the corresponding `playwright-report/` directory. The report names
the project and failing test. Use the cell's printed rerun command and, optionally, pass a spec
path or Playwright `--grep` after the second `--`. Use a spec path with the `csp` suffix so its
existing `--grep=@csp` filter stays in effect:

```sh
npm run test:browser:qualified -- chromium --version=6.5.438 --flavor=legacy -- --grep "external navigation controls"
```

Ordinary browser commands continue using the development pin. The internal
`PDFJS_VIEWER_TEST_PDFJS_ROOT` override also lets unit tests exercise a selected installation.

After `npm run build`, `npm run test:consumer -- --contracts-only` packs the current
distribution and runs just the installed declaration and Vite custom consumer checks for each
exact peer. The declaration checks compile the single TypeScript block under **Quick Start**
in the packed README along with the other fixtures, against the installed package exports.
To diagnose a failed contract for a retained candidate and one peer, run
`npm run test:consumer -- --contracts-only /path/to/candidate.tgz 6.5.438`. The error labels
include the peer, browser, build flavor, and scenario.

Installed-consumer qualification production-bundles real PDF.js display modules and
matching workers with Vite and Webpack, rather than testing package UI imports alone.
Emitted Webpack JavaScript is scanned for local `file://` URLs. Known upstream
[issue 22429](https://github.com/mozilla/pdf.js/issues/22429) embeds build-machine paths
at Node-only `createRequire` and Emscripten worker initialization sites in both retained
PDF.js releases. Only recognized Node-canvas/polyfill and Emscripten bootstrap expressions
at their exact URL offsets are exempted, with expected per-kind occurrence counts; repeated
sites, missing sites, unrelated assignments, and other local URLs fail qualification.
Recognized sites still produce explicit not-path-clean warnings. Successful browser loading does not eliminate this
privacy/reproducibility limitation. Do not disable `import.meta` rewriting globally as
an unqualified workaround for classic-script output.

Use `npm run test:browser:chromium` for a fast check, `npm run test:browser:mobile:chromium`,
`npm run test:browser:mobile:firefox`, and `npm run test:browser:mobile:webkit` for the
individual synthetic-touch projects. `npm run test:browser:mobile:webkit:docker` runs the
mobile WebKit project through the local Playwright container. `npm run test:browser:all` runs every
configured evergreen engine, and `npm run test:pack` validates and installs the exact
publishable tarball in a clean consumer. For tag-triggered publication, see
[Standalone Publication And CI](#standalone-publication-and-ci).

### Rendering Benchmarks

Run `node scripts/benchmark-ocg.mjs --repeat-each=3` for ordinary and 2/6/12-alternative,
240-page fixtures covering shared pages, multipage layers, radio groups, and unknown dependencies.
Set `PDFJS_VIEWER_OCG_DEPENDENCIES=registered` to exercise complete dependency maps, or
`PDFJS_VIEWER_OCG_BASELINE_REF=<git-ref>` to compare a committed module without changing the worktree.
Runs retain raw diagnostics, render/cancel counts, and summaries under `test-results/ocg-*`.

To benchmark a representative external PDF without adding it to the repository:

```sh
PDFJS_VIEWER_BENCHMARK_PDF=/absolute/path/example.pdf \
PDFJS_VIEWER_BENCHMARK_PAGES=6,7 \
node scripts/benchmark-ocg.mjs --project=chromium --project=firefox --repeat-each=3 --retries=0
```

Pages are physical, 1-based, and default to page 1. Compared cases use native and geometric viewer
font modes with balanced scheduling at DPR 1, then bare native PDF.js at matching raster dimensions
and annotation mode. Fresh documents separate cold, warm, all-OCGs-hidden, and explicit
operator-list probes. Only the test harness enables PDF.js `pdfBug` statistics: `Page Request` ends
at display readiness, while `Rendering` also includes streamed-resource waits and scheduling.

- `PDFJS_VIEWER_BENCHMARK_CONCURRENCY=1` and `PDFJS_VIEWER_BENCHMARK_BUFFER=0` isolate contention
  without altering production defaults; `PDFJS_VIEWER_BENCHMARK_MODULE=/absolute/frozen/index.js`
  selects an existing build.
- `PDFJS_VIEWER_BENCHMARK_ZOOM=1` holds replacement settlement past the 1200 ms placeholder grace
  period and checks original canvas retention and exactly one replacement task for wheel and explicit
  zoom. `PDFJS_VIEWER_BENCHMARK_SCROLL=1` records five fast jumps spanning 35-75% of the document,
  including actual frame times, cached-target state, admission/cancellation, and final raster latency.

Reports record stage timings, operation counts, browser version, input hashes, profile settings, and
sample counts. Timings are descriptive, not acceptance thresholds: the viewer runs first, caches are
not reset, and hidden layers still cost PDF.js processing. Ratios do not isolate framework overhead,
Firefox's viewer performance, worker CPU, GPU time, or PDF.js heap. Inspect cold/warm runs and per-page
operations rather than filtering hidden operators or patching PDF.js. Keep private PDFs and reports out
of published fixtures and package artifacts.

## Mechanical Guardrails

`npm run validate:architecture` enforces stable facts only: the complete emitted-source
manifest, its explicit consumer-facing classification and derived private complement,
module-header architecture links and audience status, all private-to-facade dependency
direction, the derived package-root source allowlist, and the
absence of DOM/presentation dependencies in the search and navigation models. The
dist validation gate follows the actual package-root declaration graph and requires TSDoc
for every exported declaration and package-owned member. The
complete-owner checklist, lifecycle ordering, procedure semantics, facade boundaries,
and future extraction acceptance conditions remain documentary because method-name,
size, or host-shape assertions would be brittle
and would reward superficial compliance rather than sound ownership.

`npm run validate` is the complete source gate: formatting, the aggregate environment-scoped
typecheck, unit execution, architecture guardrails, package metadata, and local documentation
file/heading-link validation. Built-output
and installed-consumer qualification remain in `validate:dist` because they require the emitted
artifact. CI and release workflows call these aggregate gates rather than duplicating their
individual commands.
