import type { MergeState, StatusViewState } from "../shared";
import {
  type ButtonGroup,
  findButtonGroup,
  findMergeMethodAnchor,
  focusFastForwardButton,
  isDeferred,
  syncGroupButtons,
} from "./button-group";
import { closeNativeConfirm, findNativeConfirm, syncNativeConfirm } from "./confirm";
import { placeAfter, setText } from "./dom";
import { applyHidden, MESSAGE_CLASS, removeAllMarks } from "./markers";
import {
  closeMenu,
  findMenuAnchor,
  findMergeMethodMenu,
  isNativeMergeMethodItem,
  syncMenu,
} from "./menu";
import { presentItem } from "./wording";

// Adds "Fast-forward merge" to the merge method menu of GitHub's Primer React
// merge box and, while it is selected, swaps the primary button for ours.

const NATIVE_CONFIRM_TIMEOUT_MS = 800;
const HEURISTIC_SCAN_INTERVAL_MS = 300;

export type MergeBoxView = {
  state: StatusViewState;
  mergeState: MergeState;
};

// Reuses GitHub's confirmation for the method underneath; asks in place only
// when GitHub shows none.
type ConfirmState =
  | { kind: "none" }
  | { kind: "requested"; timer: number }
  | { kind: "native" }
  | { kind: "inline" };

