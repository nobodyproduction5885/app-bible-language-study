import { createSourceTokenTarget } from "./semantic-targets.js";

export const CONCEPT_SEARCH_SCHEMA_VERSION = 1;

export function normalizeConceptText(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function containsWholeConcept(value, query) {
  const text = ` ${normalizeConceptText(value)} `;
  const term = normalizeConceptText(query);
  return Boolean(term) && text.includes(` ${term} `);
}

export function exactQueryRanges(text, query) {
  const value = String(text || "");
  const needle = String(query || "").trim();
  if (!needle) return [];
  const lower = value.toLocaleLowerCase();
  const queryLower = needle.toLocaleLowerCase();
  const ranges = [];
  let from = 0;
  while (from <= lower.length - queryLower.length) {
    const start = lower.indexOf(queryLower, from);
    if (start < 0) break;
    ranges.push({ start, end: start + queryLower.length });
    from = start + Math.max(1, queryLower.length);
  }
  return ranges;
}

function sourceToken(tuple) {
  if (!Array.isArray(tuple) || tuple.length < 9) return null;
  const tokenIndex = Number(tuple[0]);
  const strongCode = String(tuple[4] || "").trim().toUpperCase();
  if (!Number.isInteger(tokenIndex) || tokenIndex <= 0 || !/^[HG]\d+$/.test(strongCode)) return null;
  return {
    source_token_index: tokenIndex,
    original: String(tuple[1] || ""),
    transliteration: String(tuple[2] || ""),
    morphology: String(tuple[3] || ""),
    strong_code: strongCode,
    strong_number: Number(tuple[5]) || null,
    alignment: String(tuple[6] || ""),
    definition: String(tuple[7] || ""),
    language: String(tuple[8] || "").toLowerCase(),
  };
}

function spanRecord(tuple) {
  if (!Array.isArray(tuple) || tuple.length < 6) return null;
  const start = Number(tuple[2]);
  const end = Number(tuple[3]);
  const sourceTokenIndex = Number(tuple[1]);
  const strongCode = String(tuple[4] || "").trim().toUpperCase();
  if (![start, end, sourceTokenIndex].every(Number.isInteger) || start < 0 || end <= start || sourceTokenIndex <= 0) return null;
  return {
    strong_token_index: Number(tuple[0]) || null,
    source_token_index: sourceTokenIndex,
    start,
    end,
    strong_code: /^[HG]\d+$/.test(strongCode) ? strongCode : null,
    language: String(tuple[5] || "").toLowerCase(),
  };
}

function overlaps(a, b) {
  return a.start < b.end && b.start < a.end;
}

function sourceTarget(translationId, location, token) {
  return createSourceTokenTarget(
    {
      translation_id: translationId,
      book_id: location.book_id,
      chapter: location.chapter,
      verse_start: location.verse_start,
    },
    {
      token_index: token.source_token_index,
      strong_code: token.strong_code,
      language: token.language,
      original: token.original,
    },
    translationId,
  );
}

export function mapExactEnglishResult(result, wordMapBook, interlinearBook, query, translationId) {
  const location = result?.location || {};
  const chapter = String(location.chapter || "");
  const verse = String(location.verse_start || "");
  const ranges = exactQueryRanges(result?.text, query);
  if (!ranges.length || !chapter || !verse) return [];

  const rawTokens = interlinearBook?.chapters?.[chapter]?.[verse] || [];
  const tokens = rawTokens.map(sourceToken).filter(Boolean);
  const tokenByIndex = new Map(tokens.map((token) => [token.source_token_index, token]));
  const spans = (wordMapBook?.chapters?.[chapter]?.[verse] || []).map(spanRecord).filter(Boolean);
  const mappings = new Map();

  const add = (token, reason, span = null) => {
    if (!token) return;
    const key = `${token.source_token_index}:${token.strong_code}`;
    const prior = mappings.get(key) || {
      ...token,
      target: sourceTarget(translationId, location, token),
      location: { book_id: location.book_id, chapter, verse_start: verse },
      reference: result.label,
      translation_text: result.text,
      reasons: [],
      lexical_query_support:
        containsWholeConcept(token.definition, query) ||
        normalizeConceptText(token.alignment) === normalizeConceptText(query),
      provenance: {
        authority: "bundled_interlinear_word_map",
        word_map_source: wordMapBook?.source || null,
      },
    };
    if (!prior.reasons.includes(reason)) prior.reasons.push(reason);
    if (span && !prior.translation_span) prior.translation_span = { start: span.start, end: span.end };
    mappings.set(key, prior);
  };

  for (const span of spans) {
    if (!ranges.some((range) => overlaps(range, span))) continue;
    const token = tokenByIndex.get(span.source_token_index);
    if (!token) continue;
    if (span.strong_code && token.strong_code !== span.strong_code) continue;
    add(token, "translation_span_overlap", span);
  }
  for (const token of tokens) {
    if (containsWholeConcept(token.alignment, query)) add(token, "interlinear_alignment");
  }

  return [...mappings.values()].sort((a, b) => a.source_token_index - b.source_token_index);
}

export function promotedLemmaGroups(mappings, query) {
  const groups = new Map();
  for (const mapping of mappings || []) {
    if (!mapping?.lexical_query_support || !mapping.strong_code) continue;
    const group = groups.get(mapping.strong_code) || {
      strong_code: mapping.strong_code,
      language: mapping.language,
      original: mapping.original,
      transliteration: mapping.transliteration,
      morphology: mapping.morphology,
      definition: mapping.definition,
      evidence: [],
      occurrences: [],
      alternate_renderings: [],
    };
    group.evidence.push({
      target_id: mapping.target?.target_id || null,
      reference: mapping.reference,
      reasons: [...mapping.reasons],
      alignment: mapping.alignment,
    });
    groups.set(mapping.strong_code, group);
  }
  return [...groups.values()].sort((a, b) => a.strong_code.localeCompare(b.strong_code, undefined, { numeric: true }));
}

export function occurrencesForStrongCodes(wordMapBook, verseBook, strongCodes, translationId) {
  const wanted = new Set(strongCodes || []);
  if (!wanted.size) return [];
  const results = [];
  const bookId = wordMapBook?.book?.id || verseBook?.book?.id;
  const bookName = verseBook?.book?.name || wordMapBook?.book?.name || bookId;
  for (const [chapter, verses] of Object.entries(wordMapBook?.chapters || {})) {
    for (const [verse, rawSpans] of Object.entries(verses || {})) {
      const text = verseBook?.chapters?.[chapter]?.[verse];
      if (typeof text !== "string") continue;
      for (const rawSpan of rawSpans || []) {
        const span = spanRecord(rawSpan);
        if (!span?.strong_code || !wanted.has(span.strong_code)) continue;
        const rendering = text.slice(span.start, span.end).trim();
        const token = {
          source_token_index: span.source_token_index,
          strong_code: span.strong_code,
          language: span.language,
          original: "",
        };
        results.push({
          strong_code: span.strong_code,
          language: span.language,
          reference: `${bookName} ${chapter}:${verse}`,
          rendering,
          text,
          location: { book_id: bookId, chapter, verse_start: verse },
          target: sourceTarget(translationId, { book_id: bookId, chapter, verse_start: verse }, token),
          provenance: {
            authority: "bundled_translation_word_map",
            word_map_source: wordMapBook?.source || null,
          },
        });
      }
    }
  }
  return results;
}

// This is a source-qualified occurrence locator, never quotation authority.
// The shared passage verifier must still load the matching packaged verse and
// verify the translation, edition and exact text before offering Cite.
export function mappedStrongOccurrenceVerse(item, strongCode, translationId) {
  const ref = item?.location, target = item?.target;
  const positive = value => (typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value))) &&
    Number.isSafeInteger(Number(value)) && Number(value) > 0;
  if (!/^[HG]\d+$/.test(strongCode || "") || !/^[a-z0-9_]+$/.test(translationId || "") ||
      !/^[a-z0-9_]+$/.test(ref?.book_id || "") || !positive(ref?.chapter) || !positive(ref?.verse_start) ||
      item.strong_code !== strongCode || target?.target_type !== "source_token" ||
      target.translation_id !== translationId || target.edition_id !== translationId ||
      target.reference?.book_id !== ref.book_id ||
      Number(target.reference?.chapter) !== Number(ref.chapter) ||
      Number(target.reference?.verse_start) !== Number(ref.verse_start) ||
      Number(target.reference?.verse_end) !== Number(ref.verse_start) ||
      !positive(target.token?.token_index) || target.token?.strong_code !== strongCode ||
      item.provenance?.authority !== "bundled_translation_word_map" ||
      item.provenance.word_map_source?.verse_path !== `data/verses/${translationId}/${ref.book_id}.json` ||
      typeof item.text !== "string" || !item.text.trim()) return null;
  return {
    translationId,
    reference: { book_id: ref.book_id, chapter: ref.chapter, verse_start: ref.verse_start },
    verses: [{ verse: ref.verse_start, text: item.text }],
  };
}

