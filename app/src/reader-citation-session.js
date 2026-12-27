import { createTheoryWorkingSet, applyTheoryCommand, projectTheoryPicker, validateTheoryWorkingSet, nextTheorySessionSequence } from "./theory-working-set.js";
import { normalizeTarget, createVerseTarget, createVerseRangeTarget } from "./semantic-targets.js";
import { createJohn10ContextFixture } from "./biblical-context/john10-fixture.js";
import { createBiblicalContextResolver } from "./biblical-context.js";
import { READER_THEORY_FIXTURE } from "./theory-reader-fixture.js";
export { READER_THEORY_FIXTURE } from "./theory-reader-fixture.js";

export const READER_CITATION_ROLES = Object.freeze({ Supports: "supports", Challenges: "challenges", Context: "contextualizes" });

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

export function prepareReaderCitation({ target, quote, verseBook, packageManifest }) {
  const unavailable = (reason) => Object.freeze({ status: "unavailable", reason });
  const canonical = normalizeTarget(target);
  const same = (a, b) => a === b || (a && b && typeof a === "object" && typeof b === "object" &&
    Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key) => Object.hasOwn(b, key) && same(a[key], b[key])));
  if (!canonical || !["verse", "verse_range", "text_span"].includes(canonical.target_type) || !same(target, canonical)) return unavailable("Select text within one verse, or a supported same-chapter passage.");
  const ref = canonical.reference;
  if (verseBook?.book?.id !== ref.book_id || verseBook?.translation?.id !== canonical.translation_id) return unavailable("The selected text is no longer loaded.");
  if (ref.verse_end - ref.verse_start >= 1000) return unavailable("This passage is too broad to cite.");
  const texts = [];
  for (let verse = ref.verse_start; verse <= ref.verse_end; verse += 1) {
    const text = verseBook.chapters?.[ref.chapter]?.[verse];
    if (typeof text !== "string" || !text.trim()) return unavailable("The complete packaged passage could not be verified.");
    texts.push(text);
  }
  // Range separators are deterministic; each verse retains its exact packaged bytes.
  const text = texts.join("\n");
  if (typeof text !== "string" || (canonical.target_type === "text_span" &&
    (!Number.isSafeInteger(canonical.anchor.char_start) || !Number.isSafeInteger(canonical.anchor.char_end) ||
     canonical.anchor.char_start < 0 || canonical.anchor.char_end > text.length || canonical.anchor.char_end <= canonical.anchor.char_start))) return unavailable("The exact selected source text could not be verified.");
  const selected = canonical.target_type === "text_span" ? text?.slice(canonical.anchor.char_start, canonical.anchor.char_end) : text;
  if (typeof selected !== "string" || !selected.trim() || quote !== selected ||
      (canonical.target_type === "text_span" && canonical.anchor.text_snapshot !== selected)) return unavailable("The exact selected source text could not be verified.");
  const packs = Array.isArray(packageManifest?.feature_packs)
    ? packageManifest.feature_packs.filter((entry) => entry?.id === "translation-" + canonical.translation_id) : [];
  const pack = packs[0];
  if (packs.length !== 1 || canonical.edition_id !== canonical.translation_id || !Array.isArray(pack.paths) || !pack.paths.includes("data/verses/" + canonical.translation_id) ||
      !/^sha256:[a-f0-9]{64}$/.test(pack.sha256)) return unavailable("Citation source revision is unavailable for this translation.");
  let bundle = null;
  let group = canonical.target_type === "verse_range" ? canonical : createVerseTarget(canonical);
  if (canonical.translation_id === "bsb" && ref.book_id === "john" && ref.chapter === 10 && ref.verse_start >= 22 && ref.verse_end <= 30) {
    try {
      const candidate = createJohn10ContextFixture(verseBook);
      const context = createBiblicalContextResolver(candidate)(canonical);
      const scene = context.frames?.find((frame) => frame.frame_kind === "scene");
      if (scene) { group = scene.scope; bundle = candidate; }
    } catch {
      // Unavailable reviewed context never invents authority or prevents a
      // separately verified scripture capture. Slice A will mark it incomplete.
    }
  }
  return freeze({ status: "available", bundle, input: {
    target: canonical, quoted_snapshot: quote,
    source_edition: { translation_id: canonical.translation_id, edition_id: canonical.edition_id, source_id: pack.id, version: pack.sha256 },
    evidence_group_scope: group, context_ref: bundle?.id ?? null,
  } });
}

