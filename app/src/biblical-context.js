import { normalizeTarget, getTextSpanDriftStatus } from "./semantic-targets.js";
import { buildReferenceContext, referenceContextKey } from "./reference-context.js";

export const BIBLICAL_CONTEXT_SCHEMA_VERSION = 1;
export const CONTEXT_ENTITY_TYPES = Object.freeze([
  "person", "group", "place", "architectural_place", "event", "observance",
  "idea", "title", "referent", "season",
]);
export const CONTEXT_ROLES = Object.freeze([
  "speaker", "audience", "participant", "location", "event", "time",
]);
export const CONTEXT_BASES = Object.freeze(["explicit", "inferred_from_passage", "interpretive"]);
export const CONTEXT_REVIEW_STATUSES = Object.freeze(["project_reviewed", "needs_review", "superseded"]);

const collections = {
  sources: "source_reference", entities: "entity", aliases: "entity_alias",
  mentions: "entity_mention", frames: "context_frame", roles: "context_role_assertion",
  relations: "entity_relation", interpretations: "interpretive_association",
};
const fail = (message) => { throw new TypeError("Biblical context: " + message); };
const requireValue = (condition, message) => { if (!condition) fail(message); };
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
const idPattern = /^[a-z][a-z0-9._:-]+$/;

// One durable namespace for the John 10 fixture and the reviewed person census.
export function biblicalPersonId(key) {
  requireValue(typeof key === "string" && /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/.test(key), "invalid person identity");
  return "entity:person:" + key;
}

function canonicalTarget(input) {
  const target = normalizeTarget(input);
  if (!target || input.target_id !== target.target_id ||
      input.schema_version !== target.schema_version ||
      input.translation_id !== target.translation_id ||
      input.edition_id !== target.edition_id || input.testament !== target.testament) return null;
  const keys = new Set([...Object.keys(input.reference || {}), ...Object.keys(target.reference)]);
  if ([...keys].some((key) => input.reference[key] !== target.reference[key])) return null;
  const coordinates = [target.reference.chapter, target.reference.verse_start, target.reference.verse_end];
  if (target.target_type === "text_span") coordinates.push(target.anchor.char_start, target.anchor.char_end, input.anchor?.char_start, input.anchor?.char_end);
  if (target.target_type === "source_token") coordinates.push(target.token.token_index, input.token?.token_index);
  if (target.target_type === "source_token_span") coordinates.push(target.token_span.token_start, target.token_span.token_end, input.token_span?.token_start, input.token_span?.token_end);
  if (coordinates.some((value) => value !== undefined && !Number.isSafeInteger(value))) return null;
  return target;
}

function verseBounds(target) {
  return [target.reference.verse_start, target.reference.verse_end];
}

function tokenBounds(target) {
  return target.target_type === "source_token"
    ? [target.token.token_index, target.token.token_index]
    : [target.token_span.token_start, target.token_span.token_end];
}

// Containment compares existing canonical target coordinates, never a parallel reference ID.
export function contextTargetContains(outerInput, innerInput) {
  const outer = canonicalTarget(outerInput);
  const inner = canonicalTarget(innerInput);
  if (!outer || !inner || outer.translation_id !== inner.translation_id ||
      outer.reference.book_id !== inner.reference.book_id) return false;
  if (outer.target_type === "book") return true;
  if (inner.target_type === "book" || outer.reference.chapter !== inner.reference.chapter) return false;
  if (outer.target_type === "chapter") return true;
  if (inner.target_type === "chapter") return false;
  const [a, b] = verseBounds(outer);
  const [c, d] = verseBounds(inner);
  if (a > c || b < d) return false;
  if (["verse", "verse_range"].includes(outer.target_type)) return true;
  if (outer.target_type === "text_span") {
    return inner.target_type === "text_span" &&
      outer.anchor.char_start <= inner.anchor.char_start && outer.anchor.char_end >= inner.anchor.char_end;
  }
  if (!inner.target_type.startsWith("source_token")) return false;
  const [start, end] = tokenBounds(outer);
  const [innerStart, innerEnd] = tokenBounds(inner);
  return start <= innerStart && end >= innerEnd;
}

function contextFor(target) {
  return buildReferenceContext({
    translation_id: target.translation_id, book_id: target.reference.book_id,
    chapter: target.reference.chapter, verse: target.reference.verse_start,
    word: target.target_type === "source_token" ? target.token : null,
  });
}

function freezeTree(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeTree);
    Object.freeze(value);
  }
  return value;
}

