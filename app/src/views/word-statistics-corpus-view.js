import { DATA_ROOT } from "../config.js";
import { fetchJson, fetchVerseBook } from "../data-service.js";
import { REVIEWED_CORPUS, reviewedCorpusEdition } from "../word-statistics-corpus-catalog.js";
import { loadReviewedCorpusFrequency, reconcileCorpusBookOccurrences } from "../word-statistics-corpus-runtime.js";

// An opt-in, source-native frequency disclosure inside existing Language Study.
// The large corpus file is loaded only when opened; verse texts only on a
// specific book selection. Nothing is persisted or inferred across editions.
function node(tag, content = null, className = "") {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== null) element.textContent = content;
  return element;
}
function readable(value) {
  return Number(value).toLocaleString("en-US");
}

export function createStudyCorpusFrequencyDisclosure(ctx, {
  results, origin, stillCurrent, inventory,
}) {
  const choices = results.filter(({ source }) => {
    const pin = reviewedCorpusEdition(source.id);
    return pin && source.status === "available" && source.source_revision === pin.source_revision;
  });
  if (!choices.length) return null;

  const details = node("details", null, "word-corpus-disclosure");
  details.append(node("summary", "Across-book frequency · reviewed editions"));
  const body = node("div", null, "word-corpus-content");
  body.append(node("p",
    "Search one exact written word across an edition's stored Bible/OT/NT books. " +
    "Case, accents and Hebrew pointing are preserved. Source texts and lemmas " +
    "are not combined across editions. Original-script references remain source-native.",
    "word-frequency-note"));
  const form = node("form", null, "word-corpus-controls");
  const editionLabel = node("label", "Corpus edition");
  const edition = node("select", null, "word-corpus-edition");
  edition.setAttribute("aria-label", "Corpus frequency edition");
  for (const { source } of choices) {
    const pin = reviewedCorpusEdition(source.id);
    const option = node("option", source.name + " · " +
      (pin.id === "bsb" ? "Bible" : pin.id === "wlc" ? "Hebrew-script OT" : "Greek NT"));
    option.value = source.id;
    edition.append(option);
  }
  editionLabel.append(edition);
  const searchLabel = node("label", "Exact source word");
  const input = node("input", null, "word-corpus-word");
  input.type = "search";
  input.autocomplete = "off";
  input.maxLength = 128;
  input.setAttribute("aria-label", "Exact corpus word");
  searchLabel.append(input);
  const submit = node("button", "Find across books", "mini-button");
  submit.type = "submit";
  form.append(editionLabel, searchLabel, submit);
  body.append(form);

  const totals = node("p", "", "word-corpus-summary");
  totals.setAttribute("role", "status");
  const ranking = node("div", null, "word-corpus-ranked");
  const output = node("div", null, "word-corpus-results");
  output.setAttribute("aria-live", "polite");
  body.append(totals, ranking, output);
  details.append(body);

  const loaded = new Map();
  let selectionVersion = 0;
  const current = () => details.isConnected && stillCurrent();
  const choice = () => choices.find(({ source }) => source.id === edition.value);
  const bookTitle = (id) => origin.manifest?.books?.find((item) => item.id === id)?.name || id;
  const errorCopy = "Corpus frequency unavailable. Review exact edition, source pack and locally bundled data.";
  async function getCurrent(version) {
    if (!current() || selectionVersion !== version) return null;
    const item = choice();
    if (!item) return null;
    if (!loaded.has(item.source.id)) {
      loaded.set(item.source.id, loadReviewedCorpusFrequency({
        source: item.source, manifest: origin.manifest,
        inventory, fetchJson, dataRoot: DATA_ROOT, cryptoObject: globalThis.crypto,
      }).catch((error) => {
        loaded.delete(item.source.id);
        throw error;
      }));
    }
    const result = await loaded.get(item.source.id);
    return current() && selectionVersion === version ? result : null;
  }
  function showMessage(message) {
    output.replaceChildren(node("p", message, "word-frequency-note"));
  }
  function renderRanking(loadedCorpus) {
    const data = loadedCorpus.pack, pin = reviewedCorpusEdition(loadedCorpus.source.id);
    const label = pin.id === "bsb" ? "BSB packaged Bible"
      : pin.id === "wlc" ? "WLC Hebrew-script OT (includes Aramaic)"
      : "Nestle 1904 Greek NT";
    totals.textContent = data.status === "complete"
      ? label + " · " + readable(data.word_occurrences) + " word occurrences; " +
        readable(data.unique_surface_forms) + " distinct exact forms."
      : label + " · complete corpus total unavailable (" + data.unavailable_records +
        " source records); at least " + readable(data.counted_word_occurrences) +
        " counted occurrences and " + readable(data.counted_unique_surface_forms) +
        " observed exact forms.";
    ranking.replaceChildren(node("p",
      "Most repeated exact spellings · " + data.normalization_profile +
      " · declared source pack SHA-256 " + data.source.source_revision.slice(7, 19) + "…",
      "word-frequency-note"));
    const candidates = node("div", null, "word-frequency-form-buttons");
    const ranked = loadedCorpus.rank({ limit: 12 });
    for (const form of ranked.forms) {
      const button = node("button", form.surface + " · " + readable(form.known_occurrences),
        "mini-button word-frequency-form");
      button.type = "button";
      if (loadedCorpus.source.counting_profile.includes("hebrew")) {
        button.lang = "he"; button.dir = "rtl";
      } else if (loadedCorpus.source.counting_profile.includes("greek")) {
        button.lang = "grc";
      }
      button.addEventListener("click", () => {
        if (!current()) return;
        input.value = form.surface;
        void renderMatches(0, selectionVersion);
      });
      candidates.append(button);
    }
    ranking.append(candidates);
  }
  function sourceSnippet(book, row) {
    const text = book?.chapters?.[row.chapter]?.[row.verse];
    if (typeof text !== "string" || text.slice(row.start, row.end) !== row.surface) {
      return node("span", "Source text unavailable");
    }
    const snippet = node("span", null, "word-frequency-source-context");
    snippet.append(
      document.createTextNode((row.start > 40 ? "…" : "") +
        text.slice(Math.max(0, row.start - 40), row.start)),
      node("mark", row.surface),
      document.createTextNode(text.slice(row.end, row.end + 40) +
        (row.end + 40 < text.length ? "…" : "")),
    );
    return snippet;
  }
  async function renderBook(ref, host, dataset, form, offset = 0, version = selectionVersion) {
    if (!current() || selectionVersion !== version || !ref.open) return;
    host.replaceChildren(node("p", "Checking stored source-book occurrences…"));
    try {
      const id = dataset.source.id;
      const book = id === origin.translationId && ref.dataset.bookId === origin.bookId
        ? origin.verseBook : await fetchVerseBook(id, ref.dataset.bookId);
      const occurrences = reconcileCorpusBookOccurrences(dataset, {
        bookId: ref.dataset.bookId, book, surface: form,
        offset, limit: 15,
      });
      if (!current() || selectionVersion !== version || !ref.open) return;
      host.replaceChildren();
      const known = occurrences.counted_matching_occurrences;
      host.append(node("p",
        (occurrences.status === "complete" ? readable(known) : "At least " + readable(known)) +
        " exact occurrences in " + bookTitle(ref.dataset.bookId) + ".",
        "word-frequency-note"));
      const list = node("ol", null, "word-frequency-reference-list");
      for (const row of occurrences.returned_occurrences) {
        const li = node("li");
        const reference = bookTitle(ref.dataset.bookId) + " " + row.chapter + ":" + row.verse;
        if (id === origin.translationId && dataset.source.witness_id === null) {
          li.append(ctx.createReferenceButton(reference, {
            book_id: ref.dataset.bookId, chapter: Number(row.chapter),
            verse_start: Number(row.verse),
          }));
        } else {
          li.append(node("span", reference + " (source-native)",
            "word-frequency-source-reference"));
        }
        const excerpt = sourceSnippet(book, row);
        excerpt.lang = id === "wlc" ? "he" : id === "nestle" ? "grc" : "en";
        excerpt.dir = id === "wlc" ? "rtl" : "ltr";
        li.append(excerpt);
        list.append(li);
      }
      host.append(list);
      if (occurrences.more_results) {
        const more = node("button", "Show next source verses", "mini-button");
        more.type = "button";
        more.addEventListener("click", () => {
          void renderBook(ref, host, dataset, form, offset + 15, version);
        });
        host.append(more);
      }
    } catch {
      if (current() && selectionVersion === version && ref.open) {
        host.replaceChildren(node("p",
          "Book occurrences unavailable: exact source or derived count identity did not reconcile.",
          "word-frequency-note"));
      }
    }
  }
  async function renderMatches(offset, version) {
    if (!current() || selectionVersion !== version || !details.open) return;
    output.replaceChildren(node("p", "Finding corpus occurrences…", "word-frequency-note"));
    try {
      const data = await getCurrent(version);
      if (!data || !details.open) return;
      const match = data.find({ surface: input.value, limit: 15, offset });
      if (match.status === "unavailable") {
        showMessage("Enter an exact source word to search this reviewed edition.");
        return;
      }
      output.replaceChildren(node("p",
        (match.status === "complete" ? readable(match.matched_occurrences)
          : "At least " + readable(match.counted_matching_occurrences)) +
        " occurrences of “" + match.surface + "” across " +
        match.unique_source_books + " stored books (" + data.source.name + ").",
        "word-corpus-match-summary"));
      if (match.status !== "complete") {
        output.append(node("p",
          match.unavailable_records + " source records unavailable; displayed counts are minima.",
          "word-frequency-note"));
      }
      if (!match.books.length) {
        output.append(node("p", offset ? "No additional book results." :
          "No exact occurrences in counted records.", "word-frequency-note"));
        return;
      }
      const list = node("div", null, "word-corpus-book-list");
      for (const item of match.books) {
        const ref = node("details", null, "word-corpus-book");
        ref.dataset.bookId = item.book_id;
        ref.append(node("summary", bookTitle(item.book_id) + " · " +
          readable(item.counted_matching_occurrences) + " known occurrences"));
        const resultsHost = node("div", null, "word-corpus-book-results");
        ref.append(resultsHost);
        ref.addEventListener("toggle", () => {
          if (ref.open) void renderBook(ref, resultsHost, data, match.surface, 0, version);
        });
        list.append(ref);
      }
      output.append(list);
      if (match.more_results) {
        const more = node("button", "Show next books", "mini-button");
        more.type = "button";
        more.addEventListener("click", () => {
          void renderMatches(offset + 15, version);
        });
        output.append(more);
      }
    } catch {
      if (current() && selectionVersion === version) showMessage(errorCopy);
    }
  }
  async function loadSelection(version) {
    if (!current() || selectionVersion !== version || !details.open) return;
    totals.textContent = "Loading reviewed corpus metadata and exact forms…";
    ranking.replaceChildren();
    output.replaceChildren();
    try {
      const data = await getCurrent(version);
      if (!data || !details.open) return;
      renderRanking(data);
    } catch {
      if (current() && selectionVersion === version) {
        totals.textContent = errorCopy;
      }
    }
  }
  details.addEventListener("toggle", () => {
    if (details.open && current()) void loadSelection(++selectionVersion);
  });
  edition.addEventListener("change", () => {
    input.value = "";
    if (details.open) void loadSelection(++selectionVersion);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void renderMatches(0, selectionVersion);
  });
  return details;
}
