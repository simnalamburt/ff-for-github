import { HIDDEN_ATTRIBUTE } from "./markers";

// Writes check first so the MutationObserver-driven sync settles.

export function normalize(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

export function setText(element: HTMLElement, text: string) {
  if (element.textContent !== text) {
    element.textContent = text;
  }
}

export function setAttribute(element: HTMLElement, name: string, value: string) {
  if (element.getAttribute(name) !== value) {
    element.setAttribute(name, value);
  }
}

export function toggleAttribute(element: HTMLElement, name: string, force: boolean) {
  if (element.hasAttribute(name) !== force) {
    element.toggleAttribute(name, force);
  }
}

export function setDisabled(button: HTMLButtonElement, disabled: boolean) {
  if (button.disabled !== disabled) {
    button.disabled = disabled;
  }
}

export function placeBefore(element: Element, reference: Element) {
  if (reference.previousElementSibling !== element) {
    reference.before(element);
  }
}

export function placeAfter(element: Element, reference: Element) {
  if (reference.nextElementSibling !== element) {
    reference.after(element);
  }
}

export function textLeaves(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("*")].filter(
    (element) =>
      element.childElementCount === 0 &&
      !(element instanceof SVGElement) &&
      normalize(element.textContent) !== "",
  );
}

export function commonAncestor(a: Element, b: Element): HTMLElement | null {
  for (let element = a.parentElement; element; element = element.parentElement) {
    if (element.contains(b)) {
      return element;
    }
  }
  return null;
}

export function removeIds(root: HTMLElement) {
  for (const element of [root, ...root.querySelectorAll<HTMLElement>("[id]")]) {
    element.removeAttribute("id");
  }
}

export function findButtonLabelElement(button: HTMLElement): HTMLElement {
  return (
    button.querySelector<HTMLElement>('[data-component="text"]') ?? textLeaves(button)[0] ?? button
  );
}

export function cloneButton(
  source: HTMLElement,
  marker: string,
  onClick: () => void,
): HTMLButtonElement {
  const button =
    source instanceof HTMLButtonElement
      ? (source.cloneNode(true) as HTMLButtonElement)
      : document.createElement("button");
  removeIds(button);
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

// GitHub switches the variant with the state (e.g. default while bypassing).
export function mirrorVariant(source: HTMLElement, target: HTMLElement) {
  const variant = source.getAttribute("data-variant");
  if (variant) {
    setAttribute(target, "data-variant", variant);
  }
}

// Primer overlays close on an Escape keydown at the document.
export function pressEscape() {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
}
