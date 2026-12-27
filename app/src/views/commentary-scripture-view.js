import { extractScriptureReferences } from "../references.js";
import { fetchVerseBook, resolveScripturePassage } from "../data-service.js";
import { captureScriptureSurface } from "./scripture-citation-surface.js";

// Commentary supplies explicit reference locators, never the captured quotation.
// Reuse the existing Scripture disclosure styles and the one Lab citation UI.
export function attachCommentaryScripture(article, body, ctx) {
  if (!ctx.readerCitationUI || !article.isConnected) return;
  const entries = extractScriptureReferences(body.innerText || body.textContent, ctx.state.manifest?.books);
  if (!entries.length) return;
  const { translationId } = ctx.state;
  const translation = ctx.state.manifest?.translations?.find(item => item.id === translationId);
  const surface = captureScriptureSurface(ctx, article);
  const section = document.createElement("section");
  section.className = "footnote-scripture commentary-scripture";
  section.setAttribute("aria-label", "Commentary scripture references");
  const heading = document.createElement("h5");
  heading.textContent = "Referenced scripture";
  const version = document.createElement("p");
  version.className = "footnote-scripture-version";
  version.textContent = `${translation?.code || translationId.toUpperCase()} · Reader translation · Not commentary text`;
  section.append(heading, version);
  article.append(section);

  for (const entry of entries) {
    const details = document.createElement("details");
    details.className = "footnote-scripture-entry footnote-scripture-expanded commentary-scripture-entry";
    details.dataset.scriptureReference = JSON.stringify(entry.reference);
    details.dataset.status = "idle";
    details.dataset.detailRestore = "commentary-scripture";
    const summary = document.createElement("summary");
    summary.textContent = entry.label + (entry.unsupported ? " · unsupported reference format" : "");
    const status = document.createElement("p");
    status.className = "footnote-scripture-status";
    status.setAttribute("role", "status");
    details.append(summary, status);
    section.append(details);
    let generation = 0, pending = false, complete = false;
    let passage = null, tools = null, retry = null;

    function clearResult() {
      if (retry === document.activeElement) summary.focus({ preventScroll: true });
      passage?.remove(); tools?.remove(); retry?.remove();
      passage = tools = retry = null;
    }
    function unavailable(message, retryable = false) {
      details.dataset.status = "unavailable";
      status.textContent = message;
      if (retryable && !retry) {
        retry = document.createElement("button");
        retry.type = "button";
        retry.className = "footnote-scripture-refresh";
        retry.textContent = "Retry scripture";
        retry.addEventListener("click", () => void hydrate());
        details.append(retry);
      }
    }
    function cancelPending() {
      // A detached request can settle before history restoration. Its stale
      // loading label still needs cancellation even after finally ran.
      if (!pending && details.dataset.status !== "loading") return;
      generation += 1; pending = false;
      clearResult();
      unavailable("Scripture loading was cancelled. Reopen this reference or choose Retry scripture.", true);
    }
    async function hydrate() {
      if (!details.open || pending || complete) return;
      clearResult();
      if (!surface.isCurrent()) {
        unavailable("This commentary belongs to an earlier Reader location or translation. Reopen Commentary to cite its current references.");
        return;
      }
      if (entry.unsupported) {
        unavailable("This reference format is not supported. An abbreviated list or malformed range is never shortened to its first verse.");
        return;
      }
      if (entry.reference.chapter_end !== entry.reference.chapter) {
        unavailable("Cross-chapter citation ranges are not supported yet. No partial passage was substituted.");
        return;
      }
      if (!translation) {
        unavailable("The selected translation is unavailable. No other version was substituted.");
        return;
      }
      // A new explicit expansion/retry gets a new pending lifetime. Restored
      // completed passages keep their exact capture, but old promises cannot.
      const lifetime = captureScriptureSurface(ctx, details), ticket = ++generation;
      const current = () => ticket === generation && details.open && surface.isCurrent() && lifetime.isPendingCurrent();
      const acceptsResult = () => {
        if (current()) return true;
        // A locked pane can remain connected after its Reader source changes.
        // Show cancellation there without touching a newer request or view.
        if (ticket === generation && details.isConnected) cancelPending();
        return false;
      };
      pending = true; details.dataset.status = "loading"; status.textContent = "Loading scripture…";
      try {
        const result = await resolveScripturePassage(translationId, entry.reference);
        if (!acceptsResult()) return;
        if (result.status !== "available") {
          unavailable(result.message, result.status === "error" || result.status === "unavailable");
          return;
        }
        const book = await fetchVerseBook(translationId, entry.reference.book_id);
        if (!acceptsResult()) return;
        // The shared action re-verifies exact ordered verse bytes, canonical
        // target and matching translation/edition/feature-pack revision.
        tools = ctx.readerCitationUI.passageAction({ translationId, reference: entry.reference,
          verses: result.verses, verseBook: book, surface: "commentary",
          isCurrent: () => details.open && surface.isCurrent(),
        });
        passage = document.createElement("div");
        passage.className = "footnote-scripture-passage";
        passage.tabIndex = 0;
        passage.setAttribute("role", "region");
        passage.setAttribute("aria-label", `${entry.label}, ${result.translation_code}`);
        for (const verse of result.verses) {
          const line = document.createElement("p");
          const number = document.createElement("span");
          number.className = "footnote-scripture-number";
          number.textContent = `${verse.chapter}:${verse.verse} `;
          const text = document.createElement("bdi");
          text.dir = "auto"; text.textContent = verse.text;
          line.append(number, text); passage.append(line);
        }
        details.append(passage, tools);
        status.textContent = `${result.translation_code} · ${result.verses.length} ${result.verses.length === 1 ? "verse" : "verses"}`;
        details.dataset.status = "available"; complete = true;
      } catch {
        if (acceptsResult()) unavailable("Scripture could not be loaded. Retry scripture to try again.", true);
      } finally {
        if (ticket === generation) pending = false;
      }
    }
    details.addEventListener("toggle", () => {
      if (details.open) void hydrate(); else cancelPending();
    });
    details.addEventListener("detail:restore", event => {
      if (event.target === details) cancelPending();
    });
  }
}