export function createMergeBoxIntegration(options: {
  onMerge: () => void;
  onOpenOptions: () => void;
  onPresenceChange: (present: boolean) => void;
}) {
  let active = false;
  let view: MergeBoxView = { state: { kind: "loading" }, mergeState: { kind: "idle" } };
  let ffSelected = false;
  // Client-side navigation can reuse the merge box DOM for another PR.
  let ffSelectedPath = "";
  let confirm: ConfirmState = { kind: "none" };
  let closeNativeConfirmOnSuccess = false;
  let group: ButtonGroup | null = null;
  let anchor: HTMLElement | null = null;
  let present = false;
  let observer: MutationObserver | null = null;
  let frame: number | null = null;
  let trailingTimer: number | null = null;
  let lastHeuristicScan = 0;

  const submitting = () => view.mergeState.kind === "submitting";

  function schedule() {
    if (!active || frame !== null) {
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = null;
      sync();
    });
  }

  function setPresent(next: boolean) {
    if (present !== next) {
      present = next;
      options.onPresenceChange(next);
    }
  }

  function setConfirm(next: ConfirmState) {
    if (confirm.kind === "requested" && next.kind !== "requested") {
      window.clearTimeout(confirm.timer);
    }
    confirm = next;
  }

  function sync() {
    if (!active) {
      return;
    }

    const presentation = presentItem(view.state);
    if (
      ffSelected &&
      (ffSelectedPath !== location.pathname ||
        (presentation.onSelect !== "select" && !submitting()))
    ) {
      ffSelected = false;
    }
    if (!ffSelected) {
      setConfirm({ kind: "none" });
    }

    const menu = findMergeMethodMenu();
    if (menu) {
      anchor = findMenuAnchor(menu) ?? anchor;
    }
    if (anchor && !anchor.isConnected) {
      anchor = null;
    }
    if (!anchor) {
      scanForAnchor();
    }
    group = anchor ? findButtonGroup(anchor) : null;

    const deferred = group !== null && isDeferred(group);
    if (deferred && ffSelected) {
      ffSelected = false;
      setConfirm({ kind: "none" });
    }
    if (menu) {
      syncMenu(menu, {
        presentation: deferred ? null : presentation,
        selected: ffSelected,
        onActivate: onItemActivate,
      });
    }

    const nativeConfirm =
      confirm.kind === "requested" || confirm.kind === "native" ? findNativeConfirm() : null;
    if (nativeConfirm) {
      setConfirm({ kind: "native" });
    } else if (confirm.kind === "native") {
      setConfirm({ kind: "none" });
    }

    // The conversation tab replaces the whole merge box with its confirm panel.
    setPresent(group !== null || confirm.kind !== "none");

    const hide = new Set<HTMLElement>();
    // Both run every time: the group stays swapped behind GitHub's dialog.
    const confirmMessageAnchor = syncNativeConfirm(
      nativeConfirm,
      { submitting: submitting(), onConfirm: onNativeConfirm },
      hide,
    );
    const groupMessageAnchor = syncGroupButtons(
      ffSelected ? group : null,
      {
        confirming: confirm.kind === "inline",
        submitting: submitting(),
        onFastForward: startConfirm,
        onCancel: cancelInlineConfirm,
      },
      hide,
    );
    applyHidden(hide);
    syncMessage(confirmMessageAnchor ?? groupMessageAnchor);
  }

  function scanForAnchor() {
    const now = Date.now();
    // A missed frame would flash GitHub's button, so no throttling while selected.
    if (ffSelected || now - lastHeuristicScan >= HEURISTIC_SCAN_INTERVAL_MS) {
      lastHeuristicScan = now;
      anchor = findMergeMethodAnchor();
    } else if (trailingTimer === null) {
      trailingTimer = window.setTimeout(() => {
        trailingTimer = null;
        schedule();
      }, HEURISTIC_SCAN_INTERVAL_MS);
    }
  }

  function onItemActivate() {
    const presentation = presentItem(view.state);
    if (!presentation.enabled || !presentation.onSelect) {
      return;
    }
    if (presentation.onSelect === "open-options") {
      closeMenu(anchor);
      options.onOpenOptions();
      return;
    }
    ffSelected = true;
    ffSelectedPath = location.pathname;
    closeMenu(anchor);
    sync();
  }

  function startConfirm() {
    if (submitting()) {
      return;
    }
    if (confirm.kind === "inline") {
      options.onMerge();
      return;
    }
    const primary = group?.primary;
    const primaryEnabled =
      primary instanceof HTMLButtonElement &&
      !primary.disabled &&
      primary.getAttribute("aria-disabled") !== "true";
    if (!primary || !primaryEnabled) {
      setConfirm({ kind: "inline" });
      sync();
      return;
    }
    setConfirm({
      kind: "requested",
      timer: window.setTimeout(() => {
        if (confirm.kind === "requested") {
          setConfirm({ kind: "inline" });
          sync();
        }
      }, NATIVE_CONFIRM_TIMEOUT_MS),
    });
    primary.click();
    schedule();
  }

  function cancelInlineConfirm() {
    setConfirm({ kind: "none" });
    sync();
    focusFastForwardButton();
  }

  function onNativeConfirm() {
    if (!submitting()) {
      closeNativeConfirmOnSuccess = true;
      options.onMerge();
    }
  }

  function syncMessage(after: HTMLElement | null) {
    let message = document.querySelector<HTMLElement>(`.${MESSAGE_CLASS}`);
    const errorMessage = view.mergeState.kind === "error" ? view.mergeState.message : null;
    if (!after || !errorMessage) {
      message?.remove();
      return;
    }
    if (!message) {
      message = document.createElement("div");
      message.className = MESSAGE_CLASS;
      message.setAttribute("role", "alert");
    }
    placeAfter(message, after);
    setText(message, errorMessage);
  }

  function onDocumentSelection(event: Event) {
    if (!ffSelected) {
      return;
    }
    if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") {
      return;
    }
    if (isNativeMergeMethodItem(event.target)) {
      ffSelected = false;
      schedule();
    }
  }

  return {
    documentListeners: {
      click: onDocumentSelection,
      keydown: onDocumentSelection,
    },
    setActive(next: boolean) {
      if (active === next) {
        return;
      }
      active = next;
      if (next) {
        observer = new MutationObserver(schedule);
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        schedule();
        return;
      }

      observer?.disconnect();
      observer = null;
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
      if (trailingTimer !== null) {
        window.clearTimeout(trailingTimer);
        trailingTimer = null;
      }
      ffSelected = false;
      setConfirm({ kind: "none" });
      closeNativeConfirmOnSuccess = false;
      anchor = null;
      group = null;
      removeAllMarks();
      setPresent(false);
    },
    setView(next: MergeBoxView) {
      const wasSubmitting = submitting();
      view = next;
      if (wasSubmitting && !submitting() && closeNativeConfirmOnSuccess) {
        closeNativeConfirmOnSuccess = false;
        if (next.mergeState.kind === "idle") {
          // Or it would offer its own merge on the already fast-forwarded branch.
          closeNativeConfirm();
          setConfirm({ kind: "none" });
        }
      }
      schedule();
    },
  };
}
