import {
  createTopic, createTheory, createTheoryVersion, reviseTheoryVersion, createClaim,
  createEvidenceGroup, createCitationCapture, changeCitationRole, assessCitation,
  validateTheoryRecord, CITATION_ROLES, citationDuplicateKey,
} from "./theory-citations.js";
import { isPortableTheoryBundle } from "./theory-portability.js";
import { REVIEW_COMMAND_FIELDS, emptyVerificationState, applyVerificationReviewCommand,
  validateVerificationReviews } from "./theory-verification-reviews.js";

const requireValue = (condition, message) => {
  if (!condition) throw new TypeError("Theory working set: " + message);
};
const identity = (value) => typeof value === "string" && /^[a-z][a-z0-9._:-]+$/.test(value);
const compareId = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const byId = (records, id, label) => {
  const value = records.find((record) => record.id === id);
  requireValue(value, "unknown " + label);
  return value;
};
function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function fields(input, allowed) {
  requireValue(input && Object.getPrototypeOf(input) === Object.prototype, "plain object required");
  requireValue(Reflect.ownKeys(input).every((key) => allowed.includes(key) &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(input, key), "value")), "unsupported input field");
}
// Plain command data, sorted by code units, is the replay identity. No domain
// record is copied this way: its Slice A factory provenance must stay intact.
function commandData(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    requireValue(Number.isFinite(value), "non-finite command value");
    return value;
  }
  requireValue(value && typeof value === "object" && !seen.has(value), "command data must be acyclic plain data");
  seen.add(value);
  let result;
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    requireValue(keys.length === value.length + 1 && keys.every((key) => key === "length" ||
      (typeof key === "string" && String(Number(key)) === key && Number.isSafeInteger(Number(key)) &&
        Number(key) >= 0 && Number(key) < value.length && Object.getOwnPropertyDescriptor(value, key).enumerable &&
        Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), "value"))), "sparse, extended or accessor command array");
    result = value.map((entry) => commandData(entry, seen));
  } else {
    requireValue(Object.getPrototypeOf(value) === Object.prototype, "plain command data required");
    const keys = Reflect.ownKeys(value);
    requireValue(keys.every((key) => typeof key === "string" && Object.getOwnPropertyDescriptor(value, key).enumerable &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), "value")), "command accessors/symbols are unsupported");
    result = Object.fromEntries(keys.sort(compareId).map((key) => [key, commandData(value[key], seen)]));
  }
  seen.delete(value);
  return freeze(result);
}

const evidenceCommandFields = Object.freeze({
  create_theory: ["topic", "theory_id", "statement"],
  revise_theory: ["theory_id", "statement"],
  set_active_theory: ["theory_id"],
  set_active_role: ["role"],
  set_theory_pinned: ["theory_id", "pinned"],
  add_citation: ["citation_id", "theory_version_id", "target", "quoted_snapshot", "source_edition",
    "evidence_group_scope", "claim", "note", "role", "context_ref"],
  change_citation_role: ["citation_id", "role"],
  remove_citation: ["citation_id"],
  undo_citation_mutation: [],
});
// Keep the accepted nine evidence commands explicit for the closed V1 authority.
export const THEORY_COMMAND_TYPES = Object.freeze(Object.keys(evidenceCommandFields));
export const REVIEW_COMMAND_TYPES = Object.freeze(Object.keys(REVIEW_COMMAND_FIELDS));
export const THEORY_WORKING_SET_VERSION = 2;
const commandFields = Object.freeze({ ...evidenceCommandFields, ...REVIEW_COMMAND_FIELDS });
const reviewFields = Object.keys(emptyVerificationState());
const collections = Object.freeze({ topics: "topic", theories: "theory", theory_versions: "theory_version",
  claims: "claim", citations: "theory_citation" });

