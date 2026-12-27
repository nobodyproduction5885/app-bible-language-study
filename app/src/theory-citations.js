import { normalizeTarget, createVerseTarget, createVerseRangeTarget } from "./semantic-targets.js";
import { createBiblicalContextResolver } from "./biblical-context.js";
import { copySnapshotData, exactSnapshotFields, validateHistoricalCitationContext } from "./theory-snapshot-validation.js";

export const THEORY_SCHEMA_VERSION = 1;
export const CITATION_ROLES = Object.freeze([
  "supports", "challenges", "qualifies", "contextualizes", "background", "parallel", "counterexample",
]);
export const ASSESSMENT_STATUSES = Object.freeze(["preliminary", "context_incomplete", "balanced_inconclusive"]);

const requireValue = (condition, message) => {
  if (!condition) throw new TypeError("Theory citations: " + message);
};
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
const identity = (value) => typeof value === "string" && /^[a-z][a-z0-9._:-]+$/.test(value);
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
const snapshot = (value) => freeze(JSON.parse(JSON.stringify(value)));
// Factory provenance is a validation brand, not a catalog or working set: no
// contents are retained and unreachable records can be collected. The strict
// v1 persistence adapter reconstructs records through their validated factories.
const factoryRecords = new WeakSet();
function record(type, values) {
  const result = { ...snapshot({ schema_version: THEORY_SCHEMA_VERSION, record_type: type, ...values }) };
  // Already immutable domain records retain their validation brand when nested.
  for (const [key, value] of Object.entries(values)) {
    if (factoryRecords.has(value)) result[key] = value;
  }
  freeze(result);
  factoryRecords.add(result);
  return result;
}
function requireRecord(value, type) {
  requireValue(value?.schema_version === THEORY_SCHEMA_VERSION && value.record_type === type && identity(value.id) &&
    factoryRecords.has(value), "invalid " + type + "; factory-created record required");
}
// Session consumers can validate existing records without cloning or rehydrating them.
export function validateTheoryRecord(value, type) {
  requireRecord(value, type);
  return true;
}
function fields(input, allowed) {
  requireValue(input && typeof input === "object" && !Array.isArray(input), "object required");
  requireValue(Object.keys(input).every((key) => allowed.includes(key)), "unsupported input field");
}
function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}
function canonicalTarget(input) {
  const target = normalizeTarget(input);
  requireValue(target && same(input, target), "target must already be canonical");
  requireValue(["verse", "verse_range", "text_span", "source_token", "source_token_span"].includes(target.target_type), "citation requires a bounded scripture selection");
  const numbers = [target.reference.chapter, target.reference.verse_start, target.reference.verse_end,
    target.anchor?.char_start, target.anchor?.char_end, target.token?.token_index,
    target.token_span?.token_start, target.token_span?.token_end].filter((value) => value !== undefined);
  requireValue(numbers.every(Number.isSafeInteger), "unsafe target coordinates");
  return target;
}

