/** The older copy command. It works only while the reader presses, which is when a button calls it. */
function copyWithCommand(text) {
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.setAttribute("aria-hidden", "true");
  // Safari zooms in on a focused field with smaller words.
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
  const focused = document.activeElement;
  let filled = false;
  // The field cannot hold the selection behind an open dialog, and the event carries the text anyway.
  const fill = (event) => {
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    event.stopImmediatePropagation();
    filled = true;
  };
  document.body.append(field);
  document.addEventListener("copy", fill, true);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand("copy") && filled;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", fill, true);
    field.remove();
    focused?.focus?.({ preventScroll: true });
  }
}

/**
 * Makes a page's own copy buttons work. The sandbox leaves the page without an origin, so the
 * browser refuses it `navigator.clipboard`, and many pages said "copied" without looking.
 */
export function installPageClipboard() {
  if (window.__t3PageClipboard) return;
  window.__t3PageClipboard = true;
  const clipboard = navigator.clipboard ?? {};
  const refused = clipboard.writeText;
  const writeText = async (text) => {
    if (copyWithCommand(String(text))) return;
    if (refused === undefined) throw new DOMException("Copying needs a press.", "NotAllowedError");
    await refused.call(clipboard, text);
  };
  Object.defineProperty(clipboard, "writeText", { configurable: true, value: writeText });
  // An app opened over plain http has no clipboard at all.
  if (navigator.clipboard === undefined) {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
  }
}
