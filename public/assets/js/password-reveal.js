/*
 * Show/hide control shared by the staff sign-in and password forms.
 *
 * Every button is a native <button type="button"> carrying aria-pressed and a
 * text label for screen readers, so it works from touch, mouse and keyboard.
 * Inputs start hidden, and callers reset() when a dialog closes or the page is
 * left.
 *
 * English only for the recorded V1 exception (AGENTS.md rule 27): both labels
 * live in this one constants block so translating them later is one edit.
 */

export const PASSWORD_TEXT = Object.freeze({
  show: 'Show password',
  hide: 'Hide password'
});

export function setPasswordShown(input, button, shown) {
  if (!input || !button) return;
  const next = shown === true;
  const inputFocused = typeof document !== 'undefined' && document.activeElement === input;
  let start = null;
  let end = null;
  let scroll = null;
  try {
    if (typeof input.selectionStart === 'number' && typeof input.selectionEnd === 'number') {
      start = input.selectionStart;
      end = input.selectionEnd;
    }
    if (typeof input.scrollLeft === 'number') scroll = input.scrollLeft;
  } catch { /* not a selectable field in this environment */ }
  input.type = next ? 'text' : 'password';
  button.setAttribute('aria-pressed', String(next));
  button.setAttribute('aria-label', next ? PASSWORD_TEXT.hide : PASSWORD_TEXT.show);
  /*
   * Keep the caret/selection and horizontal scroll across the type change,
   * whoever holds focus. Only refocus when the input already had it, so a
   * press on the eye button does not pull focus out of the button.
   */
  if (inputFocused) input.focus({ preventScroll: true });
  try {
    if (start !== null && typeof input.setSelectionRange === 'function') {
      input.setSelectionRange(start, end);
    }
  } catch { /* ignore */ }
  if (scroll !== null) input.scrollLeft = scroll;
}

export function initPasswordReveals(root = document) {
  const doc = typeof root.getElementById === 'function'
    ? root
    : root.ownerDocument ?? document;
  const pairs = [];
  for (const button of root.querySelectorAll('[data-reveal-password]')) {
    const input = doc.getElementById(button.dataset.revealPassword);
    if (!input) continue;
    pairs.push({ input, button });
    setPasswordShown(input, button, false);
    button.addEventListener('click', (event) => {
      event.preventDefault();
      setPasswordShown(input, button, input.type === 'password');
    });
  }
  return {
    reset() {
      for (const { input, button } of pairs) setPasswordShown(input, button, false);
    }
  };
}