function requireLab(options, dependencies = false) {
  fields(options, dependencies ? ["profile", "context_bundles"] : ["profile"]);
  requireValue(options.profile === "lab", "Lab profile required");
}
function requireState(state, options) {
  requireLab(options, true);
  fields(state, ["schema_version", "profile", ...Object.keys(collections), "current_versions", "active_theory_id",
    "active_theory_version_id", "active_role", "pinned_theory_ids", "recent_theories", "command_log", "citation_history", ...reviewFields,
    ...(state.schema_version === 3 ? ["import_origin"] : [])]);
  requireValue(Object.isFrozen(state) && [1, 2, 3].includes(state.schema_version) && state.profile === "lab", "invalid Lab working set");
  if (state.schema_version === 3) requireValue(state.import_origin === null || isPortableTheoryBundle(state.import_origin), "validated semantic import origin required");
  if (state.schema_version === 1) requireValue(reviewFields.every(key => !Object.hasOwn(state, key)), "V1 cannot contain review authority");
  for (const [key, type] of Object.entries(collections)) {
    requireValue(Array.isArray(state[key]) && Object.isFrozen(state[key]), "invalid " + key);
    state[key].forEach((entry) => validateTheoryRecord(entry, type));
    requireValue(new Set(state[key].map((entry) => entry.id)).size === state[key].length, "duplicate " + key);
  }
  for (const key of ["current_versions", "pinned_theory_ids", "recent_theories", "command_log", "citation_history"]) {
    requireValue(Array.isArray(state[key]) && Object.isFrozen(state[key]), "invalid " + key);
  }
  for (const theory of state.theories) byId(state.topics, theory.topic_id, "topic");
  for (const version of state.theory_versions) {
    requireValue(byId(state.theories, version.theory_id, "theory").topic_id === version.topic_id, "foreign version topic");
  }
  for (const claim of state.claims) byId(state.theory_versions, claim.theory_version_id, "claim version");
  for (const citation of state.citations) {
    requireValue(byId(state.theory_versions, citation.theory_version_id, "citation version").theory_id === citation.theory_id, "foreign citation theory");
    if (citation.claim_id !== null) requireValue(byId(state.claims, citation.claim_id, "claim").theory_version_id === citation.theory_version_id, "foreign citation claim");
  }
  requireValue(state.current_versions.length === state.theories.length &&
    new Set(state.current_versions.map((entry) => entry.theory_id)).size === state.theories.length, "invalid current versions");
  for (const entry of state.current_versions) {
    byId(state.theories, entry.theory_id, "current theory");
    requireValue(byId(state.theory_versions, entry.theory_version_id, "current version").theory_id === entry.theory_id, "foreign current version");
  }
  requireValue(CITATION_ROLES.includes(state.active_role), "invalid active role");
  requireValue(state.active_theory_id === null ? state.active_theory_version_id === null :
    currentVersion(state, state.active_theory_id).id === state.active_theory_version_id, "invalid active version");
  requireValue(new Set(state.pinned_theory_ids).size === state.pinned_theory_ids.length, "duplicate pins");
  state.pinned_theory_ids.forEach((id) => byId(state.theories, id, "pinned theory"));
  requireValue(new Set(state.recent_theories.map((entry) => entry.theory_id)).size === state.recent_theories.length, "duplicate recency");
  for (const entry of state.recent_theories) {
    byId(state.theories, entry.theory_id, "recent theory");
    requireValue(Number.isSafeInteger(entry.sequence) && entry.sequence > 0 && entry.sequence <= state.command_log.length, "invalid recency sequence");
  }
  requireValue(new Set(state.command_log.map((entry) => entry.command.id)).size === state.command_log.length, "duplicate command IDs");
  state.command_log.forEach((entry, index) => {
    fields(entry, ["sequence", "command", "outcome", "result_id"]);
    requireValue(entry.sequence === index + 1 && Object.isFrozen(entry) && Object.isFrozen(entry.command), "invalid command log");
    validateCommand(entry.command);
    requireValue(state.schema_version >= 2 || THEORY_COMMAND_TYPES.includes(entry.command.type), "V1 cannot contain review commands");
    requireValue(["applied", "unchanged", "duplicate_citation", "nothing_to_undo"].includes(entry.outcome) &&
      (entry.result_id === null || identity(entry.result_id)), "invalid command outcome");
    requireValue(entry.outcome !== "duplicate_citation" || entry.command.type === "add_citation", "invalid duplicate outcome");
    requireValue(entry.outcome !== "nothing_to_undo" || entry.command.type === "undo_citation_mutation", "invalid undo outcome");
    requireValue(entry.outcome !== "unchanged" || ["revise_theory", "change_citation_role"].includes(entry.command.type), "invalid unchanged outcome");
  });
  validateCitationHistory(state);
  if (state.schema_version >= 2) validateVerificationReviews(state);
}
function currentVersion(state, theoryId) {
  byId(state.theories, theoryId, "theory");
  const entry = state.current_versions.find((candidate) => candidate.theory_id === theoryId);
  return byId(state.theory_versions, entry?.theory_version_id, "current version");
}
function validateCommand(input) {
  const command = commandData(input);
  requireValue(command && identity(command.id) && Object.hasOwn(commandFields, command.type), "invalid command identity/type");
  fields(command, ["id", "type", ...commandFields[command.type]]);
  return command;
}

