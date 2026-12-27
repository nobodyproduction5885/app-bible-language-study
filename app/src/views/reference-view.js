import { fetchVerseBook, resolveCrossReferencePassage } from "../data-service.js";
import { createDetailList, setDetail, setDetailMessage } from "../dom.js";
import { createVerseContextTabs } from "./verse-context-tabs.js";
import { DETAIL_SCROLL_POLICIES, DETAIL_VIEW_IDS, uiActionContract } from "../ui-contracts.js";
import { attachFootnoteScripture } from "../footnote-scripture.js";
import { captureScriptureSurface } from "./scripture-citation-surface.js";

export function createReferenceViews(ctx) {
  function appendPassageText(container, text) {
    container.replaceChildren();
    const raw = String(text || "");
    const matches = [...raw.matchAll(/(?:^|\s)(\d{1,3})\.\s+/g)];
    if (!matches.length) {
      container.textContent = raw;
      return;
    }

    let cursor = 0;
    matches.forEach((match, index) => {
      const markerStart = match.index || 0;
      const textStart = markerStart + match[0].length;
      const nextStart = matches[index + 1]?.index ?? raw.length;
      const prefix = raw.slice(cursor, markerStart);
      if (prefix) container.append(document.createTextNode(prefix));
      const marker = document.createElement("sub");
      marker.className = "passage-verse-number";
      marker.textContent = match[1];
      container.append(marker, document.createTextNode(raw.slice(textStart, nextStart).trimStart()));
      if (index < matches.length - 1) container.append(document.createTextNode(" "));
      cursor = nextStart;
    });
    if (cursor < raw.length) container.append(document.createTextNode(raw.slice(cursor)));
  }

  function appendPassageVerses(container, passage) {
    if (!passage?.verses?.length) {
      appendPassageText(container, passage?.text || "");
      return;
    }
    container.replaceChildren();
    passage.verses.forEach((item, index) => {
      const marker = document.createElement("sub");
      marker.className = "passage-verse-number";
      marker.textContent = item.verse;
      container.append(marker, document.createTextNode(item.text || ""));
      if (index < passage.verses.length - 1) container.append(document.createTextNode(" "));
    });
  }

  function showFootnote(note, reference, options = {}) {
    const wrap = document.createElement("div");
    wrap.className = "footnote-detail";
    const heading = document.createElement("h3");
    heading.textContent = reference;
    const marker = document.createElement("div");
    marker.className = "footnote-detail-marker";
    marker.textContent = `Footnote ${note.marker}`;
    const body = document.createElement("p");
    body.textContent = note.text;
    wrap.append(heading, marker, body);
    const intent = setDetail("Footnote", wrap, {
      forceHistory: true,
      ...options,
      viewId: DETAIL_VIEW_IDS.footnote,
    });
    if (intent !== null) attachFootnoteScripture(wrap, note, ctx);
  }

  async function showParallelVerse(reference, verse, verseText, options = {}) {
    const { translationId, bookId, chapter } = ctx.state;
    const translationsAction = uiActionContract("translations");
    const detailIntent = setDetailMessage(translationsAction.label, "Loading translations...", {
      forceHistory: true,
      ...options,
      scrollPolicy: options.scrollPolicy || DETAIL_SCROLL_POLICIES.reset,
      viewId: DETAIL_VIEW_IDS.parallel,
    });
    if (detailIntent === null) return;
    const detailOptions = { ...options, detailIntent };
    const wrap = document.createElement("div");
    wrap.className = "parallel-panel";
    const heading = document.createElement("h3");
    heading.textContent = reference;
    const tabs = createVerseContextTabs(
      ctx,
      reference,
      verse,
      DETAIL_VIEW_IDS.parallel,
      ctx.getActiveWordContext?.(verse),
    );
    const list = document.createElement("div");
    list.className = "parallel-list";
    list.textContent = "Loading translations...";
    wrap.append(heading, tabs, list);
    const renderedIntent = setDetail(translationsAction.label, wrap, {
      ...detailOptions,
      forceHistory: false,
      history: "replace",
      scrollPolicy: DETAIL_SCROLL_POLICIES.preserve,
      verse,
      viewId: DETAIL_VIEW_IDS.parallel,
    });
    if (renderedIntent === null) return;
    const surface = captureScriptureSurface(ctx, wrap);
    let pending = true;
    wrap.dataset.detailRestore = "true";
    wrap.addEventListener("detail:restore", () => {
      if (pending) { pending = false; list.textContent = "Translation loading was cancelled. Reopen Translations to load this passage."; }
    });

    const rows = await Promise.all(
      (ctx.state.manifest?.translations || []).map(async (translation) => {
        try {
          const book = await fetchVerseBook(translation.id, bookId);
          const text = book?.chapters?.[chapter]?.[verse];
          return { translation, text, book };
        } catch {
          return { translation, text: null, book: null };
        }
      }),
    );

    if (!pending || !surface.isPendingCurrent()) return;
    pending = false;
    list.replaceChildren();
    const currentTranslationId = translationId;
    rows
      .filter(row => row.text || ctx.readerCitationUI)
      .sort((left, right) => {
        const leftCurrent = left.translation.id === currentTranslationId;
        const rightCurrent = right.translation.id === currentTranslationId;
        if (leftCurrent === rightCurrent) return 0;
        return leftCurrent ? -1 : 1;
      })
      .forEach(({ translation, text, book }) => {
        const isCurrent = translation.id === currentTranslationId;
        const row = document.createElement("div");
        row.className = isCurrent ? "parallel-verse active" : "parallel-verse";
        const top = document.createElement("div");
        top.className = "parallel-verse-top";
        const label = document.createElement(isCurrent ? "span" : "button");
        label.className = isCurrent ? "reference-label" : "link-button";
        label.textContent = `${translation.code || translation.id.toUpperCase()} - ${translation.name || translation.id}`;
        if (!isCurrent) {
          label.type = "button";
          label.addEventListener("click", () =>
            void ctx.goToRoute({
              translationId: translation.id,
              bookId,
              chapter,
              verse,
            }),
          );
        }
        const marker = document.createElement("span");
        marker.className = "reference-meta";
        marker.textContent = isCurrent ? "Current" : "Open";
        top.append(label, marker);
        const body = document.createElement("div");
        body.className = "parallel-verse-text";
        body.textContent = text || "This verse is unavailable in this translation's packaged data.";
        row.append(top, body);
        if (ctx.readerCitationUI) row.append(ctx.readerCitationUI.passageAction({ translationId: translation.id,
          reference: { book_id: bookId, chapter, verse_start: verse }, verses: text ? [{ verse, text }] : [],
          verseBook: book, surface: "parallel", isCurrent: surface.isCurrent }));
        list.append(row);
      });

    if (!list.children.length) {
      const empty = document.createElement("p");
      empty.textContent = "No translation text found for this verse.";
      list.append(empty);
    }
  }

  function showCrossrefs(reference, record, options = {}) {
    const translationId = ctx.state.translationId;
    const wrap = document.createElement("div");
    wrap.className = "crossref-panel";
    const heading = document.createElement("h3");
    heading.textContent = reference;
    wrap.append(heading);
    if (options.verse) {
      wrap.append(
        createVerseContextTabs(
          ctx,
          reference,
          options.verse,
          DETAIL_VIEW_IDS.references,
          ctx.getActiveWordContext?.(options.verse),
        ),
      );
    }

    const detailIntent = setDetail("Cross References", wrap, { forceHistory: true, ...options, viewId: DETAIL_VIEW_IDS.references });
    if (detailIntent === null) return;
    const surface = captureScriptureSurface(ctx, wrap);
    const refs = [...(record.cross_references || []), ...(record.treasury || [])];
    if (!refs.length) {
      const empty = document.createElement("p");
      empty.textContent = "No cross references found for this verse.";
      wrap.append(empty);
      return;
    }

    wrap.append(
      createDetailList(refs.slice(0, 80), (li, item) => {
        li.className = "crossref-item";
        const label = document.createElement("div");
        label.className = "reference-label";
        const sourceLabel = item.label || `${item.book_id} ${item.chapter}:${item.verse_start}`;
        const compoundLabel = /[,;]\s*\d/u.test(sourceLabel);
        const openReference = ctx.createReferenceButton(sourceLabel, item);
        if (compoundLabel) {
          openReference.title = "Opens only the first structured reference; other verses named in the label are not verified.";
          openReference.setAttribute("aria-label", `${sourceLabel} — open first structured reference only`);
        }
        label.append(openReference);
        const meta = document.createElement("div");
        meta.className = "reference-meta";
        meta.textContent = (item.source === "treasury" ? "Treasury" : "Cross reference")
          + (compoundLabel ? " · Additional verse labels not yet mapped" : "");
        const body = document.createElement("div");
        body.className = "reference-passage";
        body.textContent = "Loading passage in the selected translation...";
        let pending = true;
        li.dataset.detailRestore = "true";
        li.addEventListener("detail:restore", () => {
          if (pending) { pending = false; body.textContent = "Passage loading was cancelled. Reopen Cross References to load it."; }
        });
        const cite = passage => {
          if (ctx.readerCitationUI) li.append(ctx.readerCitationUI.passageAction({
            translationId: passage?.translation_id || translationId, reference: item, verses: passage?.verses,
            verseBook: passage?.book, surface: "crossrefs", isCurrent: surface.isCurrent,
          }));
        };
        resolveCrossReferencePassage(translationId, item)
          .then((passage) => {
            if (!pending || !surface.isPendingCurrent()) return;
            pending = false;
            if (passage?.status !== "available") {
              body.textContent = passage?.message || "Referenced passage is unavailable in the selected translation.";
              cite(null);
              return;
            }
            appendPassageVerses(body, passage);
            meta.textContent = `${meta.textContent} - ${passage.translation_code}`;
            cite(passage);
          })
          .catch(() => {
            if (!pending || !surface.isPendingCurrent()) return;
            pending = false;
            body.textContent = "Referenced passage could not be loaded in the selected translation.";
            cite(null);
          });
        li.append(label, meta, body);
      }),
    );
  }

  return { showCrossrefs, showFootnote, showParallelVerse };
}
