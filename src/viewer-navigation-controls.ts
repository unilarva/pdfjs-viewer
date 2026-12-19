// SPDX-FileCopyrightText: 2022-2026 Lari Natri <lari.natri@iki.fi>
// SPDX-License-Identifier: Apache-2.0

/**
 * Private owner of toolbar navigation bindings, input drafts, and control DOM.
 * This is not a supported consumer subpath or package-root export.
 * See the [architecture guide](../ARCHITECTURE.md).
 * @packageDocumentation
 * @module viewer-navigation-controls
 */
import { BoundaryControlPress } from "./boundary-control-press.js";
import type { LifecycleScope } from "./lifecycle-scope.js";
import {
  enableReadyControl,
  hideUnavailableElement,
  isControlFocused,
  NavigationControlAvailability,
} from "./viewer-control-state.js";
import type { discoverViewerUi } from "./viewer-ui-discovery.js";

type Bindings = Pick<ReturnType<typeof discoverViewerUi>, "navigation" | "navigationHistory">;

interface NavigationCommands {
  step(delta: -1 | 1, smooth: boolean): void;
  jump(page: number): void;
  back(): void;
  forward(): void;
}

interface PageProjection {
  readonly page: number | null;
  readonly canStepBack: boolean;
  readonly canStepForward: boolean;
  readonly preserveDraft?: boolean;
}

/** Projects the facade's navigation state and emits commands without owning navigation policy. */
export class ViewerNavigationControls {
  readonly #bindings: Readonly<Bindings["navigation"]>;
  readonly #history: Readonly<Bindings["navigationHistory"]>;
  readonly #lifetime: LifecycleScope;
  readonly #availability = new NavigationControlAvailability();
  readonly #presses: BoundaryControlPress[] = [];
  #countPress: number | null = null;
  #preservedFocus: HTMLButtonElement | null = null;
  #ready = false;
  #editing = false;
  #composition: { readonly priorDraft: string | null } | null = null;
  #page = 1;
  #pageCount = 0;
  #pageProjectionRevision = 0;
  #historyProjectionRevision = 0;

  /** Binds only when there are visible-control references to manage. */
  public static bind(
    { navigation, navigationHistory }: Bindings,
    historyEnabled: boolean,
    lifetime: LifecycleScope,
    longPressMs: number,
    commands: NavigationCommands,
  ): ViewerNavigationControls | null {
    if (!historyEnabled) {
      const { back, forward } = navigationHistory;
      for (const button of [back, forward]) {
        if (!button) continue;
        button.disabled = true;
        button.setAttribute("aria-disabled", "true");
      }
      const group = back?.closest(".pdf-navigation-history-controls");
      const html = back?.ownerDocument.defaultView?.HTMLElement;
      if (
        html &&
        group instanceof html &&
        group === forward?.closest(".pdf-navigation-history-controls")
      )
        hideUnavailableElement(group);
      else {
        hideUnavailableElement(back);
        hideUnavailableElement(forward);
      }
      navigationHistory = { back: null, forward: null };
    }
    return Object.values(navigation).some(Boolean) || Object.values(navigationHistory).some(Boolean)
      ? new ViewerNavigationControls(navigation, navigationHistory, lifetime, longPressMs, commands)
      : null;
  }