// Neutrality is structural: a topic has a question, never a winner or consensus field.
export function createTopic(input) {
  fields(input, ["id", "question"]);
  requireValue(identity(input.id) && nonempty(input.question), "topic identity and question required");
  return record("topic", input);
}
export function createTheory(input) {
  fields(input, ["id", "topic"]);
  requireRecord(input.topic, "topic");
  requireValue(identity(input.id), "theory identity required");
  return record("theory", { id: input.id, topic_id: input.topic.id });
}
function requireVersion(version) {
  requireRecord(version, "theory_version");
  requireValue(identity(version.theory_id) && identity(version.topic_id) && nonempty(version.statement) &&
    Number.isSafeInteger(version.revision) && version.revision > 0 &&
    version.id === versionIdentity(version), "invalid theory version identity");
}
// Lossless UTF-16 identity preserves exact wording, including lone surrogates.
// Append to the prior identity without re-encoding it: linear lineage growth,
// no hash collisions, random IDs, clock, mutable revision allocator or I/O.
const wordingIdentity = (text) => text.split("").map((unit) => unit.charCodeAt(0).toString(16).padStart(4, "0")).join("");
function versionIdentity(version) {
  const parent = version.supersedes_id ?? `${version.theory_id}:topic:${wordingIdentity(version.topic_id)}`;
  return `${parent}:v${version.revision}:${wordingIdentity(version.statement)}`;
}
function versionRecord(values) {
  return record("theory_version", { id: versionIdentity(values), ...values });
}
export function createTheoryVersion(input) {
  fields(input, ["theory", "statement"]);
  requireRecord(input.theory, "theory");
  requireValue(nonempty(input.statement), "theory statement required");
  return versionRecord({ theory_id: input.theory.id,
    topic_id: input.theory.topic_id, revision: 1, statement: input.statement, supersedes_id: null });
}
export function reviseTheoryVersion(previous, statement) {
  requireVersion(previous);
  requireValue(nonempty(statement), "theory statement required");
  if (statement === previous.statement) return previous;
  const revision = previous.revision + 1;
  requireValue(Number.isSafeInteger(revision), "version revision exhausted");
  return versionRecord({ theory_id: previous.theory_id,
    topic_id: previous.topic_id, revision, statement, supersedes_id: previous.id });
}
export function createClaim(input) {
  fields(input, ["id", "theory_version", "statement"]);
  requireVersion(input.theory_version);
  requireValue(identity(input.id) && nonempty(input.statement), "claim identity and statement required");
  return record("claim", { id: input.id, theory_version_id: input.theory_version.id, statement: input.statement });
}

// The passage scope is an explicit grouping decision, not an independence score.
// Edition/translation, theory, verse subdivision and citation role do not change its identity.
export function createEvidenceGroup(scope) {
  const target = canonicalTarget(scope);
  requireValue(["verse", "verse_range"].includes(target.target_type), "evidence group requires a passage");
  const { book_id, chapter, verse_start, verse_end } = target.reference;
  return record("evidence_group", { id: `evidence-group:${book_id}:${chapter}:${verse_start}:${verse_end}`,
    reference: { book_id, chapter, verse_start, verse_end }, independence: "not_established" });
}
function requireGroup(group, target) {
  requireRecord(group, "evidence_group");
  const ref = group.reference;
  const canonical = createVerseRangeTarget({ translation_id: target.translation_id, reference: ref });
  requireValue(ref && canonical && Number.isSafeInteger(ref.verse_end) && ref.verse_end >= ref.verse_start &&
    same(group, createEvidenceGroup(canonical)), "invalid evidence group");
  const selected = target.reference;
  requireValue(ref.book_id === selected.book_id && ref.chapter === selected.chapter &&
    ref.verse_start <= selected.verse_start && ref.verse_end >= selected.verse_end, "selection outside evidence group");
}

