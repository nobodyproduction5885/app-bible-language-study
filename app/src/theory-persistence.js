import { createTopic, createTheory, createTheoryVersion, reviseTheoryVersion, createClaim,
  createEvidenceGroup, restoreTheoryCitationSnapshot } from "./theory-citations.js";
import { createVerseRangeTarget } from "./semantic-targets.js";
import { createTheoryWorkingSet, applyTheoryCommand, validateTheoryWorkingSet } from "./theory-working-set.js";
import { requireSnapshot, snapshotIdentity, copySnapshotData, exactSnapshotFields, sameSnapshot,
  snapshotKey, freezeSnapshot } from "./theory-snapshot-validation.js";

export const LAB_THEORY_STATE_KIND = "bibleapp:lab-theory-state";
export const LAB_THEORY_STATE_VERSION = 1;
const stateFields = ["schema_version", "profile", "topics", "theories", "theory_versions", "claims", "citations",
  "current_versions", "active_theory_id", "active_theory_version_id", "active_role", "pinned_theory_ids",
  "recent_theories", "command_log", "citation_history"];
export const LEGACY_THEORY_STATE_FIELDS = Object.freeze(stateFields);
function labOptions(options) {
  const input = copySnapshotData(options);
  exactSnapshotFields(input, ["profile"]);
  requireSnapshot(input.profile === "lab", "Lab profile required");
}
function lookup(records, id, label) {
  requireSnapshot(records.has(id), "unknown " + label);
  return records.get(id);
}
function reconstruct(list, make, label) {
  const records = new Map();
  const values = list.map((input) => {
    requireSnapshot(input && snapshotIdentity(input.id) && !records.has(input.id), "duplicate or invalid " + label);
    const value = make(input, records);
    requireSnapshot(sameSnapshot(input, value), "invalid " + label + " snapshot");
    records.set(value.id, value);
    return value;
  });
  return { records, values };
}
// Validation-only replay uses missing context so no current #89 source is read.
// Its temporary contexts are discarded; all returned citations use the original
// historical snapshots. The command engine remains the single transition model.
function replayComparable(state) {
  const input = copySnapshotData(state);
  for (const entry of input.command_log) if (entry.command.type === "add_citation") entry.command.context_ref = null;
  for (const citation of input.citations) delete citation.context;
  for (const entry of input.citation_history) {
    if (entry.before !== null) delete entry.before.context;
    if (entry.after !== null) delete entry.after.context;
  }
  return input;
}

export function rehydrateTheoryWorkingSet(envelope, options) {
  labOptions(options); // No payload access before the profile gate.
  const data = copySnapshotData(envelope);
  exactSnapshotFields(data, ["kind", "version", "profile", "working_set"]);
  requireSnapshot(data.kind === LAB_THEORY_STATE_KIND && data.version === LAB_THEORY_STATE_VERSION && data.profile === "lab",
    "unsupported Lab theory envelope");
  const input = data.working_set;
  exactSnapshotFields(input, stateFields);
  requireSnapshot(input.schema_version === 1 && input.profile === "lab", "unsupported Lab working set");
  for (const key of ["topics", "theories", "theory_versions", "claims", "citations", "current_versions", "pinned_theory_ids",
    "recent_theories", "command_log", "citation_history"]) requireSnapshot(Array.isArray(input[key]), "invalid " + key);
  for (const entry of input.current_versions) exactSnapshotFields(entry, ["theory_id", "theory_version_id"]);
  for (const entry of input.recent_theories) exactSnapshotFields(entry, ["theory_id", "sequence"]);
  for (const entry of input.command_log) exactSnapshotFields(entry, ["sequence", "command", "outcome", "result_id"]);
  for (const entry of input.citation_history) exactSnapshotFields(entry, ["command_id", "kind", "before", "after", "undo_of"]);
  const topics = reconstruct(input.topics, (item) => createTopic({ id: item.id, question: item.question }), "topic");
  const theories = reconstruct(input.theories, (item) => createTheory({ id: item.id,
    topic: lookup(topics.records, item.topic_id, "theory topic") }), "theory");
  const versions = reconstruct(input.theory_versions, (item, restored) => item.supersedes_id === null
    ? createTheoryVersion({ theory: lookup(theories.records, item.theory_id, "version theory"), statement: item.statement })
    : reviseTheoryVersion(lookup(restored, item.supersedes_id, "prior theory version"), item.statement), "theory version");
  const claims = reconstruct(input.claims, (item) => createClaim({ id: item.id,
    theory_version: lookup(versions.records, item.theory_version_id, "claim version"), statement: item.statement }), "claim");
  const groups = new Map();
  const citations = new Map();
  function citation(inputCitation) {
    if (inputCitation === null) return null;
    const key = snapshotKey(inputCitation);
    if (citations.has(key)) return citations.get(key);
    const groupInput = inputCitation.evidence_group;
    requireSnapshot(groupInput && groupInput.reference, "citation evidence group required");
    const groupKey = snapshotKey(groupInput);
    let group = groups.get(groupKey);
    if (!group) {
      group = createEvidenceGroup(createVerseRangeTarget({ translation_id: inputCitation.target?.translation_id,
        reference: groupInput.reference }));
      requireSnapshot(sameSnapshot(groupInput, group), "invalid evidence group snapshot");
      groups.set(groupKey, group);
    }
    const value = restoreTheoryCitationSnapshot(inputCitation, {
      theory_version: lookup(versions.records, inputCitation.theory_version_id, "citation version"),
      claim: inputCitation.claim_id === null ? null : lookup(claims.records, inputCitation.claim_id, "citation claim"),
      evidence_group: group,
    });
    citations.set(key, value);
    return value;
  }
  const state = freezeSnapshot({ ...input, topics: topics.values, theories: theories.values,
    theory_versions: versions.values, claims: claims.values, citations: input.citations.map(citation),
    citation_history: input.citation_history.map((entry) => ({ ...entry, before: citation(entry.before), after: citation(entry.after) })),
  });
  validateTheoryWorkingSet(state, { profile: "lab" });
  let replayed = createTheoryWorkingSet({ profile: "lab" });
  for (const entry of state.command_log) {
    const command = entry.command.type === "add_citation" ? { ...entry.command, context_ref: null } : entry.command;
    if (entry.command.type === "add_citation") requireSnapshot(entry.command.context_ref == null ||
      snapshotIdentity(entry.command.context_ref), "invalid historical context reference");
    replayed = applyTheoryCommand(replayed, command, { profile: "lab" });
  }
  requireSnapshot(sameSnapshot(replayComparable(state), replayComparable(replayed)), "working set disagrees with command replay");
  return state;
}

export function serializeTheoryWorkingSet(state, options) {
  labOptions(options);
  validateTheoryWorkingSet(state, { profile: "lab" });
  const envelope = { kind: LAB_THEORY_STATE_KIND, version: LAB_THEORY_STATE_VERSION, profile: "lab",
    working_set: copySnapshotData(state) };
  // Serialization accepts only data the strict v1 reader can reconstruct. This
  // catches malformed containers even if a consumer assembled them manually.
  rehydrateTheoryWorkingSet(envelope, { profile: "lab" });
  return freezeSnapshot(envelope);
}
