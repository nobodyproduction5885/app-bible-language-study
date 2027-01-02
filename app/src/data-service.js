import { DATA_ROOT } from "./config.js";
import { explicitOriginReferences, lexiconIdentity, lexiconInputDescriptors, orthographicCandidates } from "./lexical-discovery.js";

const cache = new Map();
const pendingCache = new Map();
const scripturePassagePending = new Map();
const languageMetadataCache = new Map();
const sourceByPath = new Map();
const LANGUAGE_METADATA_VERSION = "clean-app-v1-sofit4";
const STUDY_DATA_VERSION = "clean-app-v1-strongs-restore1";
let physicalResolver = null;
let physicalResolverEpoch = 0;
let dataAdapter = null;
let optionalDatasets = {};

// Translations that ship a Strong's overlay (word-to-word tagging) like BSB.
const STRONGS_OVERLAY_TRANSLATIONS = new Set(["bsb", "kjv", "ylt"]);

function versionedStudyPath(path) {
  return `${path}?v=${STUDY_DATA_VERSION}`;
}

export function configurePhysicalPackResolver(resolver = null) {
  physicalResolver = resolver;
  physicalResolverEpoch += 1;
  pendingCache.clear();
  sourceByPath.clear();
}

export function configureDataAdapter(adapter) {
  if (!adapter || typeof adapter.fetchResponse !== "function") {
    throw new Error("A data adapter with fetchResponse(path) is required.");
  }
  dataAdapter = adapter;
  optionalDatasets = {};
  physicalResolverEpoch += 1;
  pendingCache.clear();
  sourceByPath.clear();
}

export function invalidatePhysicalPackData(packIds = []) {
  physicalResolverEpoch += 1;
  pendingCache.clear();
  sourceByPath.clear();
  const ids = new Set(packIds || []);
  for (const key of cache.keys()) {
    if (!ids.size || [...ids].some((id) => key.startsWith(`${id}@`))) cache.delete(key);
  }
}

