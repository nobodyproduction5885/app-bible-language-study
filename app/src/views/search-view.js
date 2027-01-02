import {
  fetchCommentarySource,
  fetchLexiconEntry,
  fetchLexiconDiscovery,
  fetchSearchManifest,
  fetchSearchShard,
  fetchVerseBook,
  fetchWordMapBook,
  loadBookInterlinear,
} from "../data-service.js";
import { createDetailList, setDetail, textNode } from "../dom.js";
import { capabilityMessage } from "../capabilities.js";
import { DETAIL_VIEW_IDS } from "../ui-contracts.js";
import { lexicalDiscoveryMappedVerses, mappedStrongOccurrenceVerse, runConceptWordStudy } from "../concept-search.js";
import { captureScriptureSurface } from "./scripture-citation-surface.js";

const SEARCH_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "but",
  "by",
  "for",
  "from",
  "he",
  "her",
  "him",
  "his",
  "i",
  "in",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "she",
  "so",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "they",
  "this",
  "to",
  "unto",
  "was",
  "were",
  "with",
  "you",
  "your",
]);

export function searchTerms(query) {
  return (
    String(query || "")
      .normalize("NFKD")
      .replace(/\p{Mark}/gu, "")
      .toLowerCase()
      .match(/[a-z0-9]+/g) || []
  ).filter((term) => term.length >= 2 && !SEARCH_STOP_WORDS.has(term));
}

function stripSearchHtml(value) {
  const Parser = document.defaultView?.DOMParser || globalThis.DOMParser;
  if (typeof Parser !== "function") return String(value || "").replace(/<[^>]*>/g, " ");
  return new Parser().parseFromString(String(value || ""), "text/html").body.textContent || "";
}

function textMatchesSearch(text, terms) {
  const lower = String(text || "")
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase();
  return terms.every((term) => lower.includes(term));
}

function appendHighlightedSearchText(container, text, query) {
  const value = String(text || "");
  const lower = value.toLowerCase();
  const queryLower = String(query || "").trim().toLowerCase();
  const terms = searchTerms(query);
  let index = queryLower ? lower.indexOf(queryLower) : -1;
  let length = queryLower.length;

  if (index < 0) {
    const term = terms.find((item) => lower.includes(item));
    index = term ? lower.indexOf(term) : -1;
    length = term ? term.length : 0;
  }

  if (index < 0 || !length) {
    container.textContent = value;
    return;
  }

  container.append(textNode(value.slice(0, index)));
  const mark = document.createElement("mark");
  mark.textContent = value.slice(index, index + length);
  container.append(mark, textNode(value.slice(index + length)));
}

