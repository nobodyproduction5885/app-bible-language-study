// Temporary Reader affordances owned by the visible Write-ups editor. This
// module stores no references or user data; the writer remains their authority.
import { els, getDisplayedDetailView } from "./dom.js";
import { DETAIL_VIEW_IDS } from "./ui-contracts.js";

const editors = new WeakMap();
const tokenAttributes = new WeakMap();
let installed = false;
let displayed = null;
let gesture = null;

export function activeWriteupReaderSelection() {
  if (getDisplayedDetailView() !== DETAIL_VIEW_IDS.writeups ||
      els.detailPane?.getAttribute("aria-hidden") === "true" || els.detailPane?.inert) return null;
  const wrap = els.detail?.querySelector('.passage-writeups-view[data-writeup-mode="editor"]');
  const editor = wrap && editors.get(wrap);
  return editor?.isCurrent() ? editor : null;
}

function refresh() {
  const editor = activeWriteupReaderSelection();
  const previous = displayed;
  displayed = editor;
  if (previous && previous !== editor) previous.interrupt();
  for (const row of els.content?.querySelectorAll(".verse-row") || []) {
    let toggle = row.querySelector(".writeup-verse-toggle");
    const target = editor?.targetForRow(row);
    for (const token of row.querySelectorAll(".strong-token")) {
      if (target && !tokenAttributes.has(token)) {
        const attributes = ["role", "tabindex", "aria-label"].map(name => [name, token.getAttribute(name)]);
        tokenAttributes.set(token, attributes);
        for (const [name] of attributes) token.removeAttribute(name);
      } else if (!target && tokenAttributes.has(token)) {
        for (const [name, value] of tokenAttributes.get(token)) {
          if (value === null) token.removeAttribute(name);
          else token.setAttribute(name, value);
        }
        tokenAttributes.delete(token);
      }
    }
    if (!target) {
      toggle?.remove();
      row.classList.remove("writeup-verse-selectable", "writeup-verse-selected");
      continue;
    }
    if (!toggle) {
      toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "writeup-verse-toggle";
      toggle.setAttribute("role", "checkbox");
      const mark = document.createElement("span");
      mark.className = "writeup-verse-check";
      mark.setAttribute("aria-hidden", "true");
      toggle.append(mark, document.createTextNode(String(target.reference.verse_start)));
      row.querySelector(".verse-number-wrap")?.prepend(toggle);
    }
    const checked = editor.contains(target);
    const mark = toggle.querySelector(".writeup-verse-check");
    if (mark.textContent !== (checked ? "✓" : "")) mark.textContent = checked ? "✓" : "";
    const label = `Select verse ${target.reference.verse_start} for this write-up`;
    if (toggle.getAttribute("aria-label") !== label) toggle.setAttribute("aria-label", label);
    if (toggle.getAttribute("aria-checked") !== String(checked)) toggle.setAttribute("aria-checked", String(checked));
    row.classList.add("writeup-verse-selectable");
    row.classList.toggle("writeup-verse-selected", checked);
  }
}

function rowInteraction(event) {
  const editor = activeWriteupReaderSelection();
  const row = event.target.closest?.("#chapterContent .verse-row");
  if (!editor || !row || !els.content?.contains(row)) return null;
  // Explicit verse tools, Tags and footnotes keep their own actions. Only the
  // body, verse number, Strong word and transient checkbox are row toggles.
  const control = event.target.closest?.('button, a, input, select, textarea, summary, [role="button"]');
  if (control && !control.matches(".verse-number, .strong-token, .writeup-verse-toggle")) return null;
  const target = editor.targetForRow(row);
  return target ? { editor, row, target } : null;
}

function selectedReaderText(row) {
  const selection = window.getSelection?.();
  return selection?.rangeCount && !selection.isCollapsed &&
    (row.contains(selection.anchorNode) || row.contains(selection.focusNode));
}

function install() {
  if (installed) return;
  installed = true;
  // Capture before ordinary document-level Strong/frozen-context handlers.
  // Keep the browser's pointer default so dragging still selects Reader text.
  window.addEventListener("pointerdown", event => {
    const interaction = rowInteraction(event);
    gesture = interaction ? { row: interaction.row, pointerId: event.pointerId,
      type: event.pointerType, x: event.clientX, y: event.clientY, started: performance.now(), moved: false } : null;
    if (interaction) event.stopPropagation();
  }, true);
  window.addEventListener("pointermove", event => {
    if (gesture?.pointerId === event.pointerId && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 6) gesture.moved = true;
  }, true);
  window.addEventListener("pointercancel", () => { gesture = null; }, true);
  window.addEventListener("click", event => {
    const interaction = rowInteraction(event);
    if (!interaction) return;
    event.stopPropagation();
    if (selectedReaderText(interaction.row) && !event.target.closest(".writeup-verse-toggle")) {
      // Edge can synthesize a word/line selection on repeated short taps.
      // Those are row toggles; actual dragging or long-press selection remains
      // native and does not change the draft.
      const shortTap = gesture?.row === interaction.row && ["touch", "pen"].includes(gesture.type) &&
        !gesture.moved && performance.now() - gesture.started < 500;
      if (!shortTap) return;
      window.getSelection()?.removeAllRanges();
    }
    event.preventDefault();
    void interaction.editor.toggle(interaction.target, { keyboard: event.detail === 0 });
  }, true);
  window.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const interaction = rowInteraction(event);
    if (!interaction) return;
    event.preventDefault();
    event.stopPropagation();
    void interaction.editor.toggle(interaction.target, { keyboard: true });
  }, true);
  document.addEventListener("detail:updated", refresh);
  window.addEventListener("hashchange", refresh);
  const observer = new MutationObserver(refresh);
  if (els.content) observer.observe(els.content, { childList: true, subtree: true });
  if (els.detail) observer.observe(els.detail, { childList: true });
  if (els.detailPane) observer.observe(els.detailPane, {
    attributes: true, attributeFilter: ["aria-hidden", "inert"],
  });
}

export function registerWriteupReaderSelection(wrap, editor) {
  editors.set(wrap, editor);
  install();
  return { refresh };
}
