import type { MergeState, StatusViewState } from "./shared";

// GitHub's pull request pages, the conversation tab and the new overview
// alike, render the merge box with Primer React: a ButtonGroup holding the
// primary merge button and an ActionMenu trigger, whose menu lists the merge
// methods. This module adds a
// "Fast-forward merge" entry to that menu and, while it is selected, swaps
// the primary button for one that fast-forwards instead.
//
// None of this DOM is ours, so everything here is found by ARIA roles,
// Primer's data-component attributes and the merge method labels, and every
// change is idempotent so the MutationObserver driving it settles.

const MERGE_METHOD_LABELS = new Set([
  "create a merge commit",
  "squash and merge",
  "rebase and merge",
]);
const PRIMARY_BUTTON_LABEL =
  /^(merge pull request|create a merge commit|squash and merge|rebase and merge|confirm (merge|squash and merge|rebase and merge)|(enable|confirm) auto-merge.*|merge when ready|bypass rules and merge.*|merge without waiting.*)$/i;
// GitHub's button waits for requirements instead of merging now. Its
// auto-merge and merge queue only take merge, squash or rebase, so a
// fast-forward has nothing to wait with and is not offered then.
const DEFERRED_MERGE_LABEL = /\bauto-merge\b|\bmerge queue\b|^merge when ready$/i;
const CONFIRM_BUTTON_LABEL =
  /^confirm (merge|squash and merge|rebase and merge|auto-merge.*|bypass.*)$/i;
const CONFIRM_FIELD_SELECTOR =
  'textarea, select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])';
// How long to wait for GitHub's own confirmation before asking in place.
const NATIVE_CONFIRM_TIMEOUT_MS = 800;
const MENU_ITEM_SELECTOR = '[role="menuitemradio"], [role="menuitem"], [role="option"]';
const MENU_SELECTOR = '[role="menu"], [role="listbox"]';
const HEURISTIC_SCAN_INTERVAL_MS = 300;

const ITEM_CLASS = "ghff-menu-item";
const FF_BUTTON_ATTRIBUTE = "data-ghff-ff-button";
const CANCEL_BUTTON_ATTRIBUTE = "data-ghff-cancel-button";
const CONFIRM_BUTTON_ATTRIBUTE = "data-ghff-confirm-button";
const CONFIRM_TEXT_ATTRIBUTE = "data-ghff-confirm-text";
const HIDDEN_ATTRIBUTE = "data-ghff-hidden";
const FF_SELECTED_ATTRIBUTE = "data-ghff-ff-selected";
const MESSAGE_CLASS = "ghff-merge-box-message";

type MergeBoxView = {
  state: StatusViewState;
  mergeState: MergeState;
};

type ItemPresentation = {
  description: string;
  enabled: boolean;
  onSelect: "select" | "open-options" | null;
};

type NativeConfirm = {
  confirm: HTMLElement;
  cancel: HTMLElement | null;
  description: HTMLElement | null;
};

// Confirming a fast-forward merge reuses GitHub's own confirmation for the
// merge method underneath (a dialog on the overview, a panel replacing the
// merge box on the conversation tab), with our wording and action swapped
// in. Only when GitHub shows none does the button group ask in place.
type ConfirmState =
  | { kind: "none" }
  | { kind: "requested"; timer: number }
  | { kind: "native" }
  | { kind: "inline" };

type ButtonGroup = {
  anchor: HTMLElement;
  primary: HTMLElement;
  // The element holding both buttons; Primer wraps each in its own item.
  container: HTMLElement;
};