function captureContext(resolve, target) {
  const queries = [target];
  if (target.target_type === "verse_range") {
    // #89 does not promote verse-local observations to a whole-range fact.
    requireValue(target.reference.verse_end - target.reference.verse_start < 1000, "selection too broad");
    for (let verse = target.reference.verse_start; verse <= target.reference.verse_end; verse += 1) {
      queries.push(createVerseTarget({ translation_id: target.translation_id,
        book_id: target.reference.book_id, chapter: target.reference.chapter, verse }));
    }
  }
  const results = queries.map((query) => ({ query, lane: "selection", result: resolve ? resolve(query) : { status: "unavailable", reason: "not_supplied" } }));
  // Inspect containing scene context without promoting its local claims into the selection.
  const scenes = new Map(results.flatMap(({ result }) => (result.frames ?? [])
    .filter((frame) => frame.frame_kind === "scene").map((frame) => [frame.id, frame.scope])));
  const queried = new Set(queries.map((query) => query.target_id));
  for (const scope of scenes.values()) {
    const ref = scope.reference;
    if (!Number.isSafeInteger(ref.verse_end) || ref.verse_end - ref.verse_start >= 1000) continue;
    for (let verse = ref.verse_start; verse <= ref.verse_end; verse += 1) {
      const query = createVerseTarget({ translation_id: scope.translation_id, book_id: ref.book_id, chapter: ref.chapter, verse });
      if (queried.has(query.target_id)) continue;
      queried.add(query.target_id);
      results.push({ query, lane: "surrounding", result: resolve(query) });
    }
  }
  const available = results.filter(({ result }) => result.status === "available");
  const missing = results.filter(({ result }) => result.status !== "available");
  const sourceVersions = new Map(available.flatMap(({ result }) => result.sources.map((source) => [source.id, source.version])));
  function summary(item) {
    return {
      record_id: item.id, scope_target_id: item.scope.target_id, basis: item.basis,
      review_status: item.review_status, uncertainty: item.uncertainty,
      provenance: item.provenance.map((proof) => ({ source_id: proof.source_id,
        source_version: sourceVersions.get(proof.source_id), target_id: proof.target?.target_id ?? null, note: proof.note })),
    };
  }
  function collect(collection, project) {
    const records = new Map();
    for (const { query, result } of available) {
      for (const item of result[collection]) {
        if (!records.has(item.id)) records.set(item.id, { ...project(item, result), queried_target_ids: [] });
        records.get(item.id).queried_target_ids.push(query.target_id);
      }
    }
    return [...records.values()];
  }
  const label = (result, id) => result.entities.find((entity) => entity.id === id)?.label ?? null;
  return snapshot({
    status: missing.length ? "incomplete" : "available",
    bundle_ids: [...new Set(available.map(({ result }) => result.bundle_id))],
    queries: results.map(({ query, lane, result }) => ({ target_id: query.target_id, lane, status: result.status,
      reason: result.reason ?? null, reference_key: result.reference_key ?? null })),
    frames: collect("frames", (item) => ({ ...summary(item), frame_kind: item.frame_kind })),
    roles: collect("roles", (item, result) => ({ ...summary(item), role: item.role,
      entity_id: item.entity_id, label: label(result, item.entity_id) })),
    relations: collect("relations", (item, result) => ({ ...summary(item), predicate: item.predicate,
      subject_id: item.subject_id, subject: label(result, item.subject_id), object_id: item.object_id,
      object: label(result, item.object_id), statement_kind: item.statement_kind, attributed_to_id: item.attributed_to_id })),
    interpretations: collect("interpretive_associations", (item) => ({ ...summary(item),
      statement: item.statement, attributed_to_source_id: item.attributed_to_source_id })),
    overridden_roles: available.flatMap(({ query, result }) => result.overridden_roles.map((item) => ({
      target_id: query.target_id, record_id: item.record.id, overridden_by: item.overridden_by,
    }))),
  });
}

// Accept only #89's validated bundle; arbitrary resolver results, annotations or polls
// are not an alternate context channel. A missing bundle is a supported capture state.
export function createCitationCapture(contextBundle = null) {
  const resolve = contextBundle === null ? null : createBiblicalContextResolver(contextBundle);
  return function captureCitation(input) {
    fields(input, ["id", "theory_version", "target", "quoted_snapshot", "source_edition", "role", "claim", "note", "evidence_group"]);
    requireVersion(input.theory_version);
    requireValue(identity(input.id), "citation identity required");
    const target = canonicalTarget(input.target);
    requireValue(nonempty(input.quoted_snapshot), "exact caller quote required");
    fields(input.source_edition, ["translation_id", "edition_id", "source_id", "version"]);
    requireValue(input.source_edition.translation_id === target.translation_id && input.source_edition.edition_id === target.edition_id &&
      nonempty(input.source_edition.source_id) && nonempty(input.source_edition.version), "source edition must identify the target and source version");
    const role = input.role ?? "supports";
    requireValue(CITATION_ROLES.includes(role), "invalid citation role");
    if (input.claim != null) {
      requireRecord(input.claim, "claim");
      requireValue(input.claim.theory_version_id === input.theory_version.id, "claim belongs to another theory version");
    }
    requireValue(input.note == null || typeof input.note === "string", "invalid citation note");
    requireGroup(input.evidence_group, target);
    return record("theory_citation", { id: input.id, theory_id: input.theory_version.theory_id,
      theory_version_id: input.theory_version.id, target, quoted_snapshot: input.quoted_snapshot,
      source_edition: input.source_edition, role, claim_id: input.claim?.id ?? null, note: input.note ?? null,
      evidence_group: input.evidence_group, context: captureContext(resolve, target) });
  };
}
// Restoration validates a historical snapshot; ordinary capture still accepts
// only the live #89 bundle, never caller-authored resolver output.
export function restoreTheoryCitationSnapshot(input, dependencies) {
  const value = copySnapshotData(input);
  exactSnapshotFields(value, ["schema_version", "record_type", "id", "theory_id", "theory_version_id", "target",
    "quoted_snapshot", "source_edition", "role", "claim_id", "note", "evidence_group", "context"]);
  fields(dependencies, ["theory_version", "claim", "evidence_group"]);
  requireVersion(dependencies.theory_version);
  if (dependencies.claim !== null) requireRecord(dependencies.claim, "claim");
  requireValue(value.schema_version === THEORY_SCHEMA_VERSION && value.record_type === "theory_citation" &&
    value.theory_id === dependencies.theory_version.theory_id && value.theory_version_id === dependencies.theory_version.id &&
    value.claim_id === (dependencies.claim?.id ?? null) && same(value.evidence_group, dependencies.evidence_group),
  "invalid historical citation identity or relationships");
  const validated = createCitationCapture(null)({ id: value.id, theory_version: dependencies.theory_version,
    target: value.target, quoted_snapshot: value.quoted_snapshot, source_edition: value.source_edition,
    role: value.role, claim: dependencies.claim, note: value.note, evidence_group: dependencies.evidence_group });
  requireValue(same({ ...validated, context: value.context }, value), "noncanonical historical citation");
  validateHistoricalCitationContext(value.context, validated.target);
  return record("theory_citation", { ...validated, context: value.context });
}

