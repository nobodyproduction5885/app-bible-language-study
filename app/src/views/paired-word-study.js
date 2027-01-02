import { phrases, studySource } from "../paired-words.js";
import { renderSummary } from "./word-summary.js";
import { els, isDetailHoverLocked, resetDetail, setDetail } from "../dom.js";
import { activeWriteupReaderSelection } from "../writeup-reader-selection.js";

function node(tag, css, text) {
  const el = document.createElement(tag);
  el.className = css;
  el.textContent = text;
  return el;
}

export function createWordStudy(ctx) {
  const committed = new WeakMap();
  let preview = null;
  let locked = null;
  let marked = [];

  function highlight() {
    for (const span of marked) span.classList.remove("sc-selected", "sc-match", "sc-alternative");
    marked = [];
    if (!locked || ctx.state.bookId !== locked.bookId || Number(ctx.state.chapter) !== locked.chapter) return;
    const row = els.content.querySelector('.verse-row[data-verse="' + locked.verse + '"]');
    for (const span of row?.querySelectorAll(".sc-word") || []) {
      if (span.dataset.strongCode !== locked.code) continue;
      const line = locked.lines.find(item => item.tid === span.dataset.translation);
      const link = line?.links.find(item => item.token === Number(span.dataset.tokenIndex));
      if (!link?.css) continue;
      span.classList.add(link.css);
      marked.push(span);
    }
  }

  // History can restore the original panel node. Its citation and highlight
  // belong to that selection, even after opening a different study tool.
  els.detailPane.addEventListener("detail:updated", () => {
    const panel = els.detail.firstElementChild;
    const selected = isDetailHoverLocked() ? committed.get(panel) : null;
    if (selected !== locked) {
      locked = selected;
      highlight();
    }
    if (preview !== panel) preview = null;
  });

  function cite(source, invoker) {
    const { bookId, chapter, verse, translationId, word, start, end, code, ref } = source;
    const wordCitation = Object.freeze({ bookId, chapter, verse, translationId, word, start, end, code, ref });
    ctx.detailViews.showPassageWriteups({ selectedId: "new", wordCitation, invoker });
  }

  function display(source, lock) {
    const panel = node("section", "ws-panel", "");
    const label = source.translationId.toUpperCase() + " · " + source.ref;
    panel.append(node("p", "ws-ref", label), node("h3", "ws-word", source.word));
    if (source.code) {
      const language = node("p", "ws-code", source.code);
      const lemma = node("div", "ws-lemma", "");
      const definition = node("p", "ws-definition", "Looking up word…");
      panel.append(lemma, language, definition);
      const peer = source.lines.find(line => line.tid !== source.translationId);
      if (peer) {
        const words = phrases(peer, "sc-match");
        if (words.length) panel.append(node("p", "ws-pair", peer.tid.toUpperCase() + " · " + words.join(" / ")));
        if (source.explanation) panel.append(node("p", "ws-explanation", source.explanation));
      }
      if (lock) {
        committed.set(panel, source);
        const button = node("button", "mini-button primary-action ws-cite", "Cite in a note");
        button.type = "button";
        button.addEventListener("click", () => { if (source === locked) cite(source, button); });
        panel.querySelector(".ws-ref").append(button);
      }
      renderSummary(ctx, source, panel, { language, lemma, definition, lock });
    } else {
      panel.append(node("p", "ws-unavailable", "No Strong’s number is linked to this wording."));
    }
    preview = lock ? null : panel;
    setDetail("Word Study", panel, { viewId: "strongs", lock, transient: !lock,
      history: lock ? "push" : "replace", reveal: false, scrollPolicy: "reset" });
  }

  function follow(event) {
    const span = event.target.closest?.(".sc-word, .sc-unlinked");
    if (!span || event.buttons || event.pointerType === "touch" || isDetailHoverLocked() ||
        activeWriteupReaderSelection() || document.querySelector("dialog[open]") ||
        !window.getSelection()?.isCollapsed || preview?.wordSpan === span) return;
    const row = span.closest(".verse-row");
    if (!row) return;
    const source = studySource(ctx.state, { translationId: span.dataset.translation,
      verse: row.dataset.verse, index: span.dataset.tokenIndex, code: span.dataset.strongCode,
      start: Number(span.dataset.verseCharStart), word: span.textContent.trim() });
    display(source, false);
    if (preview) preview.wordSpan = span;
  }
  els.content.addEventListener("pointerover", follow);
  els.content.addEventListener("focusin", follow);
  // The global desktop Escape handler also resets other study tools.
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented && (locked || preview) &&
        window.matchMedia("(max-width: 768px)").matches && !document.querySelector("dialog[open]")) {
      resetDetail();
    }
  });

  return {
    select(source) {
      els.content.querySelectorAll(".sc-hit").forEach(span => span.classList.remove("sc-hit"));
      display(source, true);
    },
    cite, highlight,
    release() {
      if (locked || preview) resetDetail();
    },
  };
}
