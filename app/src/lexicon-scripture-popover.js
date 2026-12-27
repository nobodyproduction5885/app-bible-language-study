// Lexicon prose stays the exact bundled source. Only fully explicit Scripture
// references become optional hover/focus/touch previews in the Reader's edition.
// An explicit, separately labeled action is the only Reader-navigation path.
import { scriptureReferenceOccurrences } from "./references.js";
import { resolveReferencePreviewPlacement } from "./reference-preview-placement.js";

export function lexiconScriptureSegments(text, books = []) {
  const source = String(text || "");
  const matches = scriptureReferenceOccurrences(source, books);
  const segments = [];
  let cursor = 0;
  for (let i = 0; i < matches.length; i += 1) {
    const entry = matches[i];
    const start = entry.start;
    if (start > cursor) segments.push({ text: source.slice(cursor, start), reference: null });
    const end = start + entry.label.length;
    const next = matches[i + 1];
    const nextStart = next?.start ?? -1;
    // The shared parser correctly rejects shortened lists like "John 3:16,17",
    // but also conservatively marks "; 1 Corinthians 3:2" as a numeric list.
    // Accept the earlier *complete* reference only if an immediately following
    // independently parsed book/chapter/verse proves it is a separate citation.
    const separateCompleteBook = entry.unsupported && nextStart >= 0 &&
      /^\s*;\s*$/u.test(source.slice(end, nextStart)) &&
      /^[1-3]\s+[A-Za-z]/u.test(next.label);
    const { chapter, verse_start, chapter_end, verse_end } = entry.reference;
    const ordered = chapter > 0 && verse_start > 0 && verse_end > 0 &&
      (chapter_end > chapter || (chapter_end === chapter && verse_end >= verse_start));
    const complete = ordered && (!entry.unsupported || separateCompleteBook);
    segments.push({ text: entry.label, reference: complete ? entry.reference : null });
    cursor = end;
  }
  if (cursor < source.length) segments.push({ text: source.slice(cursor), reference: null });
  return segments.length ? segments : [{ text: source, reference: null }];
}

function node(tag, className = "", text = "") {
  const item = document.createElement(tag);
  if (className) item.className = className;
  item.textContent = text;
  return item;
}

function placePopover(popover, trigger) {
  if (!trigger.isConnected || !popover.matches(":popover-open")) return;
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const pane = trigger.closest(".detail-pane")?.getBoundingClientRect();
  const target = trigger.getBoundingClientRect();
  const minLeft = Math.max(8, (pane?.left ?? 0) + 8);
  const maxRight = Math.min(viewportWidth - 8, (pane?.right ?? viewportWidth) - 8);
  const available = Math.max(0, maxRight - minLeft);
  const width = Math.min(360, available);
  if (!width) return;
  popover.style.width = width + "px";
  const left = Math.max(minLeft, Math.min(target.left, maxRight - width));
  const oldMaxHeight = popover.style.maxHeight;
  popover.style.removeProperty("max-height");
  const desired = Math.min(380, Math.max(popover.scrollHeight, popover.getBoundingClientRect().height));
  const placement = resolveReferencePreviewPlacement({
    targetTop: target.top, targetBottom: target.bottom,
    desiredHeight: desired, viewportHeight, margin: 8, offset: 8,
  });
  popover.dataset.placement = placement.side;
  const height = Math.max(0, Math.min(380, placement.maxHeight));
  popover.style.maxHeight = height + "px";
  const renderedHeight = Math.min(height, popover.getBoundingClientRect().height);
  const rawTop = placement.side === "above"
    ? target.top - renderedHeight - 8 : target.bottom + 8;
  popover.style.left = left + "px";
  popover.style.top = Math.max(8, Math.min(rawTop, viewportHeight - 8 - renderedHeight)) + "px";
  if (oldMaxHeight && popover.scrollHeight <= popover.clientHeight) popover.scrollTop = 0;
}

