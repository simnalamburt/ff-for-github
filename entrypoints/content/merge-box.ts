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
const MENU_ITEM_SELECTOR = '[role="menuitemradio"], [role="menuitem"], [role="option"]';
const MENU_SELECTOR = '[role="menu"], [role="listbox"]';
const HEURISTIC_SCAN_INTERVAL_MS = 300;

const ITEM_CLASS = "ghff-menu-item";
const FF_BUTTON_ATTRIBUTE = "data-ghff-ff-button";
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

    const menu = findMergeMethodMenu();
    if (menu) {
      anchor = findMenuAnchor(menu) ?? anchor;
      syncMenu(menu, presentation);
    }

    if (anchor && !anchor.isConnected) {
      anchor = null;
    }
    if (!anchor) {
      const now = Date.now();
      if (now - lastHeuristicScan >= HEURISTIC_SCAN_INTERVAL_MS) {
        lastHeuristicScan = now;
        anchor = findMergeMethodAnchor();
      } else if (trailingTimer === null) {
        trailingTimer = window.setTimeout(() => {
          trailingTimer = null;
          schedule();
        }, HEURISTIC_SCAN_INTERVAL_MS);
      }
    }

    const group = anchor ? findButtonGroup(anchor) : null;
    setPresent(group !== null);
    syncPrimaryButton(group);
  }

  function syncMenu(menu: HTMLElement, presentation: ItemPresentation) {
    toggleAttribute(menu, FF_SELECTED_ATTRIBUTE, ffSelected);

    let item = menu.querySelector<HTMLElement>(`.${ITEM_CLASS}`);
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

  function syncPrimaryButton(group: ButtonGroup | null) {
    const target = ffSelected ? group : null;
    let ffButton = document.querySelector<HTMLButtonElement>(`[${FF_BUTTON_ATTRIBUTE}]`);
    let message = document.querySelector<HTMLElement>(`.${MESSAGE_CLASS}`);

    for (const hidden of document.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTRIBUTE}]`)) {
      if (hidden !== target?.primary) {
        hidden.removeAttribute(HIDDEN_ATTRIBUTE);
      }
    }

    if (!target) {
      ffButton?.remove();
      message?.remove();
      return;
    }

    toggleAttribute(target.primary, HIDDEN_ATTRIBUTE, true);

    if (!ffButton) {
      ffButton = createFfButton(target.primary);
    }
    if (ffButton.nextElementSibling !== target.primary) {
      target.primary.before(ffButton);
    }

    const submitting = view.mergeState.kind === "submitting";
    const label = findButtonLabelElement(ffButton);
    setText(label, submitting ? "Fast-forwarding…" : "Fast-forward merge");
    if (ffButton.disabled !== submitting) {
      ffButton.disabled = submitting;
    }

    const errorMessage = view.mergeState.kind === "error" ? view.mergeState.message : null;
    if (!errorMessage) {
      message?.remove();
      return;
    }
    if (!message) {
      message = document.createElement("div");
      message.className = MESSAGE_CLASS;
      message.setAttribute("role", "alert");
    }
    if (target.container.nextElementSibling !== message) {
      target.container.after(message);
    }
    setText(message, errorMessage);
  }

  function createFfButton(primary: HTMLElement): HTMLButtonElement {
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
    button.setAttribute(FF_BUTTON_ATTRIBUTE, "");
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (view.mergeState.kind !== "submitting") {
        options.onMerge();
      }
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
      anchor = null;
      for (const element of document.querySelectorAll(
        `.${ITEM_CLASS}, [${FF_BUTTON_ATTRIBUTE}], .${MESSAGE_CLASS}`,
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
      view = next;
      schedule();
    },
  };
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
    if (button.closest(`details, #ghff-root, [${FF_BUTTON_ATTRIBUTE}]`)) {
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
    (button) => !button.hasAttribute(FF_BUTTON_ATTRIBUTE),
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