// Validate the explicit undo ledger by projecting its immutable before/after
// records. This does not recapture scripture or require historical dependencies.
function validateCitationHistory(state) {
  const baseline = state.schema_version === 3 ? state.import_origin : null;
  const projected = new Map((baseline?.citations ?? []).map(citation => [citation.id, citation]));
  const mutations = [];
  const undone = new Set();
  const historyCommands = new Set();
  const usedIds = new Set([...projected.keys(), ...importedCitationIds(state)]);
  let previousSequence = 0;
  for (const entry of state.citation_history) {
    fields(entry, ["command_id", "kind", "before", "after", "undo_of"]);
    const log = state.command_log.find((item) => item.command.id === entry.command_id);
    requireValue(Object.isFrozen(entry) && log && log.sequence > previousSequence && log.outcome === "applied" &&
      log.command.type === entry.kind && !historyCommands.has(entry.command_id), "invalid citation history command");
    previousSequence = log.sequence;
    historyCommands.add(entry.command_id);
    for (const citation of [entry.before, entry.after]) {
      if (citation === null) continue;
      validateTheoryRecord(citation, "theory_citation");
      requireValue(byId(state.theory_versions, citation.theory_version_id, "history version").theory_id === citation.theory_id, "foreign history theory");
      if (citation.claim_id !== null) requireValue(byId(state.claims, citation.claim_id, "history claim").theory_version_id === citation.theory_version_id, "foreign history claim");
    }
    requireValue(entry.before !== null || entry.after !== null, "empty citation history mutation");
    const id = (entry.before ?? entry.after).id;
    requireValue((projected.get(id) ?? null) === entry.before && log.result_id === id, "citation history before mismatch");
    if (entry.kind === "undo_citation_mutation") {
      const latest = [...mutations].reverse().find((item) => !undone.has(item.command_id));
      requireValue(latest && entry.undo_of === latest.command_id && entry.before === latest.after && entry.after === latest.before, "invalid undo target");
      undone.add(entry.undo_of);
    } else {
      requireValue(entry.undo_of === null, "non-undo history reference");
      requireValue(log.command.citation_id === id, "citation history payload identity mismatch");
      if (entry.kind === "add_citation") {
        requireValue(entry.before === null && entry.after !== null && !usedIds.has(id), "invalid add history");
        const sameData = (a, b) => JSON.stringify(commandData(a)) === JSON.stringify(commandData(b));
        const command = log.command;
        const citation = entry.after;
        requireValue((command.theory_version_id == null || command.theory_version_id === citation.theory_version_id) &&
          (command.role == null || command.role === citation.role) && sameData(command.target, citation.target) &&
          command.quoted_snapshot === citation.quoted_snapshot && sameData(command.source_edition, citation.source_edition) &&
          sameData(createEvidenceGroup(command.evidence_group_scope), citation.evidence_group) &&
          (command.note ?? null) === citation.note && (command.claim?.id ?? null) === citation.claim_id &&
          (command.claim == null || command.claim.statement === byId(state.claims, citation.claim_id, "history claim").statement) &&
          citation.context.bundle_ids.every((bundleId) => bundleId === command.context_ref), "citation history capture payload mismatch");
        usedIds.add(id);
      } else if (entry.kind === "change_citation_role") {
        requireValue(entry.before !== null && entry.after !== null && entry.before.role !== entry.after.role &&
          log.command.role === entry.after.role &&
          JSON.stringify(changeCitationRole(entry.before, entry.after.role)) === JSON.stringify(entry.after), "invalid role history");
      } else {
        requireValue(entry.kind === "remove_citation" && entry.before !== null && entry.after === null, "invalid remove history");
      }
      mutations.push(entry);
    }
    projected.delete(id);
    if (entry.after !== null) {
      requireValue(entry.after.id === id && ![...projected.values()].some((citation) => citationDuplicateKey(citation) === citationDuplicateKey(entry.after)), "duplicate history citation");
      projected.set(id, entry.after);
    }
  }
  requireValue(projected.size === state.citations.length && state.citations.every((citation) => projected.get(citation.id) === citation), "citation history projection mismatch");
  for (const log of state.command_log) {
    if (["add_citation", "change_citation_role", "remove_citation", "undo_citation_mutation"].includes(log.command.type) && log.outcome === "applied") {
      requireValue(historyCommands.has(log.command.id), "missing citation mutation history");
    }
  }
}

