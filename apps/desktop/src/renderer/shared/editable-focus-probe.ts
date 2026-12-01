import type { EditableFocusVerdict } from '../../shared/ipc-contract.js';

function fits(field: HTMLTextAreaElement | HTMLInputElement, textLength: number): boolean {
  if (field.maxLength < 0) return true;
  const selectedLength = Math.max(0, (field.selectionEnd ?? 0) - (field.selectionStart ?? 0));
  return field.value.length - selectedLength + textLength <= field.maxLength;
}

/** The decision result is handed over to the main process, while the current input text and selection area remain on the page. */
export function editableFocusVerdict(textLength: number): EditableFocusVerdict {
  if (!document.hasFocus()) return 'not-editable';
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;

  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    if (element.disabled || element.readOnly) return 'not-editable';
    if (
      element instanceof HTMLInputElement &&
      !['text', 'search', 'url', 'tel', 'email'].includes(element.type)
    ) {
      return 'not-editable';
    }
    return fits(element, textLength) ? 'editable' : 'over-limit';
  }
  return element instanceof HTMLElement && element.isContentEditable ? 'editable' : 'not-editable';
}

export function installEditableFocusProbe(): void {
  const api = window.pressay?.windows;
  api?.onEditableFocusProbeRequested((requestId, textLength) => {
    api.replyEditableFocusProbe(requestId, editableFocusVerdict(textLength));
  });
}