export function changeCitationRole(citation, role) {
  requireRecord(citation, "theory_citation");
  requireValue(CITATION_ROLES.includes(role), "invalid citation role");
  return record("theory_citation", { ...citation, role });
}

// The accepted logical capture key excludes mutable interpretation and retains
// exact version/target/edition/claim identity across runtime and portable merge.
export function citationDuplicateKey(citation) {
  validateTheoryRecord(citation, "theory_citation");
  return JSON.stringify([citation.theory_version_id, citation.target.target_id,
    citation.source_edition.translation_id, citation.source_edition.edition_id,
    citation.source_edition.source_id, citation.source_edition.version, citation.claim_id]);
}

export const ASSESSMENT_DIMENSIONS = freeze({
  directness: ["unreviewed", "direct", "requires_inference"],
  theory_fit: ["unreviewed", "exact", "narrower", "tension"],
  context_fit: ["unreviewed", "consistent", "limited", "unavailable"],
  textual_stability: ["unreviewed", "stable", "translation_sensitive", "disputed"],
  review_confidence: ["unreviewed", "provisional", "reviewed"],
});

// Review judgments are explicit inputs; #89 wording confidence never supplies them.
export function assessCitation(citation, judgments = {}) {
  requireRecord(citation, "theory_citation");
  fields(judgments, Object.keys(ASSESSMENT_DIMENSIONS));
  const dimensions = {};
  for (const [name, values] of Object.entries(ASSESSMENT_DIMENSIONS)) {
    const judgment = judgments[name] ?? { value: "unreviewed", rationale: "No citation review supplied." };
    fields(judgment, ["value", "rationale"]);
    requireValue(values.includes(judgment.value) && nonempty(judgment.rationale), "invalid assessment dimension: " + name);
    dimensions[name] = judgment;
  }
  const missing = citation.context.queries.filter((query) => query.status !== "available").map((query) => query.target_id);
  if (missing.length) dimensions.context_fit = { value: "unavailable", rationale: "Context is missing for one or more selected targets." };
  dimensions.evidence_independence = { value: "not_established", evidence_group_id: citation.evidence_group.id,
    rationale: "Selections in one passage group are not independent proofs." };
  dimensions.completeness = { value: "incomplete", missing_context_target_ids: missing,
    unreviewed_dimensions: Object.keys(ASSESSMENT_DIMENSIONS).filter((name) => dimensions[name].value === "unreviewed"),
    limitations: ["one_passage_group", "counterevidence_not_reviewed", "no_calibrated_score"] };
  return record("citation_assessment", { id: citation.id + ":assessment", citation_id: citation.id,
    theory_version_id: citation.theory_version_id, citation_role: citation.role,
    status: missing.length ? "context_incomplete" : "preliminary", dimensions });
}
