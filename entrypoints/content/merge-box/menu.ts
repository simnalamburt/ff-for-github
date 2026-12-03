import { findButtonGroup } from "./button-group";
import {
  normalize,
  pressEscape,
  removeIds,
  setAttribute,
  setText,
  textLeaves,
  toggleAttribute,
} from "./dom";
import { FF_SELECTED_ATTRIBUTE, ITEM_CLASS } from "./markers";
import type { ItemPresentation } from "./wording";

const MERGE_METHOD_LABELS = new Set([
  "create a merge commit",
  "squash and merge",
  "rebase and merge",
]);
const MENU_ITEM_SELECTOR = '[role="menuitemradio"], [role="menuitem"], [role="option"]';
const MENU_SELECTOR = '[role="menu"], [role="listbox"]';

export function findMergeMethodMenu(): HTMLElement | null {
  for (const menu of document.querySelectorAll<HTMLElement>(MENU_SELECTOR)) {
    if (isMergeMethodMenu(menu)) {
      return menu;
    }
  }
  return null;
}

function isMergeMethodMenu(menu: HTMLElement): boolean {
  // A server-rendered <details> merge box runs its own JS; the sidebar card covers it.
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

export function isNativeMergeMethodItem(target: EventTarget | null): boolean {
  const item = target instanceof Element ? target.closest<HTMLElement>(MENU_ITEM_SELECTOR) : null;
  if (!item || item.classList.contains(ITEM_CLASS)) {
    return false;
  }
  const menu = item.closest<HTMLElement>(MENU_SELECTOR);
  return menu !== null && isMergeMethodMenu(menu);
}

export function findMenuAnchor(menu: HTMLElement): HTMLElement | null {
  for (const id of (menu.getAttribute("aria-labelledby") ?? "").split(/\s+/)) {
    if (!id) {
      continue;
    }
    // An IconButton's label is its tooltip, which the menu borrows.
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

export type MenuView = {
  presentation: ItemPresentation | null;
  selected: boolean;
  // Must read current state: the item outlives this view.
  onActivate: () => void;
};

export function syncMenu(menu: HTMLElement, view: MenuView) {
  toggleAttribute(menu, FF_SELECTED_ATTRIBUTE, view.selected);

  let item = menu.querySelector<HTMLElement>(`.${ITEM_CLASS}`);
  if (!view.presentation) {
    item?.remove();
    return;
  }
  if (!item) {
    const template = getNativeItems(menu).at(-1);
    if (!template) {
      return;
    }
    item = createMenuItem(template, view.onActivate);
    template.after(item);
  }

  const label = findLabelElement(item);
  if (label) {
    setText(label, "Fast-forward merge");
  }
  const description = findDescriptionElement(item);
  if (description) {
    setText(description, view.presentation.description);
  }
  setAttribute(item, "aria-checked", String(view.selected));
  setAttribute(item, "aria-disabled", String(!view.presentation.enabled));
  toggleAttribute(item, "data-is-disabled", !view.presentation.enabled);
}

function createMenuItem(template: HTMLElement, onActivate: () => void): HTMLElement {
  const item = template.cloneNode(true) as HTMLElement;
  item.classList.add(ITEM_CLASS);
  for (const attribute of ["data-active", "data-inactive", "data-loading", "aria-keyshortcuts"]) {
    item.removeAttribute(attribute);
  }
  removeIds(item);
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
    // The clone has no React fiber; React would route the event to the list.
    event.preventDefault();
    event.stopPropagation();
    onActivate();
  };
  item.addEventListener("click", activate);
  item.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      activate(event);
    }
  });
  return item;
}

export function closeMenu(anchor: HTMLElement | null) {
  pressEscape();
  window.setTimeout(() => {
    if (findMergeMethodMenu() && anchor?.getAttribute("aria-expanded") === "true") {
      anchor.click();
    }
    anchor?.focus();
  }, 0);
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