function importedCitationIds(state) {
  const origin = state.schema_version === 3 ? state.import_origin : null;
  return origin ? [...origin.citations.map(citation => citation.id),
    ...origin.citation_reviews.map(review => review.citation_id),
    ...origin.counterevidence_reviews.flatMap(review => review.evidence_snapshot.citations.map(citation => citation.id))] : [];
}

// Revalidate reconstructed state using the accepted command/domain contract.
export function validateTheoryWorkingSet(state, options) {
  requireState(state, options);
  return true;
}

export function createTheoryWorkingSet(options) {
  requireLab(options);
  return freeze({ schema_version: 1, profile: "lab", topics: [], theories: [], theory_versions: [], claims: [], citations: [],
    current_versions: [], active_theory_id: null, active_theory_version_id: null, active_role: "supports",
    pinned_theory_ids: [], recent_theories: [], command_log: [], citation_history: [] });
}

// Explicit immutable migration of a completely validated legacy domain state.
// The persisted V1 boundary additionally validates the full accepted journal.
export function upgradeTheoryWorkingSet(state, options) {
  requireState(state, options);
  if (state.schema_version >= THEORY_WORKING_SET_VERSION) return state;
  return freeze({ ...state, schema_version: THEORY_WORKING_SET_VERSION, ...emptyVerificationState() });
}

// Role/quote/note/group/context are deliberately outside logical identity.
// A duplicate preserves the original captured evidence; role has its own command.
export { citationDuplicateKey } from "./theory-citations.js";

function contextBundle(options, ref) {
  const bundles = options.context_bundles ?? [];
  requireValue(Array.isArray(bundles) && bundles.every((bundle) => identity(bundle?.id)), "invalid context registry");
  requireValue(new Set(bundles.map((bundle) => bundle.id)).size === bundles.length, "duplicate context reference");
  if (ref == null) return null;
  requireValue(identity(ref), "invalid context reference");
  return byId(bundles, ref, "context reference");
}