export function createMergeBoxIntegration(options: {
  onMerge: () => void;
  onOpenOptions: () => void;
  onPresenceChange: (present: boolean) => void;
}) {
  let active = false;
  let view: MergeBoxView = { state: { kind: "loading" }, mergeState: { kind: "idle" } };
  let ffSelected = false;
  // The selection belongs to one pull request; GitHub's client-side
  // navigation can reuse the merge box DOM for the next one.
  let ffSelectedPath = "";
  let confirm: ConfirmState = { kind: "none" };
  // Close GitHub's confirmation once the fast-forward it started succeeds.
  let closeNativeConfirmOnSuccess = false;
  let group: ButtonGroup | null = null;
  let anchor: HTMLElement | null = null;
  let present = false;
  let observer: MutationObserver | null = null;
  let frame: number | null = null;
  let trailingTimer: number | null = null;
  let lastHeuristicScan = 0;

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

  function itemPresentation(): ItemPresentation {
    const { state } = view;
    if (state.kind === "loading") {
      return { description: "Checking fast-forward status…", enabled: false, onSelect: null };
    }
    if (state.kind === "error") {
      if (state.action === "open-options") {
        return {
          description: "Set up a GitHub token to fast-forward merge from here.",
          enabled: true,
          onSelect: "open-options",
        };
      }
      return { description: state.message, enabled: false, onSelect: null };
    }

    const { result } = state;
    const commits = `${result.aheadBy} commit${result.aheadBy === 1 ? "" : "s"}`;
    const possible = `The ${commits} from this branch will be fast-forwarded onto the base branch.`;
    const select = result.hasGitHubPersonalAccessToken ? "select" : "open-options";
    switch (result.status) {
      case "ff-possible":
        return { description: possible, enabled: true, onSelect: select };
      case "ff-possible-but-draft":
        return {
          description: `${possible} This pull request is still a draft.`,
          enabled: true,
          onSelect: select,
        };
      case "ff-possible-but-closed":
        return {
          description: `${possible} This pull request is not open.`,
          enabled: true,
          onSelect: select,
        };
      case "up-to-date":
        return {
          description: "The base branch is already up to date.",
          enabled: false,
          onSelect: null,
        };
      case "base-ahead":
      case "diverged":
        return {
          description: "Not possible: the base branch has commits that are not in this branch.",
          enabled: false,
          onSelect: null,
        };
      case "closed":
        return { description: "This pull request is not open.", enabled: false, onSelect: null };
      case "unknown":
        return {
          description: "GitHub did not return a comparison state this extension understands.",
          enabled: false,
          onSelect: null,
        };
    }
  }

  function sync() {
    if (!active) {
      return;
    }

    const presentation = itemPresentation();
    if (
      ffSelected &&
      (ffSelectedPath !== location.pathname ||
        (presentation.onSelect !== "select" && view.mergeState.kind !== "submitting"))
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
      const now = Date.now();
      // While fast-forward is chosen, a missed frame shows GitHub's own
      // button (and the sidebar card), so do not throttle then.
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

    group = anchor ? findButtonGroup(anchor) : null;

    // Hidden behind our button, GitHub's own label still follows the
    // requirements, so it tells when merging now stops being on offer.
    const deferred =
      group !== null && DEFERRED_MERGE_LABEL.test(normalize(group.primary.textContent));
    if (deferred && ffSelected) {
      ffSelected = false;
      setConfirm({ kind: "none" });
    }
    if (menu) {
      syncMenu(menu, deferred ? null : presentation);
    }

    const nativeConfirm =
      confirm.kind === "requested" || confirm.kind === "native" ? findNativeConfirm() : null;
    if (nativeConfirm) {
      setConfirm({ kind: "native" });
    } else if (confirm.kind === "native") {
      // GitHub closed its confirmation (Cancel, Escape, or a re-render).
      setConfirm({ kind: "none" });
    }

    // GitHub's conversation tab swaps the whole merge box for its
    // confirmation panel; the merge box is still there in spirit.
    setPresent(group !== null || confirm.kind !== "none");

    const hide = new Set<HTMLElement>();
    // Both run every time: the group stays swapped behind GitHub's dialog.
    const confirmMessageAnchor = syncNativeConfirm(nativeConfirm, hide);
    const groupMessageAnchor = syncPrimaryButton(ffSelected ? group : null, hide);
    const messageAnchor = confirmMessageAnchor ?? groupMessageAnchor;
    for (const hidden of document.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTRIBUTE}]`)) {
      if (!hide.has(hidden)) {
        hidden.removeAttribute(HIDDEN_ATTRIBUTE);
      }
    }
    for (const element of hide) {
      toggleAttribute(element, HIDDEN_ATTRIBUTE, true);
    }
    syncMessage(messageAnchor);
  }

  function setConfirm(next: ConfirmState) {
    if (confirm.kind === "requested" && next.kind !== "requested") {
      window.clearTimeout(confirm.timer);
    }
    confirm = next;
  }

  function startConfirm() {
    if (view.mergeState.kind === "submitting") {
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
    // Let GitHub open the confirmation for its own method; sync() then
    // turns it into a fast-forward one.
    primary.click();
    schedule();
  }

  function syncMenu(menu: HTMLElement, presentation: ItemPresentation | null) {
    toggleAttribute(menu, FF_SELECTED_ATTRIBUTE, ffSelected);

    let item = menu.querySelector<HTMLElement>(`.${ITEM_CLASS}`);
    if (!presentation) {
      item?.remove();
      return;
    }
    if (!item) {
      const nativeItems = getNativeItems(menu);
      const template = nativeItems.at(-1);
      if (!template) {
        return;
      }
      item = createMenuItem(template);
      template.after(item);
    }

    const label = findLabelElement(item);
    if (label) {
      setText(label, "Fast-forward merge");
    }
    const description = findDescriptionElement(item);
    if (description) {
      setText(description, presentation.description);
    }
    setAttribute(item, "aria-checked", String(ffSelected));
    setAttribute(item, "aria-disabled", String(!presentation.enabled));
    toggleAttribute(item, "data-is-disabled", !presentation.enabled);
  }

  function createMenuItem(template: HTMLElement): HTMLElement {
    const item = template.cloneNode(true) as HTMLElement;
    item.classList.add(ITEM_CLASS);
    for (const attribute of ["data-active", "data-inactive", "data-loading", "aria-keyshortcuts"]) {
      item.removeAttribute(attribute);
    }
    // Rewrite ids so the clone's ARIA references point at its own text.
    for (const element of [item, ...item.querySelectorAll<HTMLElement>("[id]")]) {
      element.removeAttribute("id");
    }
    const suffix = Math.random().toString(36).slice(2, 10);
    const label = findLabelElement(item);
    const description = findDescriptionElement(item);
    if (label) {
      label.id = `ghff-ff-label-${suffix}`;
      item.setAttribute("aria-labelledby", label.id);
    } else {
      item.removeAttribute("aria-labelledby");
    }
    if (description) {
      description.id = `ghff-ff-description-${suffix}`;
      item.setAttribute("aria-describedby", description.id);
    } else {
      item.removeAttribute("aria-describedby");
    }

    const activate = (event: Event) => {
      // Keep the event away from React's root listener: the clone has no
      // fiber, so React would hand it to the list's handlers instead.
      event.preventDefault();
      event.stopPropagation();
      const presentation = itemPresentation();
      if (!presentation.enabled || !presentation.onSelect) {
        return;
      }
      if (presentation.onSelect === "open-options") {
        closeMenu();
        options.onOpenOptions();
        return;
      }
      ffSelected = true;
      ffSelectedPath = location.pathname;
      closeMenu();
      sync();
    };
    item.addEventListener("click", activate);
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        activate(event);
      }
    });
    return item;
  }

  function closeMenu() {
    const menuAnchor = anchor;
    // Primer overlays close on an Escape keydown at the document.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.setTimeout(() => {
      if (findMergeMethodMenu() && menuAnchor?.getAttribute("aria-expanded") === "true") {
        menuAnchor.click();
      }
      menuAnchor?.focus();
    }, 0);
  }

  // Returns the element after which a merge error belongs.
  function syncNativeConfirm(native: NativeConfirm | null, hide: Set<HTMLElement>) {
    let button = document.querySelector<HTMLButtonElement>(`[${CONFIRM_BUTTON_ATTRIBUTE}]`);
    let text = document.querySelector<HTMLElement>(`[${CONFIRM_TEXT_ATTRIBUTE}]`);
    if (!native) {
      button?.remove();
      text?.remove();
      return null;
    }

    hide.add(native.confirm);
    if (!button) {
      button = createButton(native.confirm, CONFIRM_BUTTON_ATTRIBUTE, () => {
        if (view.mergeState.kind !== "submitting") {
          closeNativeConfirmOnSuccess = true;
          options.onMerge();
        }
      });
    }
    if (button.nextElementSibling !== native.confirm) {
      native.confirm.before(button);
    }
    const submitting = view.mergeState.kind === "submitting";
    setText(
      findButtonLabelElement(button),
      submitting
        ? "Fast-forwarding…"
        : fastForwardLabel(native.confirm.textContent, "Confirm fast-forward merge"),
    );
    if (button.disabled !== submitting) {
      button.disabled = submitting;
    }
    mirrorVariant(native.confirm, button);

    if (native.description) {
      hide.add(native.description);
      if (!text) {
        text = native.description.cloneNode(true) as HTMLElement;
        for (const element of [text, ...text.querySelectorAll<HTMLElement>("[id]")]) {
          element.removeAttribute("id");
        }
        text.removeAttribute(HIDDEN_ATTRIBUTE);
        text.setAttribute(CONFIRM_TEXT_ATTRIBUTE, "");
      }
      if (native.description.nextElementSibling !== text) {
        native.description.after(text);
      }
      setText(text, describeFastForward(native.description.textContent));

      // A fast-forward writes no commit, so the commit message fields that
      // merge and squash ask for do not apply.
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

  function syncPrimaryButton(target: ButtonGroup | null, hide: Set<HTMLElement>) {
    let ffButton = document.querySelector<HTMLButtonElement>(`[${FF_BUTTON_ATTRIBUTE}]`);
    let cancelButton = document.querySelector<HTMLButtonElement>(`[${CANCEL_BUTTON_ATTRIBUTE}]`);
    if (!target) {
      ffButton?.remove();
      cancelButton?.remove();
      return null;
    }

    // Confirming in place swaps the whole group for Confirm and Cancel, as
    // GitHub does, so the menu trigger goes too.
    const inline = confirm.kind === "inline";
    hide.add(target.primary);
    if (inline) {
      hide.add(target.anchor);
    }

    if (!ffButton) {
      ffButton = createButton(target.primary, FF_BUTTON_ATTRIBUTE, startConfirm);
    }
    if (ffButton.nextElementSibling !== target.primary) {
      target.primary.before(ffButton);
    }

    const submitting = view.mergeState.kind === "submitting";
    setText(
      findButtonLabelElement(ffButton),
      submitting
        ? "Fast-forwarding…"
        : inline
          ? `Confirm ${lowerFirst(fastForwardLabel(target.primary.textContent, "Fast-forward merge"))}`
          : fastForwardLabel(target.primary.textContent, "Fast-forward merge"),
    );
    if (ffButton.disabled !== submitting) {
      ffButton.disabled = submitting;
    }
    mirrorVariant(target.primary, ffButton);
    // With the trigger hidden, the button ends the group and keeps its own
    // rounded corners.
    const radius = inline ? "var(--borderRadius-medium, 6px)" : "";
    if (ffButton.style.borderRadius !== radius) {
      ffButton.style.borderRadius = radius;
    }

    if (!inline) {
      cancelButton?.remove();
      return target.container;
    }
    if (!cancelButton) {
      cancelButton = createButton(target.primary, CANCEL_BUTTON_ATTRIBUTE, () => {
        setConfirm({ kind: "none" });
        sync();
        document.querySelector<HTMLElement>(`[${FF_BUTTON_ATTRIBUTE}]`)?.focus();
      });
      cancelButton.classList.add("ghff-cancel-button");
      cancelButton.setAttribute("data-variant", "default");
      cancelButton.removeAttribute("style");
    }
    setText(findButtonLabelElement(cancelButton), "Cancel");
    if (cancelButton.disabled !== submitting) {
      cancelButton.disabled = submitting;
    }
    if (target.container.nextElementSibling !== cancelButton) {
      target.container.after(cancelButton);
    }
    return cancelButton;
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
    if (after.nextElementSibling !== message) {
      after.after(message);
    }
    setText(message, errorMessage);
  }

  function createButton(
    primary: HTMLElement,
    marker: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const source = primary instanceof HTMLButtonElement ? primary : null;
    const button =
      (source?.cloneNode(true) as HTMLButtonElement | undefined) ??
      document.createElement("button");
    for (const element of [button, ...button.querySelectorAll<HTMLElement>("[id]")]) {
      element.removeAttribute("id");
    }
    for (const attribute of [
      HIDDEN_ATTRIBUTE,
      "aria-describedby",
      "aria-labelledby",
      "aria-disabled",
      "data-inactive",
      "data-loading",
      "disabled",
      "form",
      "name",
      "value",
    ]) {
      button.removeAttribute(attribute);
    }
    button.type = "button";
    button.setAttribute(marker, "");
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function onDocumentSelection(event: Event) {
    if (!ffSelected) {
      return;
    }
    if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLElement>(MENU_ITEM_SELECTOR);
    if (!item || item.classList.contains(ITEM_CLASS)) {
      return;
    }
    const menu = item.closest<HTMLElement>(MENU_SELECTOR);
    if (menu && isMergeMethodMenu(menu)) {
      // Picking one of GitHub's own methods hands the button back to GitHub.
      ffSelected = false;
      schedule();
    }
  }

  return {
    // Listeners for the whole content script lifetime; the caller ties them
    // to its context so they go away with it.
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
      for (const element of document.querySelectorAll(
        `.${ITEM_CLASS}, [${FF_BUTTON_ATTRIBUTE}], [${CANCEL_BUTTON_ATTRIBUTE}], [${CONFIRM_BUTTON_ATTRIBUTE}], [${CONFIRM_TEXT_ATTRIBUTE}], .${MESSAGE_CLASS}`,
      )) {
        element.remove();
      }
      for (const element of document.querySelectorAll(
        `[${HIDDEN_ATTRIBUTE}], [${FF_SELECTED_ATTRIBUTE}]`,
      )) {
        element.removeAttribute(HIDDEN_ATTRIBUTE);
        element.removeAttribute(FF_SELECTED_ATTRIBUTE);
      }
      setPresent(false);
    },
    setView(next: MergeBoxView) {
      const wasSubmitting = view.mergeState.kind === "submitting";
      view = next;
      if (wasSubmitting && next.mergeState.kind !== "submitting" && closeNativeConfirmOnSuccess) {
        closeNativeConfirmOnSuccess = false;
        if (next.mergeState.kind === "idle") {
          // Done: close GitHub's confirmation so it cannot offer its own
          // method's merge on the already fast-forwarded branch.
          const native = findNativeConfirm();
          if (native?.cancel) {
            native.cancel.click();
          } else if (native) {
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          }
          setConfirm({ kind: "none" });
        }
      }
      schedule();
    },
  };
}

function findNativeConfirm(): NativeConfirm | null {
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
    // Stay close to the button: further out lie comments and their own
    // Cancel buttons.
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

// GitHub explains each confirmation in a sentence such as "This will rebase
// your changes and merge them into main."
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

function describeFastForward(nativeDescription: string | null): string {
  const text = (nativeDescription ?? "").replace(/\s+/g, " ").trim();
  const base = text.match(/ into (.+?)\.?$/)?.[1] ?? "the base branch";
  const bypass = /\bbypass/i.test(text) ? "bypass rules and " : "";
  return `This will ${bypass}fast-forward ${base} to your changes, without creating any new commits.`;
}

// GitHub names the method in parentheses when the action is something else,
// as in "Bypass rules and merge (rebase)"; say fast-forward there instead.
// Where the label is the method itself, use the fast-forward wording.
function fastForwardLabel(nativeLabel: string | null, methodLabel: string): string {
  const text = (nativeLabel ?? "").replace(/\s+/g, " ").trim();
  const method = /\((merge|squash|rebase)\)$/i;
  return method.test(text) ? text.replace(method, "(fast-forward)") : methodLabel;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

// Primer styles a button by data-variant, and GitHub switches it with the
// state (primary when ready, default while bypassing, danger for some
// confirmations), so our stand-in keeps up with the button it replaces.
function mirrorVariant(source: HTMLElement, target: HTMLElement) {
  const variant = source.getAttribute("data-variant");
  if (variant) {
    setAttribute(target, "data-variant", variant);
  }
}

// Hides the blocks of `container` holding form fields, descending into any
// block that also holds something to keep.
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

function commonAncestor(a: Element, b: Element): HTMLElement | null {
  for (let element = a.parentElement; element; element = element.parentElement) {
    if (element.contains(b)) {
      return element;
    }
  }
  return null;
}

function findMergeMethodMenu(): HTMLElement | null {
  for (const menu of document.querySelectorAll<HTMLElement>(MENU_SELECTOR)) {
    if (isMergeMethodMenu(menu)) {
      return menu;
    }
  }
  return null;
}

function isMergeMethodMenu(menu: HTMLElement): boolean {
  // A server-rendered <details> merge box, should one still be served, runs
  // its own JavaScript; leave it alone, the sidebar card covers that page.
  if (menu.closest("details")) {
    return false;
  }
  return getNativeItems(menu).some((item) =>
    MERGE_METHOD_LABELS.has(normalize(findLabelElement(item)?.textContent)),
  );
}

function getNativeItems(menu: HTMLElement): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)].filter(
    (item) => !item.classList.contains(ITEM_CLASS) && item.closest(MENU_SELECTOR) === menu,
  );
}

function findMenuAnchor(menu: HTMLElement): HTMLElement | null {
  for (const id of (menu.getAttribute("aria-labelledby") ?? "").split(/\s+/)) {
    if (!id) {
      continue;
    }
    // The menu borrows the trigger's label, which for an IconButton is its
    // tooltip, so look for the trigger labelled by the same element too.
    const button =
      document.getElementById(id)?.closest<HTMLElement>("[aria-haspopup]") ??
      document.querySelector<HTMLElement>(`[aria-haspopup][aria-labelledby~="${CSS.escape(id)}"]`);
    if (button) {
      return button;
    }
  }
  const expanded = [
    ...document.querySelectorAll<HTMLElement>('[aria-haspopup][aria-expanded="true"]'),
  ];
  return expanded.find((element) => findButtonGroup(element) !== null) ?? null;
}

// Without an open menu, recognise the merge box by its primary button label
// followed by a menu trigger in the same group.
function findMergeMethodAnchor(): HTMLElement | null {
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

function findButtonGroup(anchor: HTMLElement): ButtonGroup | null {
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

function groupButtons(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("button")].filter(
    (button) =>
      !button.hasAttribute(FF_BUTTON_ATTRIBUTE) && !button.hasAttribute(CANCEL_BUTTON_ATTRIBUTE),
  );
}

function findLabelElement(item: HTMLElement): HTMLElement | null {
  return (
    item.querySelector<HTMLElement>('[data-component="ActionList.Item.Label"]') ??
    item.querySelector<HTMLElement>('[class*="ItemLabel"]') ??
    textLeaves(item)[0] ??
    null
  );
}

function findDescriptionElement(item: HTMLElement): HTMLElement | null {
  return (
    item.querySelector<HTMLElement>('[data-component="ActionList.Description"]') ??
    item.querySelector<HTMLElement>('[class*="Description"]') ??
    textLeaves(item)[1] ??
    null
  );
}

function findButtonLabelElement(button: HTMLElement): HTMLElement {
  return (
    button.querySelector<HTMLElement>('[data-component="text"]') ?? textLeaves(button)[0] ?? button
  );
}

function textLeaves(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("*")].filter(
    (element) =>
      element.childElementCount === 0 &&
      !(element instanceof SVGElement) &&
      normalize(element.textContent) !== "",
  );
}

function normalize(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function setText(element: HTMLElement, text: string) {
  if (element.textContent !== text) {
    element.textContent = text;
  }
}

function setAttribute(element: HTMLElement, name: string, value: string) {
  if (element.getAttribute(name) !== value) {
    element.setAttribute(name, value);
  }
}

function toggleAttribute(element: HTMLElement, name: string, force: boolean) {
  if (element.hasAttribute(name) !== force) {
    element.toggleAttribute(name, force);
  }
}