  private constructor(
    bindings: Bindings["navigation"],
    history: Bindings["navigationHistory"],
    lifetime: LifecycleScope,
    longPressMs: number,
    commands: NavigationCommands,
  ) {
    this.#bindings = bindings;
    this.#history = history;
    this.#lifetime = lifetime;
    lifetime.onCancel(() => this.resetInteractions());

    const { previous, next, pageNumber, pageCount } = bindings;
    this.#bindStep(previous, -1, longPressMs, commands);
    this.#bindStep(next, 1, longPressMs, commands);
    if (pageNumber) this.#bindPageInput(pageNumber, commands);
    if (pageCount) {
      const cancel = () => (this.#countPress = lifetime.clearTimeout(this.#countPress));
      lifetime.listen(pageCount, "pointerdown", () => {
        if (!this.#ready || !this.#pageCount) return;
        cancel();
        this.#countPress = lifetime.setTimeout(() => {
          this.#countPress = null;
          if (this.#ready) commands.jump(this.#pageCount);
        }, longPressMs);
      });
      for (const type of ["pointerup", "pointerleave", "pointercancel", "blur"])
        lifetime.listen(pageCount, type, cancel);
    }
    const { back, forward } = history;
    if (back) lifetime.listen(back, "click", () => this.#ready && commands.back());
    if (forward) lifetime.listen(forward, "click", () => this.#ready && commands.forward());
  }

  /** Invalidates document-bound input and gestures before document replacement. */
  public resetInteractions(): void {
    this.#ready = this.#editing = false;
    this.#composition = null;
    this.#pageProjectionRevision++;
    this.#historyProjectionRevision++;
    this.clearPreservedFocus();
    this.#countPress = this.#lifetime.clearTimeout(this.#countPress);
    for (const press of this.#presses) press.reset();
  }

  /** Projects document readiness and clears server-rendered readiness markers on load. */
  public setReady(ready: boolean): void {
    this.#ready = ready;
    const { previous, next, pageNumber } = this.#bindings;
    for (const control of [previous, next, pageNumber]) {
      if (!control) continue;
      if (ready) enableReadyControl(control);
      else {
        control.disabled = true;
        control.setAttribute("aria-disabled", "true");
      }
    }
  }

  /** Projects the total separately from readiness: it may be known during loading. */
  public setPageCount(count: number): void {
    this.#pageCount = count;
    if (this.#bindings.pageCount)
      this.#bindings.pageCount.textContent = count ? String(count) : "?";
  }

  /** Projects the current or pending page and row boundaries without disturbing passive drafts. */
  public syncPage(scope: LifecycleScope, state: Readonly<PageProjection>): void {
    const revision = ++this.#pageProjectionRevision;
    if (state.page !== null) {
      this.#page = state.page;
      if (!this.#composition && (!state.preserveDraft || !this.#editing)) this.#discardDraft();
    }
    const { previous, next } = this.#bindings;
    if (!this.#ready) return;
    if (previous)
      this.#availability.setDisabled(
        scope,
        previous,
        !state.canStepBack,
        this.#preservedFocus === previous,
        false,
      );
    // Previous may have blurred during projection, starting newer work or closing the document.
    if (next && this.#ready && scope.active && revision === this.#pageProjectionRevision)
      this.#availability.setDisabled(
        scope,
        next,
        !state.canStepForward,
        this.#preservedFocus === next,
        false,
      );
  }

  /** Projects history availability, preserving focus at the end of replay when requested. */
  public syncHistory(
    scope: LifecycleScope,
    canGoBack: boolean,
    canGoForward: boolean,
    preserveForwardFocus: boolean,
  ): void {
    const { back, forward } = this.#history;
    const revision = ++this.#historyProjectionRevision;
    if (back) {
      back.setAttribute("aria-disabled", String(!canGoBack));
      back.disabled = !canGoBack;
    }
    // Disabling a focused Back button can synchronously blur it and replay history again.
    if (forward && revision === this.#historyProjectionRevision)
      this.#availability.setDisabled(scope, forward, !canGoForward, preserveForwardFocus, true);
  }

  /** Remembers toolbar focus before a positioned jump can make its button unavailable. */
  public preserveFocusedControl(): boolean {
    const { previous, next } = this.#bindings;
    this.#preservedFocus =
      [previous, next].find(button => button && isControlFocused(button)) ?? null;
    return this.#preservedFocus !== null;
  }

  /** Clears the focus hint when its navigation intent is superseded. */
  public clearPreservedFocus(): void {
    this.#preservedFocus = null;
  }

  #bindStep(
    button: HTMLButtonElement | null,
    delta: -1 | 1,
    longPressMs: number,
    commands: NavigationCommands,
  ): void {
    if (!button) return;
    const lifetime = this.#lifetime;
    this.#presses.push(
      new BoundaryControlPress({
        button,
        longPressMs,
        timers: lifetime,
        canPress: () => this.#ready && !button.disabled && !this.#availability.isDeferred(button),
        onShortPress: () => commands.step(delta, true),
        onLongPress: () => commands.jump(delta < 0 ? 1 : this.#pageCount),
        listen: (target, type, listener, options) =>
          lifetime.listen(target, type, listener, options),
      }),
    );
  }

  #bindPageInput(input: HTMLInputElement, commands: NavigationCommands): void {
    const lifetime = this.#lifetime;
    const step = (delta: -1 | 1) => {
      if (this.#ready) commands.step(delta, false);
    };
    lifetime.listen(input, "input", event => {
      if (!this.#composition && !(event as InputEvent).isComposing) this.#editing = true;
    });
    lifetime.listen(input, "compositionstart", () => {
      if (this.#ready) this.#composition = { priorDraft: this.#editing ? input.value : null };
    });
    lifetime.listen(input, "compositionend", event => {
      const composition = this.#composition;
      this.#composition = null;
      if (!composition) return;
      // The browser may remove the composition text without restoring the draft it replaced.
      if ((event as CompositionEvent).data) this.#editing = true;
      else if (composition.priorDraft === null) this.#discardDraft();
      else input.value = composition.priorDraft;
    });
    lifetime.listen(input, "blur", () => {
      this.#composition = null;
      this.#discardDraft();
    });
    lifetime.listen(input, "beforeinput", event => {
      const { data, isComposing } = event as InputEvent;
      if (!isComposing && !this.#composition && data && !/^\d+$/.test(data)) event.preventDefault();
    });
    lifetime.listen(input, "keydown", event => {
      const keyEvent = event as KeyboardEvent;
      keyEvent.stopPropagation();
      if (this.#composition || keyEvent.isComposing || keyEvent.keyCode === 229) return;
      switch (keyEvent.key) {
        case "Enter": {
          const draft = input.value.trim();
          const desired = /^\d+$/.test(draft) ? Number(draft) : NaN;
          this.#discardDraft();
          if (this.#ready && desired >= 1 && desired <= this.#pageCount) commands.jump(desired);
          break;
        }
        case "ArrowUp":
        case "PageUp":
          event.preventDefault();
          step(-1);
          break;
        case "ArrowDown":
        case "PageDown":
          event.preventDefault();
          step(1);
          break;
        case " ":
        case "Spacebar":
          event.preventDefault();
          step(keyEvent.shiftKey ? -1 : 1);
          break;
      }
    });
    lifetime.listen(
      input,
      "wheel",
      event => {
        if (event.target !== input) return;
        event.preventDefault();
        const { deltaY } = event as WheelEvent;
        if (deltaY !== 0) step(deltaY < 0 ? -1 : 1);
      },
      { passive: false },
    );
  }

  #discardDraft(): void {
    this.#editing = false;
    const input = this.#bindings.pageNumber;
    if (!input) return;
    const value = String(this.#page);
    if (input.value !== value) input.value = value;
  }
}