export async function fetchJson(path) {
  const pendingKey = `${physicalResolverEpoch}:${path}`;
  if (pendingCache.has(pendingKey)) return pendingCache.get(pendingKey);
  const pending = (async () => {
    const managed = physicalResolver ? await physicalResolver(path) : null;
    const sourceKey = managed?.source_key || "bundled_static_data";
    sourceByPath.set(path, Object.freeze({
      source_key: sourceKey,
      runtime_source: managed?.runtime_source || "bundled_static_data",
      pack_id: managed?.pack_id || null,
      version: managed?.version || null,
      content_identity: managed?.content_identity || sourceKey,
    }));
    const cacheKey = `${sourceKey}|${path}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    if (!managed?.response && !dataAdapter) throw new Error("Static data adapter is not configured.");
    const response = managed?.response || await dataAdapter.fetchResponse(path);
    if (!response.ok) {
      const error = new Error(`Could not load ${path}`);
      error.status = response.status;
      throw error;
    }
    const value = await response.json();
    cache.set(cacheKey, value);
    return value;
  })().finally(() => pendingCache.delete(pendingKey));
  pendingCache.set(pendingKey, pending);
  return pending;
}

export async function tryFetchJson(path) {
  try {
    return await fetchJson(path);
  } catch (error) {
    if (error?.detail?.managed_fallback_forbidden) throw error;
    return null;
  }
}

export function physicalDataSource(path) {
  return sourceByPath.get(path) || null;
}

export async function loadManifest() {
  const manifest = await fetchJson(`${DATA_ROOT}/manifest.json`);
  optionalDatasets = {...manifest?.optional_datasets, kjv_dictionary_cards:manifest?.comparison?.includes("kjv")};
  return manifest;
}

async function datasetAvailable(key) {
  const manifest = await tryFetchJson(`${DATA_ROOT}/manifest.json`);
  const optional = manifest?.optional_datasets;
  // Default to available unless the manifest explicitly marks the dataset as absent.
  return optional?.[key] !== false;
}

export async function translationCanLoadBook(translationId, bookId) {
  return Boolean(await tryFetchJson(`${DATA_ROOT}/verses/${translationId}/${bookId}.json`));
}

export async function loadReaderCoreBookData(translationId, bookId) {
  const verseBook = await fetchJson(`${DATA_ROOT}/verses/${translationId}/${bookId}.json`);

  if (translationId !== "bsb") {
    const hasOverlay = STRONGS_OVERLAY_TRANSLATIONS.has(translationId) && (await datasetAvailable("strongs"));
    const strongs = hasOverlay
      ? await tryFetchJson(versionedStudyPath(`${DATA_ROOT}/strongs/${translationId}/books/${bookId}.json`))
      : null;
    return {
      verseBook,
      footnotes: null,
      presentation: null,
      strongs,
    };
  }

  const [hasFootnotes, hasPresentation, hasStrongs] = await Promise.all([
    datasetAvailable("footnotes"),
    datasetAvailable("presentation"),
    datasetAvailable("strongs"),
  ]);
  const [footnotes, presentation, strongs] = await Promise.all([
    hasFootnotes ? tryFetchJson(versionedStudyPath(`${DATA_ROOT}/footnotes/bsb/${bookId}.json`)) : null,
    hasPresentation ? tryFetchJson(versionedStudyPath(`${DATA_ROOT}/presentation/bsb/books/${bookId}.json`)) : null,
    hasStrongs ? tryFetchJson(versionedStudyPath(`${DATA_ROOT}/strongs/bsb/books/${bookId}.json`)) : null,
  ]);

  return {
    verseBook,
    footnotes,
    presentation,
    strongs,
  };
}

async function loadOptionalBookDataset(datasetKey, path) {
  if (!(await datasetAvailable(datasetKey))) {
    return { availability: "unavailable", data: null };
  }
  return { availability: "available", data: await fetchJson(versionedStudyPath(path)) };
}

export function loadBookCrossrefs(bookId) {
  return loadOptionalBookDataset("crossrefs", `${DATA_ROOT}/crossrefs/${bookId}.json`);
}

export function loadBookOutline(bookId) {
  return loadOptionalBookDataset("outlines", `${DATA_ROOT}/outlines/books/${bookId}.json`);
}

export async function loadBookInterlinear(bookId, translationId) {
  if (translationId==="kjv" && optionalDatasets.kjv_dictionary_cards) {
    // The KJV provides English ranges and Strong's tags. Display the associated
    // dictionary lemmas in English order without borrowing Berean morphology.
    const [book,forms]=await Promise.all([
      fetchVerseBook("kjv",bookId),fetchJson(DATA_ROOT+"/kjv/dictionary-forms.json"),
    ]);
    const chapters={};
    for (const [ch,verses] of Object.entries(book.word_links)) {
      chapters[ch]={};
      for (const [v,links] of Object.entries(verses)) {
        chapters[ch][v]=links.map(([start,end,code,index])=>{
          const [lemma,roman,language]=forms[code];
          return [index,lemma,roman,"",code,Number(code.slice(1)),
            book.chapters[ch][v].slice(start,end),"",language,"Dictionary form"];
        });
      }
    }
    return {availability:"available",data:{book:book.book,format:"berean-v1",word_source:"kjv",chapters}};
  }
  return loadOptionalBookDataset("interlinear", `${DATA_ROOT}/interlinear/books/${bookId}.json`);
}

export function fetchCommentaryAggregate(bookId) {
  return tryFetchJson(versionedStudyPath(`${DATA_ROOT}/commentaries/verses/${bookId}.json`));
}

export function fetchCommentarySource(sourceId, bookId) {
  return tryFetchJson(versionedStudyPath(`${DATA_ROOT}/commentaries/source/${sourceId}/${bookId}.json`));
}

export function fetchSearchManifest() {
  return tryFetchJson(`${DATA_ROOT}/search/manifest.json`);
}

export function fetchSearchShard(path) {
  return tryFetchJson(`${DATA_ROOT}/${path}`);
}

export async function fetchVerseBook(translationId, bookId) {
  return tryFetchJson(`${DATA_ROOT}/verses/${translationId}/${bookId}.json`);
}

// Strict citation loading reuses the same translation/book cache and physical
// pack resolver as the Reader. It never falls back or mutates active-book state.
export function resolveScripturePassage(translationId, reference) {
  const key = JSON.stringify([physicalResolverEpoch, translationId, reference?.book_id,
    reference?.chapter, reference?.verse_start, reference?.chapter_end ?? reference?.chapter,
    reference?.verse_end ?? reference?.verse_start]);
  if (scripturePassagePending.has(key)) return scripturePassagePending.get(key);
  const pending = loadScripturePassage(translationId, reference).finally(() => scripturePassagePending.delete(key));
  scripturePassagePending.set(key, pending);
  return pending;
}

async function loadScripturePassage(translationId, reference) {
  const invalid = {status:"invalid", message:"This reference is outside the available chapter or verse boundaries."};
  if (!/^[a-z0-9_]+$/.test(translationId || "") || !/^[a-z0-9_]+$/.test(reference?.book_id || "")) return invalid;
  const startChapter = Number(reference.chapter), endChapter = Number(reference.chapter_end ?? reference.chapter);
  const startVerse = Number(reference.verse_start), endVerse = Number(reference.verse_end ?? reference.verse_start);
  if (![startChapter, endChapter, startVerse, endVerse].every(n => Number.isSafeInteger(n) && n > 0) ||
      endChapter < startChapter || (endChapter === startChapter && endVerse < startVerse)) return invalid;
  let book;
  try {
    book = await fetchJson(`${DATA_ROOT}/verses/${translationId}/${reference.book_id}.json`);
  } catch (error) {
    return error?.status === 404 || error?.detail?.managed_fallback_forbidden
      ? {status:"unavailable", message:"This passage is not available in the selected translation's installed data."}
      : {status:"error", message:"Scripture could not be loaded. Refresh scripture to try again."};
  }
  const unavailable = {status:"unavailable", message:"The complete passage is not available in this translation. No other version was substituted."};
  if (book?.translation?.id !== translationId || book?.book?.id !== reference.book_id) return unavailable;
  const chapterNumbers = Object.keys(book.chapters || {}).map(Number).filter(Number.isSafeInteger);
  if (!chapterNumbers.length) return unavailable;
  if (endChapter > Math.max(...chapterNumbers)) return invalid;
  const verses = [];
  for (let chapter = startChapter; chapter <= endChapter; chapter += 1) {
    const data = book.chapters[String(chapter)];
    if (!data) return unavailable;
    const numbers = Object.keys(data).map(Number).filter(n => Number.isSafeInteger(n) && n > 0);
    if (!numbers.length) return unavailable;
    const last = Math.max(...numbers);
    const from = chapter === startChapter ? startVerse : 1;
    const to = chapter === endChapter ? endVerse : last;
    if (from > last || to > last) return invalid;
    for (let verse = from; verse <= to; verse += 1) {
      const text = data[String(verse)];
      if (typeof text !== "string" || !text.trim()) return unavailable;
      verses.push({chapter, verse, text});
    }
  }
  return {status:"available", translation_id:translationId, translation_code:book.translation.code || translationId.toUpperCase(), verses};
}

// Cross References previews must use the selected edition and the complete
// structured passage. Keep the older best-effort resolvePassageText helper
// for its existing callers; it is not suitable for source-verified citations.
export async function resolveCrossReferencePassage(translationId, reference) {
  // This panel renders verse markers without chapter boundaries and its Cite
  // control accepts only one chapter. Never silently shorten a cross-chapter span.
  if (reference?.chapter_end != null && Number(reference.chapter_end) !== Number(reference.chapter)) {
    return { status: "unavailable", message: "This cross-chapter reference cannot be previewed as one complete passage." };
  }
  const passage = await resolveScripturePassage(translationId, reference);
  if (passage.status !== "available") return passage;
  const book = await fetchVerseBook(translationId, reference.book_id);
  if (book?.translation?.id !== translationId || book?.book?.id !== reference.book_id
    || !passage.verses.every(verse => book.chapters?.[verse.chapter]?.[verse.verse] === verse.text)) {
    return { status: "unavailable", message: "This complete passage is unavailable in the selected translation. No other edition was substituted." };
  }
  return { ...passage, book };
}

export async function fetchWordMapBook(translationId, bookId) {
  if (optionalDatasets.word_map === false) return null;
  return tryFetchJson(versionedStudyPath(`${DATA_ROOT}/analysis/word-map/${translationId}/${bookId}.json`));
}

function uniqueValues(values) {
  return [...new Set(values.filter(Boolean))];
}

function passageVerseRange(reference) {
  const start = Number(reference.verse_start || reference.verse || 1);
  const end = Number(reference.verse_end || reference.verse_start || reference.verse || start);
  return {
    start: Number.isFinite(start) && start > 0 ? start : 1,
    end: Number.isFinite(end) && end >= start ? end : start,
  };
}

export async function resolvePassageText(translationId, reference) {
  if (!reference?.book_id || !reference?.chapter) return null;
  const { start, end } = passageVerseRange(reference);
  const candidates = uniqueValues([translationId, "bsb"]);

  for (const candidate of candidates) {
    const book = await fetchVerseBook(candidate, reference.book_id);
    const chapter = book?.chapters?.[String(reference.chapter)];
    if (!chapter) continue;

    const verses = [];
    for (let verse = start; verse <= end; verse += 1) {
      const text = chapter[String(verse)];
      if (text) verses.push({ verse, text });
    }

    if (verses.length) {
      return {
        book,
        translation_id: candidate,
        translation_code: book.translation?.code || candidate.toUpperCase(),
        verses,
        text: verses.map((item) => `${item.verse}. ${item.text}`).join(" "),
      };
    }
  }

  return null;
}

export async function loadLanguageMetadata(language) {
  if (optionalDatasets.language_metadata === false) return null;
  if (language !== "hebrew" && language !== "greek") return null;
  if (languageMetadataCache.has(language)) return languageMetadataCache.get(language);
  const promise = Promise.all([
    fetchJson(`${DATA_ROOT}/language/${language}/alphabet.json?v=${LANGUAGE_METADATA_VERSION}`),
    fetchJson(`${DATA_ROOT}/language/${language}/marks.json?v=${LANGUAGE_METADATA_VERSION}`),
  ]).then(([alphabet, marks]) => ({ alphabet, marks }));
  languageMetadataCache.set(language, promise);
  return promise;
}

function lexiconChunkId(strongNumber) {
  return String(Math.floor(Number(strongNumber || 0) / 1000) * 1000).padStart(4, "0");
}

export async function fetchLexiconEntry(strongCode) {
  if (optionalDatasets.lexicon === false) return null;
  const match = String(strongCode || "").match(/^([HG])(\d+)/i);
  if (!match) return null;
  const prefix = match[1].toUpperCase();
  const number = Number(match[2]);
  const entries = await lexiconEntries(prefix, number);
  return entries?.[prefix + number] || null;
}

async function lexiconEntries(prefix, number) {
  const language = prefix === "H" ? "hebrew" : "greek";
  const path = DATA_ROOT + "/lexicon/" + language + "/" + lexiconChunkId(number) + ".json";
  return (await tryFetchJson(versionedStudyPath(path)))?.entries;
}

// Skip gaps in the dictionary numbering without retrying a missing data file.
export async function adjacentLexiconEntry(code, direction) {
  if (optionalDatasets.lexicon === false || !/^[HG][1-9]\d{0,3}$/.test(code) || ![1, -1].includes(direction)) return null;
  const prefix = code[0];
  const last = prefix === "G" ? 5624 : 8674;
  let number = Number(code.slice(1)) + direction;
  while (number > 0 && number <= last) {
    const chunk = lexiconChunkId(number);
    const entries = await lexiconEntries(prefix, number);
    if (!entries) return null;
    do {
      const entry = entries[prefix + number];
      if (entry) return entry;
      number += direction;
    } while (number > 0 && number <= last && lexiconChunkId(number) === chunk);
  }
  return null;
}

// Each request reuses the existing versioned lexicon cache and physical resolver.
// Manifest hashes describe recorded inputs; they are not hashes of a runtime
// managed response. Keep those two provenance fields separate.
export async function fetchLexiconDiscovery(strongCode, lane = "origins") {
  const epoch = physicalResolverEpoch;
  const isCurrent = () => epoch === physicalResolverEpoch;
  const unavailable = { status: "unavailable", isCurrent };
  if (typeof strongCode !== "string" || !/^[HG][1-9]\d{0,3}$/.test(strongCode) ||
      !["origins", "spelling"].includes(lane)) return unavailable;
  const language = strongCode[0] === "H" ? "hebrew" : "greek";
  const manifest = await fetchSearchManifest();
  const inputs = lexiconInputDescriptors(manifest, language);
  if (!isCurrent()) return { status: "stale", isCurrent };
  if (!inputs) return unavailable;
  const inputByPath = new Map(inputs.map(input => [input.path, input]));
  const loaded = new Map(), sources = [], unavailableChunks = new Set();
  let invalidEntries = 0;
  const loadChunk = async chunkPath => {
    if (loaded.has(chunkPath)) return loaded.get(chunkPath);
    const input = inputByPath.get(chunkPath);
    if (!input) { unavailableChunks.add(chunkPath); return new Map(); }
    const url = versionedStudyPath(`${DATA_ROOT}/${chunkPath}`);
    const chunk = await tryFetchJson(url);
    if (!isCurrent()) return new Map();
    const entries = new Map();
    if (chunk?.schema_version !== 1 || chunk.language !== language || !chunk.entries ||
        typeof chunk.entries !== "object" || Array.isArray(chunk.entries)) {
      unavailableChunks.add(chunkPath);
    } else {
      for (const [code, entry] of Object.entries(chunk.entries)) {
        const identity = lexiconIdentity(entry, language);
        if (!identity || identity.strong_code !== code || identity.chunk_path !== chunkPath) { invalidEntries += 1; continue; }
        entries.set(code, entry);
      }
      sources.push({ path: input.path, recorded_sha256: input.sha256, recorded_bytes: input.bytes, runtime: physicalDataSource(url) });
    }
    loaded.set(chunkPath, entries);
    return entries;
  };
  const seedPath = `lexicon/${language}/${lexiconChunkId(Number(strongCode.slice(1)))}.json`;
  const seed = (await loadChunk(seedPath)).get(strongCode);
  if (!isCurrent()) return { status: "stale", isCurrent };
  if (!seed) return unavailable;
  const result = { status: "available", seed, sources, isCurrent, unavailable_chunks: [], invalid_entries: 0 };
  if (lane === "origins") {
    const explicit = explicitOriginReferences(seed);
    if (!explicit) return unavailable;
    const items = [];
    let missing = 0;
    for (const reference of explicit.references) {
      const entry = (await loadChunk(reference.chunk_path)).get(reference.strong_code);
      if (!isCurrent()) return { status: "stale", isCurrent };
      if (entry) items.push({ entry, reference, relationship: "Lexicon origin reference" });
      else missing += 1;
    }
    result.origins = { items, total: explicit.references.length, invalid_count: explicit.invalid_count, missing_count: missing };
    if (explicit.invalid_count || missing) result.status = "partial";
  } else {
    for (const input of inputs) {
      await loadChunk(input.path);
      if (!isCurrent()) return { status: "stale", isCurrent };
    }
    result.spelling = orthographicCandidates(seed, [...loaded.values()].flatMap(entries => [...entries.values()]));
    if (!result.spelling) return unavailable;
    result.expected_entries = manifest.generated.lexicon.find(item => item.language === language).records;
    result.loaded_entries = [...loaded.values()].reduce((total, entries) => total + entries.size, 0);
    if (result.loaded_entries !== result.expected_entries) result.status = "partial";
  }
  result.unavailable_chunks = [...unavailableChunks];
  result.invalid_entries = invalidEntries;
  if (unavailableChunks.size || invalidEntries) result.status = "partial";
  return result;
}

export async function loadOriginalSourceTexts({ manifest, bookId, chapter }, language, verse) {
  const candidateIds = language === "greek" ? ["nestle", "tr94"] : ["wlc", "wlco"];
  const sourceDefinitions = manifest?.original_language_sources || [];
  const availableSourceIds = new Set(sourceDefinitions.map((item) => item.id));
  const sourceIds = candidateIds.filter((sourceId) => availableSourceIds.has(sourceId));
  const results = [];
  for (const sourceId of sourceIds) {
    const book = await tryFetchJson(`${DATA_ROOT}/verses/${sourceId}/${bookId}.json`);
    const text = book?.chapters?.[chapter]?.[verse];
    const sourceDefinition = sourceDefinitions.find((item) => item.id === sourceId);
    if (text) {
      results.push({
        id: sourceId,
        code: sourceDefinition?.code || sourceId.toUpperCase(),
        label: sourceDefinition?.name || sourceDefinition?.code || sourceId.toUpperCase(),
        language: sourceDefinition?.language || language,
        script: sourceDefinition?.script || (language === "hebrew" ? "Hebrew" : "Greek"),
        variant: sourceDefinition?.variant || null,
        text,
      });
    }
  }
  return results;
}
