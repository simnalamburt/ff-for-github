import {
  cloneButton,
  findButtonLabelElement,
  mirrorVariant,
  normalize,
  placeAfter,
  placeBefore,
  setDisabled,
  setText,
} from "./dom";
import { CANCEL_BUTTON_ATTRIBUTE, FF_BUTTON_ATTRIBUTE } from "./markers";
import { confirmLabel, fastForwardLabel } from "./wording";

export type ButtonGroup = {
  anchor: HTMLElement;
  primary: HTMLElement;
  container: HTMLElement;
};

const PRIMARY_BUTTON_LABEL =
  /^(merge pull request|create a merge commit|squash and merge|rebase and merge|confirm (merge|squash and merge|rebase and merge)|(enable|confirm) auto-merge.*|merge when ready|bypass rules and merge.*|merge without waiting.*)$/i;
// Auto-merge and merge queues only take merge, squash or rebase.
const DEFERRED_MERGE_LABEL = /\bauto-merge\b|\bmerge queue\b|^merge when ready$/i;

// GitHub's hidden label still tracks the requirements.
export function isDeferred(group: ButtonGroup): boolean {
  return DEFERRED_MERGE_LABEL.test(normalize(group.primary.textContent));
}

export function findButtonGroup(anchor: HTMLElement): ButtonGroup | null {
  if (anchor.closest("details")) {
    return null;
  }
  let container = anchor.parentElement;
  for (let depth = 0; container && depth < 3; depth++, container = container.parentElement) {
    const buttons = groupButtons(container);
    const index = buttons.indexOf(anchor);
    const primary = index > 0 ? buttons[index - 1] : undefined;
    if (primary) {
      if (!PRIMARY_BUTTON_LABEL.test(normalize(primary.textContent))) {
        return null;
      }
      return { anchor, primary, container };
    }
  }
  return null;
}

export function findMergeMethodAnchor(): HTMLElement | null {
  for (const button of document.querySelectorAll<HTMLElement>("button")) {
    if (
      button.closest(`details, #ghff-root, [${FF_BUTTON_ATTRIBUTE}], [${CANCEL_BUTTON_ATTRIBUTE}]`)
    ) {
      continue;
    }
    if (!PRIMARY_BUTTON_LABEL.test(normalize(button.textContent))) {
      continue;
    }
    let container = button.parentElement;
    for (let depth = 0; container && depth < 3; depth++, container = container.parentElement) {
      const buttons = groupButtons(container);
      const next = buttons[buttons.indexOf(button) + 1];
      if (next) {
        if (next.hasAttribute("aria-haspopup") && findButtonGroup(next)?.primary === button) {
          return next;
        }
        break;
      }
    }
  }
  return null;
}

function groupButtons(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("button")].filter(
    (button) =>
      !button.hasAttribute(FF_BUTTON_ATTRIBUTE) && !button.hasAttribute(CANCEL_BUTTON_ATTRIBUTE),
  );
}

export type GroupButtonsView = {
  confirming: boolean;
  submitting: boolean;
  onFastForward: () => void;
  onCancel: () => void;
};

export function syncGroupButtons(
  group: ButtonGroup | null,
  view: GroupButtonsView,
  hide: Set<HTMLElement>,
): HTMLElement | null {
  let ffButton = document.querySelector<HTMLButtonElement>(`[${FF_BUTTON_ATTRIBUTE}]`);
  let cancelButton = document.querySelector<HTMLButtonElement>(`[${CANCEL_BUTTON_ATTRIBUTE}]`);
  if (!group) {
    ffButton?.remove();
    cancelButton?.remove();
    return null;
  }

  // Like GitHub's own inline confirm, the menu trigger goes too.
  hide.add(group.primary);
  if (view.confirming) {
    hide.add(group.anchor);
  }

  ffButton ??= cloneButton(group.primary, FF_BUTTON_ATTRIBUTE, view.onFastForward);
  placeBefore(ffButton, group.primary);
  const label = fastForwardLabel(group.primary.textContent, "Fast-forward merge");
  setText(
    findButtonLabelElement(ffButton),
    view.submitting ? "Fast-forwarding…" : view.confirming ? confirmLabel(label) : label,
  );
  setDisabled(ffButton, view.submitting);
  mirrorVariant(group.primary, ffButton);
  // The hidden trigger no longer rounds the group's end.
  const radius = view.confirming ? "var(--borderRadius-medium, 6px)" : "";
  if (ffButton.style.borderRadius !== radius) {
    ffButton.style.borderRadius = radius;
  }

  if (!view.confirming) {
    cancelButton?.remove();
    return group.container;
  }
  if (!cancelButton) {
    cancelButton = cloneButton(group.primary, CANCEL_BUTTON_ATTRIBUTE, view.onCancel);
    cancelButton.classList.add("ghff-cancel-button");
    cancelButton.setAttribute("data-variant", "default");
    cancelButton.removeAttribute("style");
  }
  setText(findButtonLabelElement(cancelButton), "Cancel");
  setDisabled(cancelButton, view.submitting);
  placeAfter(cancelButton, group.container);
  return cancelButton;
}

export function focusFastForwardButton() {
  document.querySelector<HTMLElement>(`[${FF_BUTTON_ATTRIBUTE}]`)?.focus();
}
