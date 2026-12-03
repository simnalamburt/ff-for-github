export const ITEM_CLASS = "ghff-menu-item";
export const MESSAGE_CLASS = "ghff-merge-box-message";
export const FF_BUTTON_ATTRIBUTE = "data-ghff-ff-button";
export const CANCEL_BUTTON_ATTRIBUTE = "data-ghff-cancel-button";
export const CONFIRM_BUTTON_ATTRIBUTE = "data-ghff-confirm-button";
export const CONFIRM_TEXT_ATTRIBUTE = "data-ghff-confirm-text";
export const HIDDEN_ATTRIBUTE = "data-ghff-hidden";
export const FF_SELECTED_ATTRIBUTE = "data-ghff-ff-selected";

export function removeAllMarks() {
  for (const element of document.querySelectorAll(
    `.${ITEM_CLASS}, .${MESSAGE_CLASS}, [${FF_BUTTON_ATTRIBUTE}], [${CANCEL_BUTTON_ATTRIBUTE}], [${CONFIRM_BUTTON_ATTRIBUTE}], [${CONFIRM_TEXT_ATTRIBUTE}]`,
  )) {
    element.remove();
  }
  for (const element of document.querySelectorAll(
    `[${HIDDEN_ATTRIBUTE}], [${FF_SELECTED_ATTRIBUTE}]`,
  )) {
    element.removeAttribute(HIDDEN_ATTRIBUTE);
    element.removeAttribute(FF_SELECTED_ATTRIBUTE);
  }
}

export function applyHidden(hide: Set<HTMLElement>) {
  for (const hidden of document.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTRIBUTE}]`)) {
    if (!hide.has(hidden)) {
      hidden.removeAttribute(HIDDEN_ATTRIBUTE);
    }
  }
  for (const element of hide) {
    if (!element.hasAttribute(HIDDEN_ATTRIBUTE)) {
      element.setAttribute(HIDDEN_ATTRIBUTE, "");
    }
  }
}