function compileBundle(input) {
  requireValue(input?.schema_version === BIBLICAL_CONTEXT_SCHEMA_VERSION, "unsupported schema version");
  requireValue(["project_maintained_fixture", "project_reviewed_character_profiles"].includes(input.authority), "unsupported bundled authority");
  requireValue(idPattern.test(input.id || ""), "bundle ID required");
  const records = new Map();
  for (const [name, type] of Object.entries(collections)) {
    requireValue(Array.isArray(input[name]), name + " must be an array");
    for (const record of input[name]) {
      requireValue(record?.record_type === type && idPattern.test(record.id || ""), name + ": invalid record identity/type");
      requireValue(!records.has(record.id), "duplicate record ID: " + record.id);
      records.set(record.id, record);
    }
  }
  const typed = (id, type) => records.get(id)?.record_type === type;
  const targetCheck = (target) => {
    requireValue(canonicalTarget(target), "malformed canonical target");
    requireValue(knownTarget(target), "unknown scripture reference or anchor: " + target.target_id);
  };
  requireValue(Array.isArray(input.references) && input.references.length > 0, "reference text required");
  const references = new Map();
  for (const ref of input.references) {
    const target = canonicalTarget(ref?.target);
    requireValue(target?.target_type === "verse" && nonempty(ref.text), "invalid verse reference");
    requireValue(typed(ref.source_id, "source_reference"), "unknown reference source");
    const key = referenceContextKey(contextFor(target), "verse");
    requireValue(!references.has(key), "duplicate verse reference");
    requireValue(Array.isArray(ref.source_tokens), "source_tokens must be an explicit array");
    const tokens = new Set();
    for (const token of ref.source_tokens) {
      requireValue(canonicalTarget(token)?.target_type === "source_token" &&
        contextTargetContains(target, token), "invalid source token reference");
      requireValue(!tokens.has(token.target_id), "duplicate source token reference");
      tokens.add(token.target_id);
    }
    references.set(key, ref);
  }
  function knownTarget(value) {
    const target = canonicalTarget(value);
    if (!target) return false;
    const matching = [...references.values()].filter((ref) =>
      contextTargetContains(target, ref.target) || contextTargetContains(ref.target, target));
    if (!matching.length) return false;
    if (["book", "chapter"].includes(target.target_type)) return true;
    const [start, end] = verseBounds(target);
    if (end - start + 1 > matching.length) return false;
    if (target.target_type === "text_span") return getTextSpanDriftStatus(target, matching[0].text) === "current";
    if (target.target_type.startsWith("source_token")) {
      const [first, last] = tokenBounds(target);
      const tokens = matching[0].source_tokens;
      if (last - first + 1 > tokens.length) return false;
      for (let index = first; index <= last; index += 1) {
        const token = tokens.find((entry) => entry.token.token_index === index);
        if (!token) return false;
        if (target.target_type === "source_token" && ["language", "strong_code", "original"]
          .some((key) => target.token[key] != null && target.token[key] !== token.token[key])) return false;
        if (target.target_type === "source_token_span" && target.token_span.source_snapshots.length &&
            target.token_span.source_snapshots[index - first] !== token.token.original) return false;
      }
    }
    return true;
  }
  for (const source of input.sources) {
    requireValue(["bundled_translation", "project_metadata"].includes(source.source_kind), "unsupported source kind");
    for (const key of ["title", "locator", "version", "rights_reference"]) {
      requireValue(nonempty(source[key]), "source " + key + " required");
    }
  }
  function evidence(record, interpretation = false) {
    requireValue(CONTEXT_BASES.includes(record.basis), "invalid basis: " + record.id);
    requireValue(interpretation === (record.basis === "interpretive"), "interpretation must remain in its own lane");
    requireValue(CONTEXT_REVIEW_STATUSES.includes(record.review_status), "invalid review status");
    requireValue(record.confidence === null || (Number.isFinite(record.confidence) &&
      record.confidence >= 0 && record.confidence <= 1), "confidence must be null or between 0 and 1");
    requireValue(record.uncertainty === null || (nonempty(record.uncertainty?.reason) &&
      (record.uncertainty.competing_group === null || nonempty(record.uncertainty.competing_group))), "invalid uncertainty");
    requireValue(Array.isArray(record.provenance) && record.provenance.length > 0, "provenance required");
    for (const ref of record.provenance) {
      requireValue(typed(ref.source_id, "source_reference") && nonempty(ref.note), "invalid provenance reference");
      if (ref.target) targetCheck(ref.target);
    }
  }
  for (const entity of input.entities) {
    requireValue(CONTEXT_ENTITY_TYPES.includes(entity.entity_type) && nonempty(entity.label), "invalid entity type/label");
    evidence(entity);
    if (entity.identity_scope !== null) targetCheck(entity.identity_scope);
  }
  for (const frame of input.frames) {
    evidence(frame);
    requireValue(["book", "chapter", "scene", "speech", "verse", "selection"].includes(frame.frame_kind), "invalid frame kind");
    targetCheck(frame.scope);
    const visited = new Set([frame.id]);
    let current = frame;
    while (current.parent_id !== null) {
      const parent = records.get(current.parent_id);
      requireValue(typed(current.parent_id, "context_frame"), "unknown parent frame");
      requireValue(!visited.has(parent.id), "frame cycle");
      requireValue(contextTargetContains(parent.scope, current.scope), "child frame escapes parent scope");
      visited.add(parent.id);
      current = parent;
    }
  }
  function scoped(record) {
    evidence(record, record.record_type === "interpretive_association");
    targetCheck(record.scope);
    requireValue(typed(record.frame_id, "context_frame") &&
      contextTargetContains(records.get(record.frame_id).scope, record.scope), "record escapes frame");
  }
  const entityRef = (id) => requireValue(typed(id, "entity"), "unknown entity: " + id);
  for (const alias of input.aliases) {
    scoped(alias);
    entityRef(alias.entity_id);
    requireValue(nonempty(alias.wording) && alias.translation_id === alias.scope.translation_id, "translation-scoped alias required");
    requireValue(alias.alias_kind === "selected_translation_wording", "alias is not a canonical global group label");
  }
  for (const mention of input.mentions) {
    scoped(mention);
    entityRef(mention.entity_id);
    requireValue(["text_span", "source_token", "source_token_span"].includes(mention.scope.target_type), "exact mention anchor required");
    requireValue(nonempty(mention.wording), "mention wording required");
    if (mention.scope.target_type === "text_span") {
      requireValue(mention.wording === mention.scope.anchor.text_snapshot, "mention wording differs from text anchor");
    }
  }
  for (const role of input.roles) {
    scoped(role);
    entityRef(role.entity_id);
    requireValue(CONTEXT_ROLES.includes(role.role) && Array.isArray(role.overrides), "invalid role/overrides");
    requireValue(new Set(role.overrides).size === role.overrides.length, "duplicate override");
    for (const id of role.overrides) {
      const inherited = records.get(id);
      requireValue(typed(id, "context_role_assertion") && inherited.role === role.role, "override must name the same role");
      let parentId = records.get(role.frame_id).parent_id;
      while (parentId !== null && parentId !== inherited.frame_id) parentId = records.get(parentId).parent_id;
      requireValue(parentId !== null && contextTargetContains(inherited.scope, role.scope) &&
        !contextTargetContains(role.scope, inherited.scope), "override must narrow an ancestor role");
    }
  }
  for (const relation of input.relations) {
    scoped(relation);
    entityRef(relation.subject_id);
    entityRef(relation.object_id);
    requireValue(/^[a-z][a-z_]+$/.test(relation.predicate || ""), "invalid relation predicate");
    requireValue(["narrative", "reported_speech", "question"].includes(relation.statement_kind), "invalid statement kind");
    if (relation.statement_kind !== "narrative") entityRef(relation.attributed_to_id);
    if (relation.predicate === "contains") {
      for (const id of [relation.subject_id, relation.object_id]) {
        requireValue(["place", "architectural_place"].includes(records.get(id).entity_type), "containment requires places");
      }
      requireValue(relation.subject_id !== relation.object_id, "place cannot contain itself");
    }
  }
  for (const association of input.interpretations) {
    scoped(association);
    entityRef(association.subject_id);
    entityRef(association.proposed_referent_id);
    requireValue(nonempty(association.statement), "attributed interpretation statement required");
    requireValue(typed(association.attributed_to_source_id, "source_reference") &&
      association.provenance.some((ref) => ref.source_id === association.attributed_to_source_id), "interpretation attribution required");
  }
  return { records, knownTarget };
}

