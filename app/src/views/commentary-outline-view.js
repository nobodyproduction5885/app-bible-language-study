import { fetchCommentaryAggregate, fetchCommentarySource } from "../data-service.js";
import { createDetailList, currentDetailIntent, isDetailIntentCurrent, setDetail, setDetailMessage } from "../dom.js";
import { capabilityMessage } from "../capabilities.js";
import { makeInternalLinksNavigable } from "../references.js";
import { createStudyEmptyState } from "../study-empty-state.js";
import { setSanitizedCommentaryHtml } from "../sanitize-commentary.js";
import { createVerseContextTabs } from "./verse-context-tabs.js";
import { attachCommentaryScripture } from "./commentary-scripture-view.js";
import { DETAIL_VIEW_IDS } from "../ui-contracts.js";

export function createCommentaryOutlineViews(ctx) {
  async function loadCommentaryAggregate(bookId) {
    if (bookId === ctx.state.bookId && ctx.state.commentary) return ctx.state.commentary;
    const aggregate = await fetchCommentaryAggregate(bookId);
    // The optional data loader returns null on failure, not an empty index.
    if (!aggregate) throw new Error("Commentary index could not be loaded.");
    // An old request may populate its own cache, never a different Reader book.
    if (bookId === ctx.state.bookId) ctx.state.commentary = aggregate;
    return aggregate;
  }

  async function resolveCommentaryEntry(entry, bookId, chapter) {
    if (entry.commentary_html) return entry;
    const sourceRef = entry.source_ref;
    if (!sourceRef || !entry.source_id) return entry;

    const sourceBook = sourceRef.book_id || bookId;
    const source = await fetchCommentarySource(entry.source_id, sourceBook);
    if (!source) throw new Error("Commentary source could not be loaded.");
    const sourceChapter = String(sourceRef.source_chapter || sourceRef.chapter || chapter);
    const sourceVerse = String(sourceRef.verse || 1);
    const index = Number(sourceRef.entry_index || 0);
    const sourceEntry = source?.chapters?.[sourceChapter]?.[sourceVerse]?.[index];
    return sourceEntry ? { ...entry, ...sourceEntry } : entry;
  }

  async function showCommentary(reference, verse, options = {}) {
    const { navigationGeneration, translationId, bookId, chapter } = ctx.state;
    const viewOptions = { ...options, viewId: DETAIL_VIEW_IDS.commentary };
    if (!ctx.canUseCapability?.("commentary")) {
      setDetailMessage("Commentary", capabilityMessage(ctx.getCapabilityState?.("commentary")), viewOptions);
      return;
    }
    const sameReader = () => navigationGeneration === ctx.state.navigationGeneration &&
      translationId === ctx.state.translationId && bookId === ctx.state.bookId && chapter === ctx.state.chapter;
    const loading = document.createElement("div");
    loading.className = "commentary-loading";
    loading.dataset.detailRestore = "commentary-loading";
    loading.dataset.status = "loading";
    loading.setAttribute("aria-busy", "true");
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.textContent = "Loading commentary...";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "mini-button ui-action-control";
    retry.textContent = "Retry commentary";
    retry.hidden = true;
    loading.append(status, retry);
    let cancelled = false;
    function stopLoading(message) {
      cancelled = true;
      loading.dataset.status = "unavailable";
      loading.removeAttribute("aria-busy");
      status.textContent = sameReader() ? message : "This commentary belongs to an earlier Reader location or translation. Open Commentary from the current passage.";
      retry.hidden = false;
      retry.disabled = !sameReader();
    }
    loading.addEventListener("detail:restore", () => {
      // Even a request that settled while detached must not restore a permanent
      // loading screen or resume its old detail intent. Retry is always explicit.
      if (loading.dataset.status === "loading") stopLoading("Commentary loading was cancelled. Choose Retry commentary to load this passage.");
      else if (!sameReader()) stopLoading("");
    });
    retry.addEventListener("click", () => {
      if (!loading.isConnected || retry.disabled) return;
      if (!sameReader()) { stopLoading(""); return; }
      retry.disabled = true;
      void showCommentary(reference, verse, { ...viewOptions, history: "replace", forceHistory: false, detailIntent: currentDetailIntent() });
    });
    const detailIntent = setDetail("Commentary", loading, viewOptions);
    if (detailIntent === null) return;
    const current = () => !cancelled && isDetailIntentCurrent(detailIntent) && sameReader();
    // Completion and retry replace their own loading entry, not Study history.
    const detailOptions = { ...viewOptions, detailIntent, history: "replace", forceHistory: false };
    try {
      const aggregate = await loadCommentaryAggregate(bookId);
      if (!current()) return;
      const entries = aggregate?.chapters?.[chapter]?.[verse] || [];
      if (!entries.length) {
        const empty = document.createElement("div");
        const heading = document.createElement("h3");
        heading.textContent = reference;
        const message = document.createElement("p");
        message.textContent = `No commentary entries found for ${reference}.`;
        empty.append(
          heading,
          createVerseContextTabs(ctx, reference, verse, DETAIL_VIEW_IDS.commentary, ctx.getActiveWordContext?.(verse)),
          message,
        );
        setDetail("Commentary", empty, detailOptions);
        return;
      }

      const wrap = document.createElement("div");
      wrap.className = "commentary-panel";
      const heading = document.createElement("h3");
      heading.textContent = reference;
      wrap.append(
        heading,
        createVerseContextTabs(ctx, reference, verse, DETAIL_VIEW_IDS.commentary, ctx.getActiveWordContext?.(verse)),
      );
      const rendered = [];
      for (const entry of entries.slice(0, 8)) {
        const resolved = await resolveCommentaryEntry(entry, bookId, chapter);
        if (!current()) return;
        const article = document.createElement("article");
        article.className = "commentary-entry";
        const title = document.createElement("h4");
        title.textContent = entry.source_name || entry.source_id || "Commentary";
        const body = document.createElement("div");
        body.className = "commentary-body";
        setSanitizedCommentaryHtml(body, resolved.commentary_html || "No commentary body found.");
        makeInternalLinksNavigable(body, ctx.findBook, ctx.goToLocation);
        article.append(title, body);
        wrap.append(article);
        rendered.push({ article, body });
      }

      const acceptedIntent = setDetail("Commentary", wrap, detailOptions);
      if (acceptedIntent !== null && ctx.readerCitationUI) {
        for (const { article, body } of rendered) attachCommentaryScripture(article, body, ctx);
      }
    } catch {
      if (current()) stopLoading("Commentary could not be loaded. Choose Retry commentary to try again.");
    }
  }

  function showOutline(options = {}) {
    const viewOptions = { ...options, viewId: DETAIL_VIEW_IDS.outline };
    if (!ctx.canUseCapability?.("outlines")) {
      setDetail(
        "Outline",
        createStudyEmptyState(ctx, "outlines", {
          capabilityIds: ["outlines"],
        }),
        viewOptions,
      );
      return;
    }
    const wrap = document.createElement("div");
    const heading = document.createElement("h3");
    heading.textContent = `${ctx.state.verseBook?.book?.name || ctx.state.bookId} Outline`;
    wrap.append(heading);

    const items = ctx.state.outline?.items || [];
    if (!items.length) {
      const empty = document.createElement("p");
      empty.textContent = "No outline found for this book.";
      wrap.append(empty);
      setDetail("Outline", wrap, viewOptions);
      return;
    }

    wrap.append(
      createDetailList(items, (li, item) => {
        li.className = `outline-level-${item.level || 1}`;
        const label = document.createElement("div");
        label.className = "reference-label";
        label.textContent = [item.marker, item.title].filter(Boolean).join(" ");
        const ref = item.reference;
        if (ref) {
          const line = document.createElement("div");
          line.append(
            ctx.createReferenceButton(
              ref.label || `${ref.start_chapter}:${ref.start_verse}`,
              {
                book_id: ref.book_id || ctx.state.bookId,
                chapter: ref.start_chapter,
                verse_start: ref.start_verse,
              },
              {
                preserveDetailView: DETAIL_VIEW_IDS.outline,
                revealReaderOnDrawer: true,
              },
            ),
          );
          li.append(label, line);
        } else {
          li.append(label);
        }
      }),
    );
    setDetail("Outline", wrap, viewOptions);
  }

  return { showCommentary, showOutline };
}
