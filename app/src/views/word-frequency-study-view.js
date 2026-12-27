import {
  compileWordFrequency, rankWordForms, findWordOccurrences, WORD_FREQUENCY_PROFILE,
} from "../word-statistics-frequency.js";

// Phase B book-scoped exact source words. Standalone <details> inside Word Counts.
// No source-token alignment, persisted index, Reader route inference or backend.
function element(tag, value, css = "") {
  const node = document.createElement(tag);
  if (css) node.className = css;
  if (value !== null) node.textContent = value;
  return node;
}

export function createWordFrequencyExplorer(ctx, { results, origin, stillCurrent }) {
  const details = document.createElement("details");
  details.className = "word-frequency-disclosure";
  details.append(element("summary", "Word frequency · exact source spelling"));

  const panel = element("div", null, "word-frequency-content");
  const note = element("p",
    "Exact spelling only: case, accents and Hebrew pointing are preserved. " +
    "Counts are repeated orthographic word occurrences, not lemmas or Strong's identities. " +
    "Only the selected stored book is indexed; original-script references are source-native.",
    "word-frequency-note");
  panel.append(note);

  const controls = element("form", null, "word-frequency-controls");
  const editions = element("label", "Edition");
  const editionSelect = document.createElement("select");
  editionSelect.className = "word-frequency-edition";
  editionSelect.setAttribute("aria-label", "Frequency edition");
  for (const { source } of results) {
    const option = document.createElement("option");
    option.value = source.id;
    option.textContent = source.name;
    editionSelect.append(option);
  }
  editions.append(editionSelect);

  const scopes = element("label", "Reference scope");
  const scopeSelect = document.createElement("select");
  scopeSelect.className = "word-frequency-scope";
  scopeSelect.setAttribute("aria-label", "Frequency source scope");
  const names = [["book", "Stored book"], ["chapter", "Stored chapter"]];
  if (origin.verse !== null) names.push(["verse", "Stored verse"]);
  for (const [id, name] of names) {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = name;
    scopeSelect.append(option);
  }
  scopes.append(scopeSelect);

  const searchLabel = element("label", "Exact word");
  const input = document.createElement("input");
  input.type = "search";
  input.className = "word-frequency-input";
  input.maxLength = 128;
  input.setAttribute("aria-label", "Exact source word");
  input.autocomplete = "off";
  searchLabel.append(input);
  const submit = element("button", "Find occurrences");
  submit.type = "submit";
  submit.className = "mini-button";
  controls.append(editions, scopes, searchLabel, submit);
  panel.append(controls);

  const suggestions = element("div", null, "word-frequency-suggestions");
  panel.append(suggestions);
  const output = element("div", null, "word-frequency-results");
  output.setAttribute("aria-live", "polite");
  panel.append(output);
  details.append(panel);
  const indices = new Map();

  function sourceResult() {
    return results.find((row) => row.source.id === editionSelect.value) || null;
  }
  function chosenScope() {
    if (scopeSelect.value === "verse") return {
      type: "verse", chapter: origin.chapter, verse: origin.verse,
    };
    if (scopeSelect.value === "chapter") return { type: "chapter", chapter: origin.chapter };
    return { type: "book" };
  }
  function getIndex() {
    const row = sourceResult();
    if (!row) return null;
    if (!indices.has(row.source.id)) {
      indices.set(row.source.id, compileWordFrequency({
        source: row.source, book: row.book, bookId: origin.bookId,
      }));
    }
    return indices.get(row.source.id);
  }
  function canRender() {
    if (!stillCurrent()) {
      output.replaceChildren(element("p",
        "Reader context changed. Reopen Language Study for new source references."));
      return false;
    }
    return details.isConnected;
  }
  function updateRanking() {
    if (!details.open || !canRender()) return;
    const row = sourceResult();
    const ranking = rankWordForms(getIndex(), { scope: chosenScope(), limit: 12 });
    suggestions.replaceChildren();
    output.replaceChildren();
    if (ranking.status === "unavailable") {
      suggestions.append(element("p", "Word frequency unavailable for this stored source scope."));
      return;
    }
    const status = ranking.status === "partial"
      ? " · partial source coverage; frequency values are lower bounds"
      : "";
    suggestions.append(element("p",
      "Most repeated exact forms in " + row.source.name + " (" +
      ranking.counted_unique_surface_forms + " observed spellings)" + status + ".",
      "word-frequency-caption"));
    const options = element("div", null, "word-frequency-form-buttons");
    for (const form of ranking.forms) {
      const button = element("button", form.surface + " · " + form.known_occurrences);
      button.type = "button";
      button.className = "mini-button word-frequency-form";
      if (row.source.counting_profile.includes("hebrew")) {
        button.lang = "he";
        button.dir = "rtl";
      } else if (row.source.counting_profile.includes("greek")) {
        button.lang = "grc";
      }
      button.addEventListener("click", () => {
        if (!canRender()) return;
        input.value = form.surface;
        showMatches(0);
      });
      options.append(button);
    }
    suggestions.append(options);
  }

  function snippet(book, occurrence) {
    const value = book?.chapters?.[occurrence.chapter]?.[occurrence.verse];
    if (typeof value !== "string" ||
        value.slice(occurrence.start, occurrence.end) !== occurrence.surface) {
      return element("span", "Exact text unavailable");
    }
    const sentence = element("span", null, "word-frequency-source-context");
    sentence.append(
      document.createTextNode((occurrence.start > 35 ? "…" : "") +
        value.slice(Math.max(0, occurrence.start - 35), occurrence.start)),
      element("mark", occurrence.surface),
      document.createTextNode(value.slice(occurrence.end, occurrence.end + 35) +
        (occurrence.end + 35 < value.length ? "…" : "")),
    );
    return sentence;
  }

  function showMatches(offset = 0) {
    if (!canRender()) return;
    const row = sourceResult();
    const index = getIndex();
    const query = findWordOccurrences(index, {
      surface: input.value, scope: chosenScope(), offset, limit: 15,
    });
    output.replaceChildren();
    if (query.status === "unavailable" && query.reason) {
      output.append(element("p",
        "No result: " + query.reason.replaceAll("_", " ") + "."));
      return;
    }
    const count = query.status === "complete"
      ? String(query.matched_occurrences)
      : "At least " + query.counted_matching_occurrences;
    const header = element("p",
      count + " exact occurrences of “" + query.queried_surface +
      "” in the selected " + chosenScope().type + " (" + row.source.name + ").",
      "word-frequency-summary");
    output.append(header);
    output.append(element("p",
      "Count identity: " + query.normalization_profile + " · " +
      query.counting_profile + " · declared pack SHA-256 " +
      query.source_revision.slice(7, 19) + "…",
      "word-frequency-note"));
    if (query.status === "partial") {
      output.append(element("p", query.unavailable_records +
        " source records were excluded; this is a minimum, not a complete frequency.",
        "word-frequency-note"));
    }
    if (!query.returned_occurrences.length) {
      output.append(element("p", offset ? "No additional matches." : "No exact matches in counted records."));
      return;
    }
    const list = element("ol", null, "word-frequency-reference-list");
    const english = row.source.id === origin.translationId &&
      row.source.witness_id === null;
    for (const occurrence of query.returned_occurrences) {
      const item = document.createElement("li");
      const refLabel = (origin.verseBook?.book?.name || origin.bookId) +
        " " + occurrence.chapter + ":" + occurrence.verse;
      if (english && stillCurrent()) {
        item.append(ctx.createReferenceButton(refLabel, {
          book_id: origin.bookId,
          chapter: Number(occurrence.chapter),
          verse_start: Number(occurrence.verse),
        }));
      } else {
        item.append(element("span", refLabel + " (source-native)", "word-frequency-source-reference"));
      }
      const context = snippet(row.book, occurrence);
      context.lang = row.source.counting_profile.includes("hebrew") ? "he"
        : row.source.counting_profile.includes("greek") ? "grc" : "en";
      context.dir = row.source.counting_profile.includes("hebrew") ? "rtl" : "ltr";
      item.append(context);
      list.append(item);
    }
    output.append(list);
    if (query.more_results) {
      const more = element("button", "Show next occurrences", "mini-button");
      more.type = "button";
      more.addEventListener("click", () => showMatches(offset + 15));
      output.append(more);
    }
  }

  controls.addEventListener("submit", (event) => {
    event.preventDefault();
    showMatches(0);
  });
  editionSelect.addEventListener("change", () => {
    input.value = "";
    updateRanking();
  });
  scopeSelect.addEventListener("change", () => updateRanking());
  details.addEventListener("toggle", () => {
    if (details.open) updateRanking();
  });
  return details;
}