export function validateBiblicalContextBundle(bundle) {
  compileBundle(bundle);
  return true;
}

// Compilation copies the small caller-supplied bundle; no I/O, global stores, or corpus loading.
export function createBiblicalContextResolver(input) {
  validateBiblicalContextBundle(input);
  const bundle = freezeTree(JSON.parse(JSON.stringify(input)));
  const { knownTarget } = compileBundle(bundle);
  return function resolveContext(inputTarget) {
    const target = canonicalTarget(inputTarget);
    if (!target || !knownTarget(target)) {
      return { status: "unavailable", reason: target ? "outside_supplied_references" : "invalid_target" };
    }
    const context = contextFor(target);
    const active = (record) => record.review_status !== "superseded" && contextTargetContains(record.scope, target);
    const frames = bundle.frames.filter(active);
    const frameIds = new Set(frames.map((frame) => frame.id));
    const applicable = (records) => records.filter((record) => active(record) && frameIds.has(record.frame_id));
    const candidates = applicable(bundle.roles);
    const overridden = new Set(candidates.flatMap((role) => role.overrides));
    const roles = candidates.filter((role) => !overridden.has(role.id));
    // No confidence threshold or "best" candidate: competitors stay available with their evidence.
    return {
      status: "available", target, reference_context: context,
      reference_key: referenceContextKey(context, target.target_type === "book" ? "book" :
        target.target_type === "chapter" ? "chapter" : "verse"),
      bundle_id: bundle.id, frames, roles,
      overridden_roles: candidates.filter((role) => overridden.has(role.id)).map((record) => ({
        record, overridden_by: candidates.filter((role) => role.overrides.includes(record.id)).map((role) => role.id),
      })),
      // Mentions/aliases are local to the selection, unlike inherited contextual roles.
      mentions: bundle.mentions.filter((record) => record.review_status !== "superseded" &&
        (contextTargetContains(target, record.scope) || contextTargetContains(record.scope, target))),
      aliases: applicable(bundle.aliases),
      relations: applicable(bundle.relations),
      interpretive_associations: applicable(bundle.interpretations),
      entities: bundle.entities, sources: bundle.sources,
    };
  };
}