// Visible non-Reader passages use the same verifier and session as Reader captures.
// Preview labels, lexical snippets and edition metadata never supply quote authority.
export function preparePassageCitation({ translationId, reference, verses, verseBook, packageManifest }) {
  const unavailable = reason => Object.freeze({ status: "unavailable", reason });
  const integer = value => (typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value))) &&
    Number.isSafeInteger(Number(value)) && Number(value) > 0;
  if (!reference || ![reference.chapter, reference.verse_start, reference.verse_end ?? reference.verse_start,
    reference.chapter_end ?? reference.chapter].every(integer)) return unavailable("This reference has unsupported chapter or verse bounds.");
  const chapter = Number(reference.chapter), start = Number(reference.verse_start), end = Number(reference.verse_end ?? start);
  if (Number(reference.chapter_end ?? chapter) !== chapter) return unavailable("Cross-chapter citation ranges are not supported yet.");
  if (end < start || end - start >= 1000) return unavailable("This verse range is not supported.");
  const input = { translation_id: translationId, book_id: reference.book_id, chapter, verse_start: start, verse_end: end };
  const target = start === end ? createVerseTarget(input) : createVerseRangeTarget(input);
  if (!target || target.translation_id !== translationId || target.reference.book_id !== reference.book_id) return unavailable("The canonical Scripture target could not be verified.");
  if (!Array.isArray(verses) || verses.length !== end - start + 1 || verses.some((item, index) =>
    !item || !integer(item.verse) || Number(item.verse) !== start + index ||
    (item.chapter != null && (!integer(item.chapter) || Number(item.chapter) !== chapter)) ||
    typeof item.text !== "string" || item.text !== verseBook?.chapters?.[chapter]?.[start + index])) {
    return unavailable("The complete displayed passage does not match the packaged source.");
  }
  return prepareReaderCitation({ target, quote: verses.map(item => item.text).join("\n"), verseBook, packageManifest });
}

export function createReaderCitationSession(profile, { workingSet = null } = {}) {
  if (profile !== "lab") throw new TypeError("Reader citations require Lab");
  if (workingSet) validateTheoryWorkingSet(workingSet, { profile });
  let working = workingSet || createTheoryWorkingSet({ profile });
  let collecting = false;
  const execute = (command, bundle = null) => {
    working = applyTheoryCommand(working, command, { profile, context_bundles: bundle ? [bundle] : [] });
    return working.command_log.find(entry => entry.command.id === command.id);
  };
  const dispatch = (type, values = {}, bundle = null) => {
    return execute({ id: "command:reader-citation:" + nextTheorySessionSequence(working), type, ...values }, bundle);
  };
  if (!workingSet) for (const theory of READER_THEORY_FIXTURE.theories) dispatch("create_theory", {
    topic: READER_THEORY_FIXTURE.topic, theory_id: theory.id, statement: theory.statement,
  });
  return Object.freeze({
    execute,
    getSnapshot: () => Object.freeze({ working, collecting }),
    picker: () => projectTheoryPicker(working, { profile }),
    collect(theoryId) {
      dispatch("set_active_theory", { theory_id: theoryId });
      dispatch("set_active_role", { role: "supports" });
      collecting = true;
    },
    done() { collecting = false; },
    role(role) { dispatch("set_active_role", { role }); },
    add(capture, theoryId = null) {
      if (capture?.status !== "available") throw new TypeError("Citation source unavailable");
      if (theoryId) dispatch("set_active_theory", { theory_id: theoryId });
      else if (!collecting) throw new TypeError("Choose a theory before citing");
      return dispatch("add_citation", { ...capture.input, citation_id: "citation:reader:" + nextTheorySessionSequence(working),
        role: theoryId ? "supports" : working.active_role }, capture.bundle);
    },
    change(citationId, role) { return dispatch("change_citation_role", { citation_id: citationId, role }); },
    undo() { return dispatch("undo_citation_mutation"); },
  });
}