export function applyTheoryCommand(state, input, options) {
  requireState(state, options);
  const command = validateCommand(input);
  requireValue(state.schema_version >= 2 || THEORY_COMMAND_TYPES.includes(command.type), "review commands require V2 or newer");
  const seen = state.command_log.find((entry) => entry.command.id === command.id);
  if (seen) {
    requireValue(JSON.stringify(seen.command) === JSON.stringify(command), "command ID reused with different payload");
    return state; // Before active defaults or dependencies can affect replay.
  }
  const next = { ...state };
  const sequence = state.command_log.length + 1;
  requireValue(Number.isSafeInteger(sequence), "command sequence exhausted");
  let outcome = "applied";
  let resultId = null;
  const recent = (theoryId) => {
    next.recent_theories = [...state.recent_theories.filter((entry) => entry.theory_id !== theoryId), { theory_id: theoryId, sequence }];
  };
  const mutation = (before, after, kind = command.type, undoOf = null) => {
    next.citation_history = [...state.citation_history, { command_id: command.id, kind, before, after, undo_of: undoOf }];
  };
  switch (command.type) {
    case "create_theory": {
      const topic = createTopic(command.topic);
      const existingTopic = state.topics.find((entry) => entry.id === topic.id);
      requireValue(!existingTopic || existingTopic.question === topic.question, "topic identity conflicts with question");
      requireValue(!state.theories.some((entry) => entry.id === command.theory_id), "theory identity already exists");
      const theory = createTheory({ id: command.theory_id, topic: existingTopic ?? topic });
      const version = createTheoryVersion({ theory, statement: command.statement });
      next.topics = existingTopic ? state.topics : [...state.topics, topic];
      next.theories = [...state.theories, theory];
      next.theory_versions = [...state.theory_versions, version];
      next.current_versions = [...state.current_versions, { theory_id: theory.id, theory_version_id: version.id }];
      resultId = theory.id;
      break;
    }
    case "revise_theory": {
      const previous = currentVersion(state, command.theory_id);
      const version = reviseTheoryVersion(previous, command.statement);
      if (version === previous) { outcome = "unchanged"; break; }
      next.theory_versions = [...state.theory_versions, version];
      next.current_versions = state.current_versions.map((entry) => entry.theory_id === version.theory_id
        ? { theory_id: version.theory_id, theory_version_id: version.id } : entry);
      if (state.active_theory_id === version.theory_id) next.active_theory_version_id = version.id;
      resultId = version.id;
      break;
    }
    case "set_active_theory": {
      const version = currentVersion(state, command.theory_id);
      next.active_theory_id = version.theory_id;
      next.active_theory_version_id = version.id;
      recent(version.theory_id);
      break;
    }
    case "set_active_role":
      requireValue(CITATION_ROLES.includes(command.role), "invalid citation role");
      next.active_role = command.role;
      break;
    case "set_theory_pinned":
      byId(state.theories, command.theory_id, "theory");
      requireValue(typeof command.pinned === "boolean", "pinned must be boolean");
      next.pinned_theory_ids = [...state.pinned_theory_ids.filter((id) => id !== command.theory_id),
        ...(command.pinned ? [command.theory_id] : [])].sort(compareId);
      break;
    case "add_citation": {
      const version = byId(state.theory_versions, command.theory_version_id ?? state.active_theory_version_id, "theory version");
      let claim = null;
      if (command.claim != null) {
        fields(command.claim, ["id", "statement"]);
        const candidate = createClaim({ ...command.claim, theory_version: version });
        claim = state.claims.find((entry) => entry.id === candidate.id) ?? candidate;
        requireValue(claim.theory_version_id === version.id && claim.statement === candidate.statement, "claim identity conflicts with version/statement");
      }
      const citation = createCitationCapture(contextBundle(options, command.context_ref))({
        id: command.citation_id, theory_version: version, target: command.target,
        quoted_snapshot: command.quoted_snapshot, source_edition: command.source_edition,
        evidence_group: createEvidenceGroup(command.evidence_group_scope), claim, note: command.note ?? null,
        role: command.role ?? state.active_role,
      });
      const key = citationDuplicateKey(citation);
      const sameId = state.citations.find((entry) => entry.id === citation.id);
      requireValue(!sameId || citationDuplicateKey(sameId) === key, "citation identity conflicts with logical key");
      requireValue(sameId || !state.citation_history.some((entry) => entry.before?.id === citation.id || entry.after?.id === citation.id), "citation identity already used");
      requireValue(sameId || !importedCitationIds(state).includes(citation.id), "imported historical citation identity already used");
      const duplicate = state.citations.find((entry) => citationDuplicateKey(entry) === key);
      if (duplicate) { outcome = "duplicate_citation"; resultId = duplicate.id; break; }
      if (claim && !state.claims.includes(claim)) next.claims = [...state.claims, claim];
      next.citations = [...state.citations, citation];
      mutation(null, citation);
      recent(version.theory_id);
      resultId = citation.id;
      break;
    }
    case "change_citation_role": {
      const before = byId(state.citations, command.citation_id, "citation");
      const after = changeCitationRole(before, command.role);
      if (before.role === after.role) { outcome = "unchanged"; break; }
      next.citations = state.citations.map((entry) => entry.id === before.id ? after : entry);
      mutation(before, after);
      resultId = after.id;
      break;
    }
    case "remove_citation": {
      const before = byId(state.citations, command.citation_id, "citation");
      next.citations = state.citations.filter((entry) => entry.id !== before.id);
      mutation(before, null);
      resultId = before.id;
      break;
    }
    case "undo_citation_mutation": {
      const undone = new Set(state.citation_history.filter((entry) => entry.undo_of !== null).map((entry) => entry.undo_of));
      const latest = [...state.citation_history].reverse().find((entry) => entry.undo_of === null && !undone.has(entry.command_id));
      if (!latest) { outcome = "nothing_to_undo"; break; }
      const id = (latest.before ?? latest.after).id;
      const current = state.citations.find((entry) => entry.id === id) ?? null;
      requireValue(current === latest.after, "undo history does not match current citation");
      next.citations = state.citations.filter((entry) => entry.id !== id);
      if (latest.before) {
        requireValue(!next.citations.some((entry) => citationDuplicateKey(entry) === citationDuplicateKey(latest.before)), "undo would duplicate a logical citation");
        next.citations = [...next.citations, latest.before];
      }
      mutation(latest.after, latest.before, "undo_citation_mutation", latest.command_id);
      resultId = id;
      break;
    }
    default: {
      const reviewed = applyVerificationReviewCommand(state, command);
      Object.assign(next, reviewed.fields);
      resultId = reviewed.result_id;
    }
  }
  // Canonical ordering makes restoration independent of array insertion position.
  next.citations = [...next.citations].sort((a, b) => compareId(a.id, b.id));
  next.command_log = [...state.command_log, { sequence, command, outcome, result_id: resultId }];
  return freeze(next);
}

