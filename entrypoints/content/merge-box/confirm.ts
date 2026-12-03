import {
  cloneButton,
  commonAncestor,
  findButtonLabelElement,
  mirrorVariant,
  normalize,
  placeAfter,
  placeBefore,
  pressEscape,
  removeIds,
  setDisabled,
  setText,
} from "./dom";
import { CONFIRM_BUTTON_ATTRIBUTE, CONFIRM_TEXT_ATTRIBUTE, HIDDEN_ATTRIBUTE } from "./markers";
import { describeFastForward, fastForwardLabel } from "./wording";

export type NativeConfirm = {
  confirm: HTMLElement;
  cancel: HTMLElement | null;
  description: HTMLElement | null;
};

const CONFIRM_BUTTON_LABEL =
  /^confirm (merge|squash and merge|rebase and merge|auto-merge.*|bypass.*)$/i;
const CONFIRM_FIELD_SELECTOR =
  'textarea, select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])';

export function findNativeConfirm(): NativeConfirm | null {
  for (const confirm of document.querySelectorAll<HTMLElement>("button")) {
    if (confirm.hasAttribute(CONFIRM_BUTTON_ATTRIBUTE) || confirm.closest("#ghff-root")) {
      continue;
    }
    if (!CONFIRM_BUTTON_LABEL.test(normalize(confirm.textContent))) {
      continue;
    }

    let cancel: HTMLElement | null = null;
    let description: HTMLElement | null = null;
    let scope = confirm.parentElement;
    // Further out lie comments with Cancel buttons of their own.
    for (let depth = 0; scope && depth < 4; depth++, scope = scope.parentElement) {
      cancel ??=
        [...scope.querySelectorAll<HTMLElement>("button")].find(
          (button) => normalize(button.textContent) === "cancel",
        ) ?? null;
      description ??= findConfirmDescription(scope);
      if (cancel && description) {
        break;
      }
    }
    return { confirm, cancel, description };
  }
  return null;
}

export function closeNativeConfirm() {
  const native = findNativeConfirm();
  if (native?.cancel) {
    native.cancel.click();
  } else if (native) {
    pressEscape();
  }
}

function findConfirmDescription(scope: HTMLElement): HTMLElement | null {
  for (const element of scope.querySelectorAll<HTMLElement>("p, span, div")) {
    if (
      element.hasAttribute(CONFIRM_TEXT_ATTRIBUTE) ||
      element.querySelector("button") ||
      element.closest(".markdown-body, .comment-body")
    ) {
      continue;
    }
    const text = normalize(element.textContent);
    if (text.length > 200 || !/^this (will|pull request will)\b/.test(text)) {
      continue;
    }
    const child = [...element.children].find(
      (candidate) => normalize(candidate.textContent) === text,
    );
    return child instanceof HTMLElement ? (findConfirmDescription(element) ?? child) : element;
  }
  return null;
}

export type ConfirmView = {
  submitting: boolean;
  onConfirm: () => void;
};

export function syncNativeConfirm(
  native: NativeConfirm | null,
  view: ConfirmView,
  hide: Set<HTMLElement>,
): HTMLElement | null {
  let button = document.querySelector<HTMLButtonElement>(`[${CONFIRM_BUTTON_ATTRIBUTE}]`);
  let text = document.querySelector<HTMLElement>(`[${CONFIRM_TEXT_ATTRIBUTE}]`);
  if (!native) {
    button?.remove();
    text?.remove();
    return null;
  }

  hide.add(native.confirm);
  button ??= cloneButton(native.confirm, CONFIRM_BUTTON_ATTRIBUTE, view.onConfirm);
  placeBefore(button, native.confirm);
  setText(
    findButtonLabelElement(button),
    view.submitting
      ? "Fast-forwarding…"
      : fastForwardLabel(native.confirm.textContent, "Confirm fast-forward merge"),
  );
  setDisabled(button, view.submitting);
  mirrorVariant(native.confirm, button);

  if (native.description) {
    hide.add(native.description);
    if (!text) {
      text = native.description.cloneNode(true) as HTMLElement;
      removeIds(text);
      text.removeAttribute(HIDDEN_ATTRIBUTE);
      text.setAttribute(CONFIRM_TEXT_ATTRIBUTE, "");
    }
    placeAfter(text, native.description);
    setText(text, describeFastForward(native.description.textContent));

    // A fast-forward writes no commit, so commit message fields do not apply.
    const body = commonAncestor(native.description, native.confirm);
    if (body) {
      collectFieldBlocks(body, [native.description, text, native.confirm, button], hide);
    }
  } else {
    text?.remove();
  }

  return native.cancel
    ? (commonAncestor(native.confirm, native.cancel) ?? native.confirm)
    : native.confirm;
}

function collectFieldBlocks(container: Element, keep: Element[], out: Set<HTMLElement>) {
  for (const child of container.children) {
    if (!(child instanceof HTMLElement)) {
      continue;
    }
    if (!child.matches(CONFIRM_FIELD_SELECTOR) && !child.querySelector(CONFIRM_FIELD_SELECTOR)) {
      continue;
    }
    if (keep.some((element) => child.contains(element))) {
      collectFieldBlocks(child, keep, out);
    } else {
      out.add(child);
    }
  }
}