// Returns true only when the source contains independently complete Bible
// references. Reading a verse remains distinct from previewing it.
export function appendLexiconScriptureText(parent, text, {
  books = [], translationId = "", editionLabel = "", resolvePassage,
  isCurrent = () => false, onOpenReader = null,
} = {}) {
  let linked = false;
  for (const segment of lexiconScriptureSegments(text, books)) {
    if (!segment.reference || !translationId || typeof resolvePassage !== "function") {
      parent.append(document.createTextNode(segment.text));
      continue;
    }
    linked = true;
    const trigger = node("button", "lexicon-scripture-trigger", segment.text);
    trigger.type = "button";
    trigger.title = "Preview " + segment.text + " (does not navigate)";
    trigger.setAttribute("aria-label", "Preview " + segment.text +
      " in " + (editionLabel || translationId.toUpperCase()) + "; does not navigate Reader");
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-expanded", "false");
    let active = null, suppressFocusPreview = false;
    const showPreview = () => {
      if (suppressFocusPreview || !isCurrent()) return;
      if (active?.matches(":popover-open")) {
        placePopover(active, trigger);
        return;
      }
      const popover = node("div", "lexicon-scripture-popover");
      popover.popover = "auto";
      // Both Close and Read in Reader must suppress focus restoration before
      // hiding the native popover. Otherwise native focus can reopen it during
      // the same show/hide operation (InvalidStateError).
      const dismissPreview = ({ restoreFocus = false } = {}) => {
        suppressFocusPreview = true;
        try {
          popover.hidePopover();
          if (restoreFocus && isCurrent() && trigger.isConnected) {
            trigger.focus({ preventScroll: true });
          }
        } finally {
          queueMicrotask(() => { suppressFocusPreview = false; });
        }
      };
      popover.setAttribute("role", "dialog");
      popover.setAttribute("aria-modal", "false");
      popover.setAttribute("aria-label", "Scripture preview for " + segment.text);
      const title = node("strong", "lexicon-scripture-popover-title",
        segment.text + " · " + (editionLabel || translationId.toUpperCase()));
      const close = node("button", "lexicon-scripture-popover-close", "Close");
      close.type = "button";
      close.setAttribute("aria-label", "Close Scripture preview");
      const header = node("div", "lexicon-scripture-popover-header");
      header.append(title, close);
      const status = node("div", "lexicon-scripture-popover-status", "Loading exact Scripture…");
      status.setAttribute("role", "status");
      const hint = node("p", "lexicon-scripture-popover-hint",
        "Preview only. Your Reader location has not changed.");
      popover.append(header, status, hint);
      let navigate;
      if (typeof onOpenReader === "function") {
        navigate = node("button", "lexicon-scripture-open-reader",
          "Read " + segment.text + " in Reader");
        navigate.type = "button";
        navigate.disabled = true;
        navigate.setAttribute("aria-label", "Go to " + segment.text + " in Reader");
        navigate.addEventListener("click", () => {
          if (navigate.disabled || !isCurrent()) return;
          dismissPreview();
          void Promise.resolve().then(() => onOpenReader(segment.reference))
            .catch(() => {});
        });
        popover.append(navigate);
      }
      document.body.append(popover);
      active = popover;
      let generation = 1;
      const lifetime = new AbortController();
      close.addEventListener("click", () => {
        dismissPreview({ restoreFocus: true });
      });
      popover.addEventListener("toggle", () => {
        const opened = popover.matches(":popover-open");
        trigger.setAttribute("aria-expanded", String(opened));
        if (!opened) {
          generation += 1;
          lifetime.abort();
          if (active === popover) active = null;
          popover.remove();
        }
      });
      popover.showPopover();
      placePopover(popover, trigger);
      document.addEventListener("scroll", event => {
        if (!popover.matches(":popover-open")) return;
        if (!isCurrent()) { popover.hidePopover(); return; }
        if (event.target !== popover && !popover.contains(event.target)) {
          placePopover(popover, trigger);
        }
      }, { capture: true, signal: lifetime.signal });
      window.addEventListener("resize", () => {
        if (popover.matches(":popover-open")) placePopover(popover, trigger);
      }, { signal: lifetime.signal });
      window.addEventListener("hashchange", () => {
        if (popover.matches(":popover-open")) popover.hidePopover();
      }, { signal: lifetime.signal });
      document.addEventListener("detail:updated", () => {
        if (!isCurrent() && popover.matches(":popover-open")) popover.hidePopover();
      }, { signal: lifetime.signal });
      const run = generation;
      void Promise.resolve().then(() => resolvePassage(translationId, segment.reference))
        .then(result => {
          if (run !== generation || !popover.matches(":popover-open")) return;
          if (!isCurrent()) { popover.hidePopover(); return; }
          status.replaceChildren();
          const expected = segment.reference;
          const verses = result?.verses || [];
          const first = verses[0], last = verses[verses.length - 1];
          const endChapter = expected.chapter_end ?? expected.chapter;
          const valid = result?.status === "available" &&
            result.translation_id === translationId && verses.length > 0 &&
            first?.chapter === expected.chapter && first?.verse === expected.verse_start &&
            last?.chapter === endChapter && last?.verse === expected.verse_end &&
            (endChapter !== expected.chapter ||
              verses.length === expected.verse_end - expected.verse_start + 1) &&
            verses.every((verse, i) => typeof verse.text === "string" && verse.text.trim() &&
              Number.isSafeInteger(verse.chapter) && Number.isSafeInteger(verse.verse) &&
              (i === 0 || verse.chapter > verses[i - 1].chapter ||
                (verse.chapter === verses[i - 1].chapter && verse.verse === verses[i - 1].verse + 1)));
          if (!valid) {
            status.textContent = result?.message ||
              "This complete passage is unavailable in the selected edition.";
            return;
          }
          if (navigate) navigate.disabled = false;
          for (const verse of verses) {
            status.append(node("p", "lexicon-scripture-popover-verse",
              verse.chapter + ":" + verse.verse + " " + verse.text));
          }
          placePopover(popover, trigger);
        }).catch(() => {
          if (run !== generation || !popover.matches(":popover-open")) return;
          if (!isCurrent()) { popover.hidePopover(); return; }
          status.textContent = "Scripture could not be loaded. Reopen the preview to retry.";
        });
    };
    trigger.addEventListener("pointerenter", event => {
      if (event.pointerType === "mouse") showPreview();
    });
    trigger.addEventListener("focus", event => {
      // A tap opens on click. Showing the top layer during the preceding
      // touch focus can retarget that same tap and immediately dismiss it.
      const fromTouch = event.sourceCapabilities?.firesTouchEvents ??
        (window.matchMedia("(pointer: coarse)").matches && !trigger.matches(":focus-visible"));
      if (!suppressFocusPreview && !fromTouch) showPreview();
    });
    trigger.addEventListener("click", showPreview);
    parent.append(trigger);
  }
  return linked;
}