export function replayTheoryCommands(initialState, commands, options) {
  requireState(initialState, options);
  requireValue(Array.isArray(commands), "ordered commands required");
  return commands.reduce((state, command) => applyTheoryCommand(state, command, options), initialState);
}

// Imported authority has no fabricated journal. Reserve deterministic session
// identities against retained records/snapshots as well as genuine local commands.
export function nextTheorySessionSequence(state) {
  const ids = new Set();
  const visit = value => {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (["id", "plan_id"].includes(key) && typeof item === "string") ids.add(item);
      else if (item && typeof item === "object") visit(item);
    }
  };
  visit(state);
  let sequence = state.command_log.length + 1;
  while (["command:reader-citation:", "citation:reader:", "command:reader-review:", "review:command:reader-review:", "plan:reader-review:",
    "command:theory-authoring:", "theory:local:", "topic:local:"]
    .some(prefix => ids.has(prefix + sequence))) sequence++;
  requireValue(Number.isSafeInteger(sequence), "session identity sequence exhausted");
  return sequence;
}

export function projectTheoryPicker(state, options) {
  requireState(state, options);
  const active = state.active_theory_id === null ? [] : [state.active_theory_id];
  const pinned = state.pinned_theory_ids.filter((id) => !active.includes(id)).sort(compareId);
  const recent = [...state.recent_theories].sort((a, b) => b.sequence - a.sequence || compareId(a.theory_id, b.theory_id))
    .map((entry) => entry.theory_id).filter((id) => !active.includes(id) && !pinned.includes(id));
  const remaining = state.theories.map((entry) => entry.id).filter((id) => !active.includes(id) && !pinned.includes(id) && !recent.includes(id)).sort(compareId);
  return freeze({ active, pinned, recent, remaining, theory_ids: [...active, ...pinned, ...recent, ...remaining] });
}

export function projectTheoryProof(state, theoryVersionId, options) {
  requireState(state, options);
  const version = byId(state.theory_versions, theoryVersionId, "theory version");
  const citations = state.citations.filter((citation) => citation.theory_version_id === version.id);
  const assessments = citations.map((citation) => assessCitation(citation));
  const by_role = Object.fromEntries(CITATION_ROLES.map((role) => [role, citations.filter((citation) => citation.role === role)]));
  return freeze({ theory_version: version, claims: state.claims.filter((claim) => claim.theory_version_id === version.id),
    by_role, assessments, evidence_group_ids: [...new Set(citations.map((citation) => citation.evidence_group.id))].sort(compareId),
    evidence_independence: "not_established", status: assessments.some((assessment) => assessment.status === "context_incomplete")
      ? "context_incomplete" : "preliminary", limitations: citations.length ? ["no_mature_verification"] : ["no_citations", "no_mature_verification"] });
}