export function refsMatchingTerms(shard, terms, limit = 250) {
  if (!shard?.terms || !terms.length) return [];
  const counts = new Map();
  for (const term of terms) {
    const refs = Object.hasOwn(shard.terms, term) ? shard.terms[term] : [];
    for (const ref of refs) {
      const key = JSON.stringify(ref);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const results = [];
  for (const [key, count] of counts) {
    if (count !== terms.length) continue;
    results.push(JSON.parse(key));
    if (results.length >= limit) break;
  }
  return results;
}

const incompleteVerseSearch = "Results are incomplete because some selected-edition records could not be verified.";

function matchesVerseBook(book, translationId, bookId) {
  return book?.translation?.id === translationId && book?.book?.id === bookId && Boolean(book.chapters);
}

function collectBookSearchResults(ctx, bookData, query, limit) {
  const terms = searchTerms(query);
  if (!terms.length || !bookData?.chapters) return [];
  const results = [];
  const bookId = bookData.book?.id || ctx.state.bookId;
  const bookName = bookData.book?.name || ctx.findBook(bookId)?.name || bookId;

  Object.keys(bookData.chapters)
    .sort((a, b) => Number(a) - Number(b))
    .some((chapter) => {
      const verses = bookData.chapters[chapter] || {};
      return Object.keys(verses)
        .sort((a, b) => Number(a) - Number(b))
        .some((verse) => {
          const text = verses[verse];
          if (typeof text !== "string" || !textMatchesSearch(text, terms)) return false;
          results.push({
            kind: "verse",
            label: `${bookName} ${chapter}:${verse}`,
            meta: bookData.translation.code || ctx.state.translationId.toUpperCase(),
            text,
            translation_id: bookData.translation?.id,
            verseBook: bookData,
            location: { book_id: bookId, chapter, verse_start: verse },
          });
          return results.length >= limit;
        });
    });

  return results;
}

function matchesIndexedVerse(text, weights, expectedCount) {
  let count = 0;
  for (const token of searchTerms(text)) count += weights.get(token) || 0;
  return count === expectedCount;
}

function resolveVerseSearchResult(ref, translationId, bookId, bookData) {
  if (!Array.isArray(ref) || ref.length !== 2) return null;
  const [chapter, verse] = ref;
  const text = bookData.chapters?.[chapter]?.[verse];
  if (typeof text !== "string" || !text.trim()) return null;
  return {
    kind: "verse",
    label: `${bookData.book.name || bookId} ${chapter}:${verse}`,
    meta: bookData.translation.code || translationId.toUpperCase(),
    text,
    translation_id: translationId,
    verseBook: bookData,
    location: { book_id: bookId, chapter, verse_start: verse },
  };
}

// The Berean index stores one posting per occurrence. Intersect terms by
// verse so repeated words neither mask a missing term nor drop a true hit.
export function bereanMatches(shard, terms) {
  const keys = [...new Set(terms)];
  if (!keys.length || keys.some(key => !Object.hasOwn(shard.terms, key))) return [];
  const matches = new Map(shard.terms[keys[0]].map(ref => [ref.join(":"), ref]));
  for (const word of keys.slice(1)) {
    const found = new Set(shard.terms[word].map(ref => ref.join(":")));
    for (const id of matches.keys()) if (!found.has(id)) matches.delete(id);
  }
  return [...matches.values()];
}

async function runIndexedVerseSearch(ctx, terms, scope, limit) {
  const manifest = await fetchSearchManifest();
  if (!manifest) return null;
  const { translationId, bookId } = ctx.state;
  const shards = scope === "book"
    ? [{ book_id: bookId, path: `search/verses/${translationId}/${bookId}.json` }]
    : (manifest.generated?.verses || []).filter(item => item.translation_id === translationId);
  const indexedBooks = new Set(shards.map(item => item.book_id));
  let incomplete = scope !== "book" && Boolean(ctx.state.manifest?.books?.some(book => !indexedBooks.has(book.id)));
  // Index postings count occurrences, including repeated query terms. Validate
  // each candidate against exactly that rule using the selected edition's text.
  const weights = new Map();
  for (const term of terms) weights.set(term, (weights.get(term) || 0) + 1);
  const results = [];
  let loadedShards = 0;
  for (const item of shards) {
    const shard = await fetchSearchShard(item.path);
    if (!shard?.terms || (shard.translation_id != null && shard.translation_id !== translationId) ||
        (shard.book_id != null && shard.book_id !== item.book_id)) {
      incomplete = true;
      continue;
    }
    loadedShards++;
    const berean = manifest.contract === "berean-verse-terms-v1";
    const refs = berean ? bereanMatches(shard, terms) : refsMatchingTerms(shard, terms, Infinity);
    if (!refs.length) continue;
    // Resolve a matching book once, including on the managed-pack path.
    const book = await fetchVerseBook(translationId, item.book_id);
    if (!matchesVerseBook(book, translationId, item.book_id)) {
      incomplete = true;
      continue;
    }
    for (const ref of refs) {
      const result = resolveVerseSearchResult(ref, translationId, item.book_id, book);
      const found = result && berean ? new Set(searchTerms(result.text)) : null;
      if (!result || !(berean ? terms.every(term => found.has(term)) : matchesIndexedVerse(result.text, weights, terms.length))) {
        incomplete = true;
        continue;
      }
      results.push(result);
      if (results.length >= limit) return { results, incomplete };
    }
  }
  return loadedShards ? { results, incomplete } : null;
}

async function runVerseSearch(ctx, query, scope, limit, onIncomplete) {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const indexed = await runIndexedVerseSearch(ctx, terms, scope, limit);
  if (indexed) {
    if (indexed.incomplete) onIncomplete?.();
    return indexed.results;
  }

  const { translationId, bookId, verseBook, manifest } = ctx.state;
  const books = scope === "book" ? [{ id: bookId }] : manifest?.books || [];
  const results = [];
  let incomplete = !books.length;
  for (const book of books) {
    const data = book.id === bookId ? verseBook : await fetchVerseBook(translationId, book.id);
    if (!matchesVerseBook(data, translationId, book.id)) {
      incomplete = true;
      continue;
    }
    results.push(...collectBookSearchResults(ctx, data, query, limit - results.length));
    if (results.length >= limit) break;
  }
  if (incomplete) onIncomplete?.();
  return results;
}

async function runLexiconSearch(query, scope, limit) {
  const terms = searchTerms(query);
  const manifest = await fetchSearchManifest();
  if (!manifest || !terms.length) return [];

  const shards = (manifest.generated?.lexicon || []).filter((item) => scope === "all" || item.language === scope);
  const seen = new Set();
  const results = [];
  for (const item of shards) {
    const shard = await fetchSearchShard(item.path);
    const refs = refsMatchingTerms(shard, terms, limit);
    for (const strongCode of refs) {
      if (seen.has(strongCode)) continue;
      seen.add(strongCode);
      const entry = await fetchLexiconEntry(strongCode);
      if (!entry) continue;
      results.push({
        kind: "lexicon",
        label: `${entry.strong_code} ${entry.transliteration || entry.original_word || ""}`.trim(),
        meta: `${entry.language || item.language} Strong's`,
        text: entry.summary || entry.short_definition || entry.meaning || entry.concordance_definition || "",
        strong_token: {
          strong_code: entry.strong_code,
          language: entry.language || item.language,
          original: entry.original_word,
          transliteration: entry.transliteration,
          morphology: entry.part_of_speech,
          gloss: entry.short_definition || entry.meaning,
        },
      });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

async function runOutlineSearch(ctx, query, scope, limit) {
  const terms = searchTerms(query);
  const manifest = await fetchSearchManifest();
  if (!manifest || !terms.length) return [];
  const shards =
    scope === "book"
      ? [{ book_id: ctx.state.bookId, path: `search/outlines/${ctx.state.bookId}.json` }]
      : manifest.generated?.outlines || [];
  const results = [];
  for (const item of shards) {
    const [shard, outline] = await Promise.all([fetchSearchShard(item.path), fetchSearchShard(`outlines/books/${item.book_id}.json`)]);
    if (!shard || !outline) continue;
    const refs = refsMatchingTerms(shard, terms, limit - results.length);
    refs.forEach((itemIndex) => {
      const outlineItem = outline.items?.[Number(itemIndex)];
      if (!outlineItem) return;
      const ref = outlineItem.reference || {};
      results.push({
        kind: "outline",
        label: `${outline.book?.name || item.book_id} - ${outlineItem.title || ref.label || "Outline"}`,
        meta: ref.label || "Outline",
        text: [outlineItem.marker, outlineItem.title].filter(Boolean).join(" "),
        location: {
          book_id: ref.book_id || item.book_id,
          chapter: ref.start_chapter || ref.chapter || 1,
          verse_start: ref.start_verse || ref.verse_start || 1,
        },
      });
    });
    if (results.length >= limit) return results.slice(0, limit);
  }
  return results;
}

async function runCommentarySearch(ctx, query, scope, limit) {
  const terms = searchTerms(query);
  const manifest = await fetchSearchManifest();
  if (!manifest || !terms.length) return [];
  const shards =
    scope === "book"
      ? (manifest.generated?.commentaries || []).filter((item) => item.book_id === ctx.state.bookId)
      : manifest.generated?.commentaries || [];
  const results = [];
  for (const item of shards) {
    const [shard, sourceBook] = await Promise.all([fetchSearchShard(item.path), fetchCommentarySource(item.source_id, item.book_id)]);
    if (!shard || !sourceBook) continue;
    const refs = refsMatchingTerms(shard, terms, limit - results.length);
    refs.forEach((ref) => {
      const [chapter, verse, entryIndex] = ref;
      const entry = sourceBook.chapters?.[chapter]?.[verse]?.[Number(entryIndex)];
      if (!entry) return;
      results.push({
        kind: "commentary",
        label: `${sourceBook.book?.name || item.book_id} ${chapter}:${verse}`,
        meta: item.source_id,
        text: stripSearchHtml(entry.commentary_html).slice(0, 360),
        location: { book_id: item.book_id, chapter, verse_start: verse },
      });
    });
    if (results.length >= limit) return results.slice(0, limit);
  }
  return results;
}

export async function runConceptSearch(ctx, query, limit = 80) {
  // Concept discovery must not depend on the smaller display cap: a canonical-
  // order English result list can exhaust an 80-item UI limit before reaching a
  // later testament. The existing Search maximum (250) bounds discovery.
  const displayLimit = Math.max(10, Math.min(250, Number(limit || 80)));
  let incomplete = false;
  const exactResults = await runVerseSearch(ctx, query, "translation", 250, () => { incomplete = true; });
  const result = await runConceptWordStudy({
    query,
    translationId: ctx.state.translationId,
    books: ctx.state.manifest?.books || [],
    exactResults,
    loadWordMap: (translationId, bookId) => fetchWordMapBook(translationId, bookId),
    loadInterlinear: async (bookId) => {
      const loaded = await loadBookInterlinear(bookId);
      return loaded?.availability === "available" ? loaded.data : null;
    },
    loadVerseBook: (translationId, bookId) => fetchVerseBook(translationId, bookId),
    loadLexiconEntry: (strongCode) => fetchLexiconEntry(strongCode),
  });
  if (incomplete) result.limitations.push(incompleteVerseSearch);
  result.counts.exact_english_shown = Math.min(displayLimit, result.lanes.exact_english.items.length);
  if (result.lanes.exact_english.items.length > displayLimit) {
    result.lanes.exact_english.items = result.lanes.exact_english.items.slice(0, displayLimit);
    result.limitations.push(`Exact English displays the first ${displayLimit} matches; source/lemma discovery used up to 250 exact matches.`);
  }
  return result;
}

export function runSearch(ctx, query, collection, scope, limit, onIncomplete) {
  if (collection === "lexicon" && !ctx.canUseCapability?.("lexicon-language-metadata")) return [];
  if (collection === "commentaries" && !ctx.canUseCapability?.("commentary")) return [];
  if (collection === "outlines" && !ctx.canUseCapability?.("outlines")) return [];
  if (collection === "word-study") return runConceptSearch(ctx, query, limit);
  if (collection === "lexicon") return runLexiconSearch(query, scope, limit);
  if (collection === "commentaries") return runCommentarySearch(ctx, query, scope, limit);
  if (collection === "outlines") return runOutlineSearch(ctx, query, scope, limit);
  return runVerseSearch(ctx, query, scope, limit, onIncomplete);
}

function createDiscoveryVerseLinks(ctx, entry, sourceCurrent) {
  const { translationId, bookId } = ctx.state;
  const bookName = ctx.state.manifest?.books?.find(book => book.id === bookId)?.name || bookId;
  const details = document.createElement("details");
  details.className = "lexical-discovery-verses";
  details.dataset.detailRestore = "lexical-discovery-verses";
  details.dataset.status = "idle";
  const summary = document.createElement("summary");
  summary.textContent = `Mapped verses in ${bookName} · ${translationId.toUpperCase()}`;
  const status = document.createElement("p");
  status.className = "reference-meta";
  status.setAttribute("role", "status");
  const results = document.createElement("div");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "mini-button ui-action-control";
  retry.textContent = "Retry mapped verses";
  retry.hidden = true;
  details.append(summary, status, results, retry);
  let generation = 0, pending = false, complete = false;
  const cancelPending = () => {
    if (!pending) return;
    generation += 1; pending = false;
    details.dataset.status = "unavailable";
    status.textContent = "Verse lookup was interrupted. Reopen this section or choose Retry mapped verses.";
    retry.hidden = false;
  };
  async function load() {
    if (!details.open || pending || (complete && sourceCurrent())) return;
    if (!sourceCurrent()) { status.textContent = "Source or Reader context changed. Search again to locate current mappings."; return; }
    const ticket = ++generation, lifetime = captureScriptureSurface(ctx, details);
    const current = () => ticket === generation && details.open && sourceCurrent() && lifetime.isPendingCurrent();
    pending = true; complete = false; retry.hidden = true;
    results.replaceChildren(); details.dataset.status = "loading";
    status.textContent = "Loading this book’s mapped verses…";
    try {
      const [map, book] = await Promise.all([fetchWordMapBook(translationId, bookId), fetchVerseBook(translationId, bookId)]);
      if (!current()) { if (ticket === generation) cancelPending(); return; }
      const verses = lexicalDiscoveryMappedVerses(map, book, entry.strong_code, translationId, bookId);
      if (!verses) throw new Error("Mapped verses unavailable");
      results.append(createDetailList(verses.slice(0, 12), (li, item) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "link-button ui-action-control";
        button.textContent = item.reference;
        button.addEventListener("click", () => {
          if (sourceCurrent()) void ctx.goToLocation(item.location.book_id, item.location.chapter, item.location.verse_start);
          else status.textContent = "Reader context changed. Search again before navigating.";
        });
        li.append(button);
      }));
      complete = true; details.dataset.status = "available";
      status.textContent = verses.length
        ? `Showing ${Math.min(12, verses.length)} of ${verses.length} mapped verses in ${bookName} (${translationId.toUpperCase()}). Links use the bundled translation word map.`
        : `No bundled mappings for ${entry.strong_code} in ${bookName} (${translationId.toUpperCase()}). This does not establish absence elsewhere.`;
    } catch {
      if (current()) {
        details.dataset.status = "unavailable";
        status.textContent = "This book’s matching translation and word-map records are unavailable. No other translation was substituted.";
        retry.hidden = false;
      }
    } finally { if (ticket === generation) pending = false; }
  }
  details.addEventListener("toggle", event => { if (event.target === details) { if (details.open) void load(); else cancelPending(); } });
  details.addEventListener("detail:restore", cancelPending);
  retry.addEventListener("click", () => void load());
  return details;
}

function createLexicalDiscovery(ctx, showStrong, group, lane, isCurrent) {
  const details = document.createElement("details");
  details.className = `lexical-discovery lexical-discovery-${lane}`;
  details.dataset.detailRestore = "lexical-discovery";
  details.dataset.status = "idle";
  const summary = document.createElement("summary");
  summary.textContent = lane === "origins" ? "Lexicon origin references" : "Spelling candidates";
  const explanation = document.createElement("p");
  explanation.className = "search-lane-reason";
  explanation.textContent = lane === "origins"
    ? "One hop through this entry’s explicit origin references. These links do not establish a shared root or lexical identity."
    : "Same-language dictionary spellings within one character edit, preserving accents and vowel marks. Spelling similarity is not a lexical relationship or identity.";
  const status = document.createElement("p");
  status.className = "reference-meta";
  status.setAttribute("role", "status");
  const results = document.createElement("div");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "mini-button ui-action-control";
  retry.textContent = "Retry discovery";
  retry.hidden = true;
  details.append(summary, explanation, status, results, retry);
  let generation = 0, pending = false, completed = null;
  const cancelPending = () => {
    if (!pending) return;
    generation += 1;
    pending = false;
    details.dataset.status = "unavailable";
    status.textContent = "Discovery was interrupted. Reopen this section or choose Retry discovery.";
    retry.hidden = false;
  };
  const available = () => details.open && isCurrent() && completed?.isCurrent();
  const render = data => {
    results.replaceChildren();
    if (lane === "origins" && typeof data.seed.word_origin === "string" && data.seed.word_origin.trim()) {
      const origin = document.createElement("p");
      origin.className = "lexical-origin-wording";
      origin.textContent = `Bundled origin wording for ${group.strong_code}: “${data.seed.word_origin}”`;
      results.append(origin);
    }
    const items = lane === "origins" ? data.origins.items : data.spelling.items;
    results.append(createDetailList(items, (li, item) => {
      li.className = "lexical-discovery-result";
      li.dataset.strongCode = item.entry.strong_code;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "link-button ui-action-control";
      const word = document.createElement("bdi");
      word.textContent = item.entry.original_word || "";
      button.append(`${item.entry.strong_code} · `, word, ` · ${item.entry.transliteration || "Open entry"}`);
      button.addEventListener("click", () => {
        if (!available()) {
          status.textContent = "The source or Reader context changed. Search again before opening this entry.";
          return;
        }
        showStrong({ strong_code: item.entry.strong_code, language: item.entry.language,
          original: item.entry.original_word, transliteration: item.entry.transliteration,
          morphology: item.entry.part_of_speech, gloss: item.entry.summary || item.entry.short_definition }, { pin: true, force: true });
      });
      const reason = document.createElement("p");
      reason.className = "reference-meta";
      reason.textContent = lane === "origins"
        ? `${item.relationship}: ${group.strong_code} → ${item.entry.strong_code} (${item.reference.label}).`
        : `Spelling candidate · ${item.distance === 0 ? "same spelling, separate entry" : "1 character edit"} · not a lexical-family claim.`;
      const definition = document.createElement("p");
      definition.textContent = item.entry.short_definition || item.entry.summary || item.entry.meaning || "Bundled lexicon entry";
      const source = document.createElement("p");
      source.className = "reference-meta lexical-source-record";
      source.textContent = lane === "origins"
        ? `Source record: ${data.seed.source_path} → ${item.entry.source_path}`
        : `Source record: ${item.entry.source_path}`;
      li.append(button, reason, definition, source, createDiscoveryVerseLinks(ctx, item.entry, available));
    }));
    const evidence = document.createElement("details");
    evidence.className = "lexical-source-evidence";
    const evidenceSummary = document.createElement("summary");
    evidenceSummary.textContent = "Source evidence";
    evidence.append(evidenceSummary, textNode("Recorded input hashes identify the bundled manifest inputs. Runtime source identity is reported separately; the input hash is not a new verification of managed bytes."));
    evidence.append(createDetailList(data.sources, (li, source) => {
      li.textContent = `${source.path} · recorded SHA-256 ${source.recorded_sha256} · runtime ${source.runtime?.runtime_source || "unavailable"} · identity ${source.runtime?.content_identity || "unavailable"}`;
    }));
    results.append(evidence);
    if (data.status === "partial") {
      status.textContent = `Showing ${items.length} result${items.length === 1 ? "" : "s"} from available records. Some records or references could not be used; a complete total is unavailable.`;
    } else if (lane === "origins") {
      status.textContent = items.length ? `${items.length} explicit origin reference${items.length === 1 ? "" : "s"}.` : "No supported origin references in this bundled entry.";
    } else {
      status.textContent = `Showing ${items.length} of ${data.spelling.total} spelling candidate${data.spelling.total === 1 ? "" : "s"}.` +
        (data.spelling.truncated ? " The first 12 are ordered by edit count, then Strong’s number." : "") +
        " Compared dictionary headwords only; no accents, vowel marks or final letters were removed.";
    }
  };
  async function load() {
    if (!details.open || pending || (completed?.status === "available" && available())) return;
    if (!isCurrent()) {
      status.textContent = "Reader or Search context changed. Search again to explore these entries.";
      return;
    }
    const ticket = ++generation, lifetime = captureScriptureSurface(ctx, details);
    const current = () => ticket === generation && details.open && isCurrent() && lifetime.isPendingCurrent();
    pending = true;
    completed = null;
    results.replaceChildren();
    retry.hidden = true;
    details.dataset.status = "loading";
    status.textContent = lane === "origins" ? "Loading explicit origin references…" : "Comparing same-language dictionary spellings…";
    try {
      const data = await fetchLexiconDiscovery(group.strong_code, lane);
      if (!current()) { if (ticket === generation) cancelPending(); return; }
      if (!["available", "partial"].includes(data.status) || !data.isCurrent()) throw new Error("Discovery unavailable");
      completed = data;
      details.dataset.status = data.status;
      render(data);
      retry.hidden = data.status !== "partial";
    } catch {
      if (current()) {
        details.dataset.status = "unavailable";
        status.textContent = "Lexicon discovery is unavailable for these source records. No other source was substituted. Choose Retry discovery.";
        retry.hidden = false;
      }
    } finally { if (ticket === generation) pending = false; }
  }
  details.addEventListener("toggle", event => {
    if (event.target !== details) return;
    if (details.open) void load(); else cancelPending();
  });
  details.addEventListener("detail:restore", cancelPending);
  retry.addEventListener("click", () => void load());
  return details;
}

function renderConceptSearchResults(ctx, showStrong, container, summary, result, query, isCurrent) {
  container.replaceChildren();
  const translationId = result.query.translation_id;
  const bookRequests = new Map();
  const loadOccurrenceBook = bookId => {
    if (!bookRequests.has(bookId)) {
      const request = fetchVerseBook(translationId, bookId);
      bookRequests.set(bookId, request);
      void request.then(book => {
        if (!book && bookRequests.get(bookId) === request) bookRequests.delete(bookId);
      }, () => {
        if (bookRequests.get(bookId) === request) bookRequests.delete(bookId);
      });
    }
    return bookRequests.get(bookId);
  };
  const root = document.createElement("div");
  root.className = "concept-search";

  summary.textContent = `${result.counts.exact_english} exact English occurrence${result.counts.exact_english === 1 ? "" : "s"} · ${result.counts.lemmas} supported source lemma${result.counts.lemmas === 1 ? "" : "s"} · ${result.counts.lemma_occurrences} lemma occurrence${result.counts.lemma_occurrences === 1 ? "" : "s"}.`;

  const lane = (title, reason) => {
    const section = document.createElement("section");
    section.className = "search-lane";
    const heading = document.createElement("h4");
    heading.textContent = title;
    const explanation = document.createElement("p");
    explanation.className = "search-lane-reason";
    explanation.textContent = reason;
    section.append(heading, explanation);
    root.append(section);
    return section;
  };

  const exact = lane("Exact English", result.lanes.exact_english.reason);
  if (!result.lanes.exact_english.items.length) {
    exact.append(textNode("No exact English occurrences found."));
  } else {
    exact.append(createDetailList(result.lanes.exact_english.items, (li, item) => {
      li.className = "search-result";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "link-button";
      button.textContent = item.label;
      button.addEventListener("click", () => void ctx.goToLocation(item.location.book_id, item.location.chapter, item.location.verse_start || 1));
      const text = document.createElement("div");
      text.className = "search-result-text";
      appendHighlightedSearchText(text, item.text, query);
      li.append(button, text);
    }));
  }

  const source = lane("Source mapping", result.lanes.source_mapping.reason);
  if (!result.lanes.source_mapping.items.length) {
    source.append(textNode("No bundled source-token alignment was established for these exact occurrences."));
  } else {
    source.append(createDetailList(result.lanes.source_mapping.items, (li, item) => {
      li.className = "concept-source-result";
      const passage = document.createElement("button");
      passage.type = "button";
      passage.className = "link-button";
      passage.textContent = item.reference;
      passage.addEventListener("click", () => void ctx.goToLocation(item.location.book_id, item.location.chapter, item.location.verse_start || 1));
      const strong = document.createElement("button");
      strong.type = "button";
      strong.className = "link-button";
      strong.textContent = `${item.strong_code} ${item.transliteration || item.original || ""}`.trim();
      strong.addEventListener("click", () => showStrong({
        strong_code: item.strong_code,
        language: item.language,
        original: item.original,
        transliteration: item.transliteration,
        morphology: item.morphology,
        gloss: item.definition,
      }, { pin: true, force: true }));
      const meta = document.createElement("span");
      meta.className = "reference-meta";
      meta.textContent = item.lexical_query_support ? "lexical support" : "alignment context";
      const aligned = document.createElement("div");
      aligned.className = "search-result-text";
      aligned.textContent = item.alignment || item.translation_text;
      li.append(passage, strong, meta, aligned);
    }));
  }

  const lemmas = lane("Lemma occurrences", result.lanes.lemma_occurrences.reason);
  if (!result.lanes.lemma_occurrences.groups.length) {
    lemmas.append(textNode("No source lemma was promoted without lexical evidence supporting this query."));
  }
  for (const group of result.lanes.lemma_occurrences.groups) {
    const article = document.createElement("article");
    article.className = "concept-lemma-group";
    article.dataset.strongCode = group.strong_code;
    const strong = document.createElement("button");
    strong.type = "button";
    strong.className = "link-button concept-lemma-title";
    strong.textContent = `${group.strong_code} · ${group.transliteration || group.original || group.language}`;
    strong.addEventListener("click", () => showStrong({
      strong_code: group.strong_code,
      language: group.language,
      original: group.original,
      transliteration: group.transliteration,
      morphology: group.morphology,
      gloss: group.definition,
    }, { pin: true, force: true }));
    const definition = document.createElement("p");
    definition.textContent = group.definition || "Bundled lexical identity";
    const variants = document.createElement("p");
    variants.className = "concept-renderings";
    variants.textContent = group.alternate_renderings.length
      ? `Mapped English renderings: ${group.alternate_renderings.join(" · ")}`
      : "No mapped English renderings were available.";
    const details = document.createElement("details");
    details.className = "concept-lemma-occurrences";
    const disclosure = document.createElement("summary");
    disclosure.textContent = `Show ${group.occurrences.length} mapped occurrence${group.occurrences.length === 1 ? "" : "s"}`;
    const occurrenceRows = [];
    details.append(disclosure, createDetailList(group.occurrences, (li, item) => {
      li.className = "concept-lemma-occurrence";
      li.dataset.strongCode = group.strong_code;
      li.dataset.verseReference = JSON.stringify(item.location);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "link-button";
      button.textContent = item.reference;
      button.addEventListener("click", () => void ctx.goToLocation(item.location.book_id, item.location.chapter, item.location.verse_start || 1));
      const rendering = document.createElement("span");
      rendering.className = "reference-meta";
      rendering.textContent = item.rendering || item.strong_code;
      li.append(button, rendering);
      occurrenceRows.push({ li, item });
    }));
    // Only mapped occurrences already displayed by Word study participate.
    // Loading/capture remain lazy; source metadata cannot substitute Scripture.
    if (ctx.readerCitationUI && occurrenceRows.length) {
      let generation = 0, pending = false, complete = false;
      details.dataset.detailRestore = "strong-occurrences";
      details.dataset.status = "idle";
      const status = document.createElement("p");
      status.className = "reference-meta";
      status.setAttribute("role", "status");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "mini-button ui-action-control";
      retry.textContent = "Retry verse citations";
      retry.hidden = true;
      details.append(status, retry);
      const cancelPending = () => {
        if (!pending && details.dataset.status !== "loading") return;
        generation += 1;
        pending = false;
        details.dataset.status = "unavailable";
        status.textContent = "Occurrence verification was cancelled. Choose Retry verse citations or reopen this list.";
        retry.hidden = false;
      };
      async function loadCitations() {
        if (!details.open || pending || complete) return;
        if (!isCurrent()) {
          details.dataset.status = "unavailable";
          status.textContent = "Search results changed. Search again to cite the current passage.";
          retry.hidden = true;
          return;
        }
        const ticket = ++generation, lifetime = captureScriptureSurface(ctx, details);
        const current = () => ticket === generation && details.open && isCurrent() && lifetime.isPendingCurrent();
        pending = true;
        retry.hidden = true;
        details.dataset.status = "loading";
        status.textContent = "Verifying packaged occurrence verses...";
        try {
          const bookIds = [...new Set(occurrenceRows.map(({ item }) => item.location.book_id))];
          const books = new Map(await Promise.all(bookIds.map(async bookId => [bookId, await loadOccurrenceBook(bookId)])));
          if (!current()) { if (ticket === generation) cancelPending(); return; }
          const candidates = occurrenceRows.map(({ li, item }) => {
            const input = mappedStrongOccurrenceVerse(item, group.strong_code, translationId);
            if (!input) {
              const unavailable = document.createElement("span");
              unavailable.className = "study-citation-unavailable";
              unavailable.setAttribute("role", "status");
              unavailable.textContent = "This occurrence lacks verified source identity.";
              return { li, node: unavailable, disabled: true };
            }
            const node = ctx.readerCitationUI.passageAction({
              ...input, verseBook: books.get(item.location.book_id),
              surface: "strong-occurrences", isCurrent: () => details.open && isCurrent(),
            });
            return { li, node, disabled: Boolean(node.querySelector("[data-capture-unavailable]")) };
          });
          if (!current()) { if (ticket === generation) cancelPending(); return; }
          candidates.forEach(({ li, node }) => li.append(node));
          complete = true;
          details.dataset.status = "available";
          const unavailableCount = candidates.filter(({ disabled }) => disabled).length;
          status.textContent = `${translationId.toUpperCase()} · Cite captures the full verified verse, not the Strong's rendering.` +
            (unavailableCount ? ` ${unavailableCount} occurrence${unavailableCount === 1 ? "" : "s"} could not be verified.` : "");
        } catch {
          if (current()) {
            details.dataset.status = "unavailable";
            status.textContent = "Occurrence verses could not be verified. Choose Retry verse citations.";
            retry.hidden = false;
          }
        } finally {
          if (ticket === generation) pending = false;
        }
      }
      retry.addEventListener("click", () => void loadCitations());
      details.addEventListener("toggle", () => {
        if (details.open) void loadCitations();
        else cancelPending();
      });
      details.addEventListener("detail:restore", cancelPending);
    }
    article.append(strong, definition, variants, details,
      createLexicalDiscovery(ctx, showStrong, group, "origins", isCurrent),
      createLexicalDiscovery(ctx, showStrong, group, "spelling", isCurrent));
    lemmas.append(article);
  }

  if (result.limitations?.length) {
    const note = document.createElement("p");
    note.className = "search-limitation";
    note.textContent = result.limitations.join(" ");
    root.append(note);
  }
  container.append(root);
}

function renderSearchResults(ctx, showStrong, container, summary, results, query, collection, scope, limit, isCurrent, incomplete) {
  container.replaceChildren();
  const capped = results.length >= limit ? `first ${limit}` : String(results.length);
  const scopeLabel =
    collection === "lexicon"
      ? scope === "all"
        ? "Hebrew and Greek lexicon"
        : `${scope} lexicon`
      : scope === "book"
        ? "this book"
        : collection === "verses"
          ? "this translation"
          : "all books";
  summary.textContent = `${capped} result${results.length === 1 ? "" : "s"} in ${scopeLabel}.`;
  if (incomplete) summary.textContent += " " + incompleteVerseSearch;

  if (!results.length) {
    const empty = document.createElement("p");
    empty.textContent = incomplete ? "No matching verses in the verified records." : "No matching records found.";
    container.append(empty);
    return;
  }

  container.append(
    createDetailList(results, (li, result) => {
      li.className = "search-result";
      const top = document.createElement("div");
      top.className = "search-result-top";
      const labelButton = document.createElement("button");
      labelButton.type = "button";
      labelButton.className = "link-button";
      labelButton.textContent = result.label;
      labelButton.addEventListener("click", () => {
        if (result.strong_token) {
          showStrong(result.strong_token, { pin: true, force: true });
          return;
        }
        if (result.location) {
          void ctx.goToLocation(result.location.book_id, result.location.chapter, result.location.verse_start || 1);
        }
      });
      top.append(labelButton);
      const meta = document.createElement("span");
      meta.className = "reference-meta";
      meta.textContent = result.meta;
      top.append(meta);

      const text = document.createElement("div");
      text.className = "search-result-text";
      appendHighlightedSearchText(text, result.text, query);
      li.append(top, text);
      if (collection === "verses" && result.kind === "verse" && ctx.readerCitationUI) {
        li.append(ctx.readerCitationUI.passageAction({ translationId: result.translation_id,
          reference: result.location, verseBook: result.verseBook,
          verses: [{ verse: result.location.verse_start, text: result.text }], surface: "search", isCurrent }));
      }
    }),
  );
}

export function createSearchView(ctx, { showStrong }) {
  return function showSearch() {
    if (!ctx.canUseCapability?.("search")) {
      const unavailable = document.createElement("section");
      unavailable.className = "study-empty-state physical-pack-unavailable";
      const heading = document.createElement("h3");
      heading.tabIndex = -1;
      heading.textContent = "Search unavailable";
      const message = document.createElement("p");
      message.textContent = capabilityMessage(ctx.getCapabilityState?.("search"));
      unavailable.append(heading, message);
      setDetail("Search", unavailable, { viewId: DETAIL_VIEW_IDS.search });
      heading.focus();
      return;
    }
    const wrap = document.createElement("div");
    wrap.className = "search-panel";
    const heading = document.createElement("h3");
    heading.textContent = "Search";

    const form = document.createElement("form");
    form.className = "search-form";

    const queryLabel = document.createElement("label");
    const queryText = document.createElement("span");
    queryText.textContent = "Query";
    const queryInput = document.createElement("input");
    queryInput.name = "query";
    queryInput.required = true;
    queryInput.minLength = 2;
    queryInput.placeholder = "wisdom";
    queryLabel.append(queryText, queryInput);

    const berean = ctx.state.manifest?.interlinear_format === "berean-v1";
    const collectionLabel = document.createElement("label");
    const collectionText = document.createElement("span");
    collectionText.textContent = "Collection";
    const collectionSelect = document.createElement("select");
    collectionSelect.name = "collection";
    [
      ["verses", "Bible verses", true],
      ["word-study", "Word study", true],
      ["lexicon", "Strong's lexicon", ctx.canUseCapability?.("lexicon-language-metadata") === true],
      ["commentaries", "Commentaries", ctx.canUseCapability?.("commentary") === true],
      ["outlines", "Outlines", ctx.canUseCapability?.("outlines") === true],
    ].forEach(([value, label, available]) => {
      if (berean && value !== "verses") return;
      const item = document.createElement("option");
      item.value = value;
      item.textContent = label;
      item.disabled = !available;
      collectionSelect.append(item);
    });
    collectionLabel.append(collectionText, collectionSelect);

    const scopeLabel = document.createElement("label");
    const scopeText = document.createElement("span");
    scopeText.textContent = "Scope";
    const scopeSelect = document.createElement("select");
    scopeSelect.name = "scope";
    scopeLabel.append(scopeText, scopeSelect);

    const updateScopeOptions = () => {
      const current = scopeSelect.value;
      scopeSelect.replaceChildren();
      const options = berean ? [["translation","All 66 books"],["book","Current book"]] :
        collectionSelect.value === "word-study"
          ? [["translation", "Selected translation"]]
          : collectionSelect.value === "lexicon"
          ? [
            ["all", "Hebrew and Greek"],
            ["hebrew", "Hebrew"],
            ["greek", "Greek"],
          ]
          : collectionSelect.value === "verses"
            ? [
              ["book", "Current book"],
              ["translation", "Selected translation"],
            ]
            : [
              ["book", "Current book"],
              ["all", "All books"],
            ];
      options.forEach(([value, label]) => {
        const item = document.createElement("option");
        item.value = value;
        item.textContent = label;
        scopeSelect.append(item);
      });
      if (options.some(([value]) => value === current)) scopeSelect.value = current;
    };
    collectionSelect.addEventListener("change", updateScopeOptions);
    updateScopeOptions();

    const limitLabel = document.createElement("label");
    const limitText = document.createElement("span");
    limitText.textContent = "Limit";
    const limitInput = document.createElement("input");
    limitInput.name = "limit";
    limitInput.type = "number";
    limitInput.min = "10";
    limitInput.max = "250";
    limitInput.step = "10";
    limitInput.value = "80";
    limitLabel.append(limitText, limitInput);

    const actions = document.createElement("div");
    actions.className = "search-actions";
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "mini-button";
    submit.textContent = "Search";
    actions.append(submit);

    form.append(queryLabel, collectionLabel, scopeLabel, limitLabel, actions);
    const resultSlot = document.createElement("div");
    resultSlot.className = "search-results";

    const summary = document.createElement("div");
    summary.className = "search-summary";
    summary.setAttribute("role", "status");
    const resultList = document.createElement("div");
    resultSlot.append(summary, resultList);

    let runId = 0, pending = false;
    const invalidate = () => {
      runId += 1;
      pending = false;
      if (summary.textContent && summary.textContent !== "Search again to update results.") summary.textContent = "Search again to update results.";
      resultList.replaceChildren();
    };
    form.addEventListener("input", invalidate);
    form.addEventListener("change", invalidate);
    wrap.dataset.detailRestore = "true";
    wrap.addEventListener("detail:restore", () => { if (pending) invalidate(); });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const query = queryInput.value.trim();
      const collection = collectionSelect.value;
      const scope = scopeSelect.value;
      const limit = Math.max(10, Math.min(250, Number(limitInput.value || 80)));
      if (query.length < 2) return;

      invalidate();
      if (!searchTerms(query).length) {
        summary.textContent = "Enter a searchable word such as wisdom. The index skips common words like “and” and “the”.";
        return;
      }
      const currentRun = runId;
      const surface = captureScriptureSurface(ctx, wrap);
      const isCurrent = () => currentRun === runId && surface.isCurrent();
      // Keep translation/book inputs fixed across every await in this search.
      const searchContext = { ...ctx, state: { ...ctx.state } };
      pending = true;
      summary.textContent = "Searching index…";
      let incomplete = false;
      runSearch(searchContext, query, collection, scope, limit, () => { incomplete = true; })
        .then((results) => {
          if (!isCurrent() || !surface.isPendingCurrent()) return;
          pending = false;
          if (collection === "word-study") renderConceptSearchResults(ctx, showStrong, resultList, summary, results, query, isCurrent);
          else renderSearchResults(ctx, showStrong, resultList, summary, results, query, collection, scope, limit, isCurrent, incomplete);
        })
        .catch(() => {
          if (!isCurrent() || !surface.isPendingCurrent()) return;
          pending = false;
          summary.textContent = "Search failed. Try searching again.";
        });
    });

    wrap.append(heading, form, resultSlot);
    setDetail("Search", wrap, { viewId: DETAIL_VIEW_IDS.search });
    queryInput.focus();
  };
}
