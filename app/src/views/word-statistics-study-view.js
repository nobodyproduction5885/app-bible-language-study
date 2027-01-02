import { DATA_ROOT } from "../config.js";
import { fetchJson, fetchVerseBook } from "../data-service.js";
import { countStudyWordBook, selectStudyWordSources } from "../word-statistics-study.js";
import { createWordFrequencyExplorer } from "./word-frequency-study-view.js";
import { createStudyCorpusFrequencyDisclosure } from "./word-statistics-corpus-view.js";

// Disclosure is a subordinate, opt-in Study tool. It never changes Reader/Study
// selection, route, content history, user storage, or interlinear token identity.
function textElement(tag, text, className = "") {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function countLabel(result) {
  if (result?.status === "complete") return Number(result.word_occurrences).toLocaleString("en-US");
  if (result?.status === "partial") {
    return `Unavailable (${result.unavailable_records} source record${result.unavailable_records === 1 ? "" : "s"})`;
  }
  return "Unavailable";
}

function createRow(source, counts, includeVerse) {
  const row = document.createElement("tr");
  row.dataset.wordStatisticsEdition = source.id;
  row.dataset.countStatus = counts.book.status;
  const nameCell = document.createElement("th");
  nameCell.scope = "row";
  nameCell.append(textElement("strong", source.name));
  const descriptor = source.witness_id
    ? `${source.representation} · ${source.witness_id}`
    : "English translation";
  nameCell.append(textElement("span", descriptor, "word-statistics-edition-detail"));
  if (source.reference_system) {
    nameCell.append(textElement("span", `References: ${source.reference_system}`,
      "word-statistics-edition-detail"));
  }
  if (source.source_revision) {
    const revision = textElement("span", `Declared pack SHA-256: ${source.source_revision.slice(7, 19)}…`,
      "word-statistics-edition-detail");
    revision.title = source.source_revision;
    nameCell.append(revision);
  }
  row.append(nameCell);
  if (includeVerse) row.append(textElement("td", countLabel(counts.verse)));
  row.append(textElement("td", countLabel(counts.chapter)));
  row.append(textElement("td", countLabel(counts.book)));
  const profile = textElement("td", source.counting_profile || "Unavailable");
  profile.className = "word-statistics-edition-detail";
  row.append(profile);
  return row;
}

function createStatsTable(results, includeVerse) {
  const scroll = document.createElement("div");
  scroll.className = "word-statistics-table-scroll";
  const table = document.createElement("table");
  table.className = "word-statistics-table";
  const caption = document.createElement("caption");
  caption.textContent = "Orthographic word occurrences by edition and stored source scope";
  table.append(caption);
  const head = document.createElement("thead");
  const headerRow = document.createElement("tr");
  for (const label of ["Edition", ...(includeVerse ? ["Verse"] : []), "Chapter", "Book", "Counting profile"]) {
    const heading = document.createElement("th");
    heading.scope = "col";
    heading.textContent = label;
    headerRow.append(heading);
  }
  head.append(headerRow);
  table.append(head);
  const body = document.createElement("tbody");
  for (const { source, counts } of results) body.append(createRow(source, counts, includeVerse));
  table.append(body);
  scroll.append(table);
  return scroll;
}

export function createStudyWordCountDisclosure(ctx, { verse = null } = {}) {
  const origin = Object.freeze({
    translationId: ctx.state.translationId,
    bookId: ctx.state.bookId,
    chapter: String(ctx.state.chapter),
    verse: verse === null ? null : String(verse),
    verseBook: ctx.state.verseBook,
    manifest: ctx.state.manifest,
  });
  const stillCurrent = () =>
    ctx.state.translationId === origin.translationId &&
    ctx.state.bookId === origin.bookId &&
    String(ctx.state.chapter) === origin.chapter &&
    ctx.state.verseBook === origin.verseBook;
  const details = document.createElement("details");
  details.className = "word-statistics-disclosure";
  details.dataset.wordStatisticsScope = verse === null ? "chapter" : "verse";
  const name = origin.manifest?.translations?.find((entry) => entry.id === origin.translationId)?.code
    || origin.translationId.toUpperCase();
  const title = `Word counts · ${name}${verse === null ? "" : ` · verse ${origin.verse}`}`;
  const summary = document.createElement("summary");
  summary.textContent = title;
  const content = document.createElement("div");
  content.className = "word-statistics-content";
  const status = textElement("p", "Open to calculate word counts from the packaged source texts.",
    "word-statistics-status");
  status.setAttribute("role", "status");
  content.append(status);
  details.append(summary, content);

  let pending = false;
  let complete = false;
  details.addEventListener("toggle", async () => {
    if (!details.open || complete || pending || !details.isConnected) return;
    if (!stillCurrent()) {
      status.textContent = "The Reader selection changed. Reopen Language Study to calculate the new reference.";
      return;
    }
    pending = true;
    status.textContent = "Calculating the selected edition and available original-source counts…";
    try {
      // All three editions are read on demand, never at Reader startup.
      const [inventory, provenance] = await Promise.all([
        fetchJson(`${DATA_ROOT}/package-manifest.json`),
        fetchJson(`${DATA_ROOT}/source-manifest.json`),
      ]);
      const sources = selectStudyWordSources({
        manifest: origin.manifest, inventory, provenance,
        translationId: origin.translationId, bookId: origin.bookId,
      });
      const berean = origin.manifest?.interlinear_format === "berean-v1";
      const included = berean ? sources.filter(source => source.id === origin.translationId) : sources;
      const results = await Promise.all(included.map(async (source) => {
        let book = source.id === origin.translationId ? origin.verseBook : null;
        if (source.id !== origin.translationId && source.status === "available") {
          book = await fetchVerseBook(source.id, origin.bookId).catch(() => null);
        }
        return {
          source,
          book,
          counts: countStudyWordBook({
            source, book, bookId: origin.bookId,
            chapter: origin.chapter, verse: origin.verse,
          }),
        };
      }));
      if (!details.isConnected || !stillCurrent()) return;
      content.replaceChildren();
      const reference = `${origin.verseBook?.book?.name || origin.bookId} ${origin.chapter}` +
        (origin.verse === null ? "" : `:${origin.verse}`);
      content.append(textElement("p",
        `Stored reference: ${reference}. Word occurrences (not lemmas or Strong's counts).`,
        "word-statistics-intro"));
      content.append(createStatsTable(results, origin.verse !== null));
      content.append(createWordFrequencyExplorer(ctx, { results, origin, stillCurrent }));
      const corpus = !berean && createStudyCorpusFrequencyDisclosure(ctx, {
        results, origin, stillCurrent, inventory,
      });
      if (corpus) content.append(corpus);
      content.append(textElement("p",
        berean ? "The totals count English words in the "+origin.translationId.toUpperCase()+" text. A verse with no main text can leave a total unavailable." :
        "Each number is computed from that edition's stored source text; source-language verse keys " +
        "are not independently mapped to the selected English translation. The SHA is the " +
        "declared package inventory revision, not a fresh runtime-byte verification. " +
        "WLC and WLCO represent one textual witness and must not be added together.",
        "word-statistics-note"));
      if (results.some(({ counts }) => [counts.book, counts.chapter, counts.verse]
        .filter(Boolean).some((scope) => scope.status !== "complete"))) {
        content.append(textElement("p",
          "Some scopes are incomplete. A subtotal is never shown as a complete word total.",
          "word-statistics-note"));
      }
      complete = true;
    } catch {
      if (details.isConnected && stillCurrent()) {
        status.textContent = "Word-count source metadata is unavailable. Close and reopen to retry.";
      }
    } finally {
      pending = false;
    }
  });
  return details;
}