// A current-book navigation list, not citation or source-token authority.
export function lexicalDiscoveryMappedVerses(wordMapBook, verseBook, strongCode, translationId, bookId) {
  if (!/^[HG][1-9]\d{0,3}$/.test(strongCode || "") || !/^[a-z0-9_]+$/.test(translationId || "") ||
      !/^[a-z0-9_]+$/.test(bookId || "") || wordMapBook?.book?.id !== bookId || verseBook?.book?.id !== bookId ||
      verseBook?.translation?.id !== translationId ||
      wordMapBook?.source?.verse_path !== `data/verses/${translationId}/${bookId}.json` ||
      wordMapBook?.source?.strongs_path !== `data/strongs/${translationId}/books/${bookId}.json` ||
      !wordMapBook.chapters || typeof wordMapBook.chapters !== "object" || Array.isArray(wordMapBook.chapters) ||
      !verseBook.chapters || typeof verseBook.chapters !== "object" || Array.isArray(verseBook.chapters)) return null;
  for (const [chapter, verses] of Object.entries(wordMapBook.chapters)) {
    if (!/^[1-9]\d*$/.test(chapter) || !verses || typeof verses !== "object" || Array.isArray(verses)) return null;
    for (const [verse, spans] of Object.entries(verses)) {
      if (!/^[1-9]\d*$/.test(verse) || !Array.isArray(spans)) return null;
      for (const raw of spans.filter(span => String(span?.[4] || "").trim().toUpperCase() === strongCode)) {
        const span = spanRecord(raw), text = verseBook.chapters?.[chapter]?.[verse];
        if (raw[4] !== strongCode || !span || typeof text !== "string" || Array.isArray(verseBook.chapters[chapter]) ||
            typeof verseBook.chapters[chapter] !== "object" ||
            span.end > text.length || !text.slice(span.start, span.end).trim() ||
            span.language !== (strongCode[0] === "H" ? "hebrew" : "greek")) return null;
      }
    }
  }
  const unique = new Map();
  for (const item of occurrencesForStrongCodes(wordMapBook, verseBook, [strongCode], translationId)) {
    if (!mappedStrongOccurrenceVerse(item, strongCode, translationId)) return null;
    const key = `${item.location.chapter}:${item.location.verse_start}`;
    if (!unique.has(key)) unique.set(key, item);
  }
  return [...unique.values()].sort((a, b) => Number(a.location.chapter) - Number(b.location.chapter) || Number(a.location.verse_start) - Number(b.location.verse_start));
}

