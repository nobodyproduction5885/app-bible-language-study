// Discovery describes existing lexicon records. It does not establish lexical
// identity, witness alignment, or a new relationship from spelling or prose.
export const SPELLING_CANDIDATE_LIMIT = 12;

export function lexiconIdentity(record, language = null) {
  if (!record || typeof record !== "object") return null;
  const code = record.strong_code;
  if (typeof code !== "string" || !/^[HG][1-9]\d{0,3}$/.test(code)) return null;
  const number = Number(code.slice(1));
  const expectedLanguage = code[0] === "H" ? "hebrew" : "greek";
  if (record.strong_number !== number || record.language !== expectedLanguage ||
      (language !== null && language !== expectedLanguage) ||
      record.source_path !== `strongs/${expectedLanguage}/${number}.htm`) return null;
  return {
    strong_code: code, strong_number: number, language: expectedLanguage,
    source_path: record.source_path,
    chunk_path: `lexicon/${expectedLanguage}/${String(Math.floor(number / 1000) * 1000).padStart(4, "0")}.json`,
  };
}

export function lexiconInputDescriptors(manifest, language) {
  if (!["hebrew", "greek"].includes(language) || !Array.isArray(manifest?.generated?.lexicon)) return null;
  const descriptors = manifest.generated.lexicon.filter(item => item?.language === language);
  if (descriptors.length !== 1) return null;
  const descriptor = descriptors[0];
  if (descriptor.path !== `search/lexicon/${language}.json` || !Array.isArray(descriptor.inputs) ||
      !descriptor.inputs.length || descriptor.inputs.length > 10 ||
      !Number.isSafeInteger(descriptor.records) || descriptor.records <= 0) return null;
  const paths = new Set();
  const pattern = new RegExp(`^lexicon/${language}/[0-9]000\\.json$`);
  for (const input of descriptor.inputs) {
    if (!input || typeof input.path !== "string" || !pattern.test(input.path) || paths.has(input.path) ||
        !Number.isSafeInteger(input.bytes) || input.bytes <= 0 ||
        typeof input.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.sha256)) return null;
    paths.add(input.path);
  }
  return descriptor.inputs.map(input => ({ path: input.path, bytes: input.bytes, sha256: input.sha256 }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export function explicitOriginReferences(seed) {
  const identity = lexiconIdentity(seed);
  if (!identity || !Array.isArray(seed.word_origin_refs)) return null;
  const references = [], seen = new Set();
  let invalid_count = 0;
  for (const reference of seed.word_origin_refs) {
    const target = lexiconIdentity(reference, identity.language);
    if (!target || typeof reference.label !== "string" || !reference.label.trim() ||
        target.strong_code === identity.strong_code) { invalid_count += 1; continue; }
    if (seen.has(target.strong_code)) continue;
    seen.add(target.strong_code);
    references.push({ ...target, label: reference.label });
  }
  references.sort((a, b) => a.strong_number - b.strong_number);
  return { references, invalid_count };
}

function scriptWord(entry) {
  if (typeof entry.original_word !== "string") return null;
  const value = entry.original_word.normalize("NFC");
  const script = entry.language === "hebrew" ? /\p{Script=Hebrew}/u : /\p{Script=Greek}/u;
  const characters = Array.from(value);
  if (!characters.length || characters.length > 100 ||
      !characters.some(char => /\p{Letter}/u.test(char) && script.test(char)) ||
      characters.some(char => !(/\p{Letter}/u.test(char) && script.test(char)) && !/\p{Mark}/u.test(char))) return null;
  return characters;
}

function oneEditDistance(left, right) {
  if (Math.abs(left.length - right.length) > 1) return 2;
  let a = 0, b = 0, edits = 0;
  while (a < left.length && b < right.length) {
    if (left[a] === right[b]) { a += 1; b += 1; continue; }
    edits += 1;
    if (edits > 1) return 2;
    if (left.length >= right.length) a += 1;
    if (right.length >= left.length) b += 1;
  }
  return edits + left.length - a + right.length - b;
}

export function orthographicCandidates(seed, entries, { limit = SPELLING_CANDIDATE_LIMIT } = {}) {
  if (!Number.isInteger(limit) || limit < 0 || limit > SPELLING_CANDIDATE_LIMIT) throw new RangeError("Invalid spelling candidate limit.");
  const identity = lexiconIdentity(seed), source = identity && scriptWord(seed);
  if (!source || !Array.isArray(entries)) return null;
  const byCode = new Map(), duplicates = new Set();
  let invalid_count = 0, unsupported_count = 0;
  for (const entry of entries) {
    const candidate = lexiconIdentity(entry, identity.language);
    if (!candidate) { invalid_count += 1; continue; }
    if (byCode.has(candidate.strong_code)) { duplicates.add(candidate.strong_code); invalid_count += 1; }
    else byCode.set(candidate.strong_code, entry);
  }
  const items = [];
  for (const [code, entry] of byCode) {
    if (code === identity.strong_code || duplicates.has(code)) continue;
    const word = scriptWord(entry);
    if (!word) { unsupported_count += 1; continue; }
    const distance = oneEditDistance(source, word);
    if (distance <= 1) items.push({ entry, distance });
  }
  items.sort((a, b) => a.distance - b.distance || a.entry.strong_number - b.entry.strong_number);
  return { items: items.slice(0, limit), total: items.length, truncated: items.length > limit, invalid_count, unsupported_count };
}
