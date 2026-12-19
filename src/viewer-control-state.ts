// SPDX-FileCopyrightText: 2022-2026 Lari Natri <lari.natri@iki.fi>
// SPDX-License-Identifier: Apache-2.0

/**
 * Private DOM helpers for readiness, feature visibility, and focus-safe disabling.
 * This is not a supported consumer subpath or package-root export.
 * See the [architecture guide](../ARCHITECTURE.md).
 * @packageDocumentation
 * @module viewer-control-state
 */
import type { LifecycleScope } from "./lifecycle-scope.js";

/** Hides an element and removes it from the interactive and accessibility trees. */
export function hideUnavailableElement(element: HTMLElement | null): void {
  if (!element) return;
  element.hidden = true;
  element.style.setProperty("display", "none", "important");
  element.setAttribute("aria-hidden", "true");
  element.setAttribute("inert", "");
}

/** Clears the initial disabled state, including the host's server-rendered readiness markers. */
export function enableReadyControl(element: HTMLElement | null): void {
  if (!element) return;
  element.removeAttribute("disabled");
  if (element.getAttribute("aria-disabled") === "true") element.removeAttribute("aria-disabled");
  if (element.dataset.sbDisabled === "1") delete element.dataset.sbDisabled;
  if (element.dataset.sbDisabledTabindex === "1") {
    if (element.getAttribute("tabindex") === "-1") element.removeAttribute("tabindex");
    delete element.dataset.sbDisabledTabindex;
  }
}

/** Checks focus in the control's own document or shadow root. */
export function isControlFocused(control: HTMLElement): boolean {
  return (control.getRootNode() as Document | ShadowRoot).activeElement === control;
}

/** Keeps a focused, unavailable button inert until blur or document cancellation. */
export class NavigationControlAvailability {
  #deferred: Map<HTMLButtonElement, () => void> | undefined;

  public isDeferred(control: HTMLButtonElement): boolean {
    return this.#deferred?.has(control) ?? false;
  }

  /** Applies a disabled state, leaving caller ARIA alone unless owned or temporarily needed. */
  public setDisabled(
    scope: LifecycleScope,
    control: HTMLButtonElement,
    disabled: boolean,
    preserveFocus: boolean,
    ownsAria: boolean,
  ): void {
    const previous = this.#deferred?.get(control);
    if (
      !disabled ||
      !scope.active ||
      (!preserveFocus && !previous) ||
      control.disabled ||
      !isControlFocused(control)
    ) {
      previous?.();
      if (ownsAria && control.getAttribute("aria-disabled") !== String(disabled))
        control.setAttribute("aria-disabled", String(disabled));
      control.toggleAttribute("disabled", disabled);
      return;
    }
    if (previous) return;
    const previousAria = control.getAttribute("aria-disabled");
    const deferrals = (this.#deferred ??= new Map());
    const release = () => {
      if (deferrals.get(control) !== release) return;
      deferrals.delete(control);
      unlistenBlur();
      unlistenClick();
      unlistenAbort();
      if (!ownsAria) {
        if (previousAria === null) control.removeAttribute("aria-disabled");
        else control.setAttribute("aria-disabled", previousAria);
      }
    };
    const disable = () => {
      release();
      control.disabled = true;
    };
    const unlistenBlur = scope.listen(control, "blur", disable);
    const unlistenClick = scope.listen(
      control,
      "click",
      event => {
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
    const unlistenAbort = scope.listen(scope.signal, "abort", disable);
    deferrals.set(control, release);
    control.setAttribute("aria-disabled", "true");
  }
}