function uniqueOccurrenceKey(item) {
  return [
    item.strong_code,
    item.location?.book_id,
    item.location?.chapter,
    item.location?.verse_start,
    item.target?.token?.token_index,
  ].join(":");
}

export async function runConceptWordStudy({
  query,
  translationId,
  books = [],
  exactResults = [],
  loadWordMap,
  loadInterlinear,
  loadVerseBook,
  loadLexiconEntry = null,
}) {
  const normalized = normalizeConceptText(query);
  const result = {
    schema_version: CONCEPT_SEARCH_SCHEMA_VERSION,
    query: { surface: String(query || ""), normalized, language: "english", translation_id: translationId },
    lanes: {
      exact_english: {
        reason: "The searched English text appears in the selected translation.",
        items: (exactResults || []).map((item) => ({
          ...item,
          reason: "exact_english",
          provenance: { authority: "selected_translation_search_index", translation_id: translationId },
        })),
      },
      source_mapping: {
        reason: "Bundled translation word-map and interlinear records align source tokens to exact English occurrences.",
        items: [],
      },
      lemma_occurrences: {
        reason: "Only Strong identities with lexical evidence supporting the query are promoted to lemma occurrence groups.",
        groups: [],
      },
    },
    counts: { exact_english: exactResults.length, source_mapping: 0, lemmas: 0, lemma_occurrences: 0 },
    limitations: [
      "Origin references and spelling candidates are separate, optional discoveries within each lemma group; they do not expand these occurrence counts.",
      "Source mapping is available only where the bundled translation word-map and interlinear records provide evidence.",
    ],
    scan: { word_maps_loaded: 0, interlinear_books_loaded: 0, verse_books_loaded: 0 },
  };
  if (!normalized || !exactResults.length) return result;

  const wordMaps = new Map();
  const interlinears = new Map();
  const verseBooks = new Map();
  const wordMap = async (bookId) => {
    if (!wordMaps.has(bookId)) {
      wordMaps.set(bookId, Promise.resolve(loadWordMap(translationId, bookId)));
      result.scan.word_maps_loaded += 1;
    }
    return wordMaps.get(bookId);
  };
  const interlinear = async (bookId) => {
    if (!interlinears.has(bookId)) {
      interlinears.set(bookId, Promise.resolve(loadInterlinear(bookId)));
      result.scan.interlinear_books_loaded += 1;
    }
    return interlinears.get(bookId);
  };
  const verseBook = async (bookId) => {
    if (!verseBooks.has(bookId)) {
      verseBooks.set(bookId, Promise.resolve(loadVerseBook(translationId, bookId)));
      result.scan.verse_books_loaded += 1;
    }
    return verseBooks.get(bookId);
  };

  for (const exact of exactResults) {
    const bookId = exact.location?.book_id;
    if (!bookId) continue;
    const [map, language] = await Promise.all([wordMap(bookId), interlinear(bookId)]);
    if (!map || !language) continue;
    result.lanes.source_mapping.items.push(
      ...mapExactEnglishResult(exact, map, language, query, translationId),
    );
  }

  const lemmaGroups = promotedLemmaGroups(result.lanes.source_mapping.items, query);
  if (typeof loadLexiconEntry === "function") {
    for (const group of lemmaGroups) {
      const entry = await loadLexiconEntry(group.strong_code);
      if (!entry) continue;
      group.lexicon = {
        strong_code: entry.strong_code || group.strong_code,
        language: entry.language || group.language,
        original: entry.original_word || null,
        transliteration: entry.transliteration || null,
        part_of_speech: entry.part_of_speech || null,
      };
      group.language = entry.language || group.language;
      group.original = entry.original_word || group.original;
      group.transliteration = entry.transliteration || group.transliteration;
      group.morphology = entry.part_of_speech || group.morphology;
      group.definition =
        entry.summary || entry.short_definition || entry.meaning ||
        entry.concordance_definition || group.definition;
    }
  }
  const strongCodes = lemmaGroups.map((group) => group.strong_code);
  if (strongCodes.length) {
    const occurrences = [];
    for (const book of books || []) {
      const map = await wordMap(book.id);
      if (!map) continue;
      const hasWanted = Object.values(map.chapters || {}).some((verses) =>
        Object.values(verses || {}).some((spans) =>
          (spans || []).some((span) => strongCodes.includes(String(span?.[4] || "").toUpperCase())),
        ),
      );
      if (!hasWanted) continue;
      const verses = await verseBook(book.id);
      if (!verses) continue;
      occurrences.push(...occurrencesForStrongCodes(map, verses, strongCodes, translationId));
    }

    const seen = new Set();
    const uniqueOccurrences = occurrences.filter((item) => {
      const key = uniqueOccurrenceKey(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    for (const group of lemmaGroups) {
      group.occurrences = uniqueOccurrences.filter((item) => item.strong_code === group.strong_code);
      const renderings = new Map();
      for (const item of group.occurrences) {
        const normalizedRendering = normalizeConceptText(item.rendering);
        if (normalizedRendering && !renderings.has(normalizedRendering)) renderings.set(normalizedRendering, item.rendering);
      }
      group.alternate_renderings = [...renderings.values()].slice(0, 24);
    }
  }

  result.lanes.lemma_occurrences.groups = lemmaGroups;
  result.counts.source_mapping = result.lanes.source_mapping.items.length;
  result.counts.lemmas = lemmaGroups.length;
  result.counts.lemma_occurrences = lemmaGroups.reduce((total, group) => total + group.occurrences.length, 0);
  if (!lemmaGroups.length) {
    result.limitations.push("No source identity was promoted without lexical evidence tying it to the English query.");
  }
  return result;
}
