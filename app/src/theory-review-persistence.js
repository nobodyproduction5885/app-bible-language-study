import { LAB_THEORY_STATE_KIND, LEGACY_THEORY_STATE_FIELDS, rehydrateTheoryWorkingSet } from "./theory-persistence.js";
import { createTheoryWorkingSet, upgradeTheoryWorkingSet, applyTheoryCommand, validateTheoryWorkingSet,
  THEORY_COMMAND_TYPES, REVIEW_COMMAND_TYPES } from "./theory-working-set.js";
import { emptyVerificationState } from "./theory-verification-reviews.js";
import { requireSnapshot, copySnapshotData, exactSnapshotFields, sameSnapshot, freezeSnapshot } from "./theory-snapshot-validation.js";

export const REVIEWED_THEORY_STATE_VERSION = 2;
const reviewFields = Object.keys(emptyVerificationState());
const lab = Object.freeze({ profile: "lab" });
function requireLab(options) {
  const data = copySnapshotData(options);
  exactSnapshotFields(data, ["profile"]);
  requireSnapshot(data.profile === "lab", "Lab profile required");
}

// The accepted V1 decoder remains the complete evidence validation authority.
// Only review commands are removed from its validation projection; original
// command IDs, payloads and outcomes remain, with temporary contiguous sequence
// positions. The returned V2 authority retains every original journal position.
function legacyEvidenceProjection(input) {
  const evidence = Object.fromEntries(LEGACY_THEORY_STATE_FIELDS.map(key => [key, input[key]]));
  requireSnapshot(Array.isArray(input.command_log) && Array.isArray(input.recent_theories), "invalid V2 journal");
  const sequenceMap = new Map();
  const log = [];
  input.command_log.forEach((entry, index) => {
    exactSnapshotFields(entry, ["sequence", "command", "outcome", "result_id"]);
    requireSnapshot(entry.sequence === index + 1 && [...THEORY_COMMAND_TYPES, ...REVIEW_COMMAND_TYPES].includes(entry.command?.type), "invalid V2 command sequence/type");
    if (THEORY_COMMAND_TYPES.includes(entry.command.type)) {
      sequenceMap.set(entry.sequence, log.length + 1);
      log.push({ ...entry, sequence: log.length + 1 });
    }
  });
  return { ...evidence, schema_version: 1, command_log: log,
    recent_theories: input.recent_theories.map(entry => {
      exactSnapshotFields(entry, ["theory_id", "sequence"]);
      requireSnapshot(sequenceMap.has(entry.sequence), "recency must refer to an evidence command");
      return { ...entry, sequence: sequenceMap.get(entry.sequence) };
    }) };
}
const withoutContext = citation => {
  if (citation === null) return null;
  const { context, ...evidence } = citation;
  return evidence;
};

export function rehydrateReviewedTheoryWorkingSet(envelope, options) {
  requireLab(options); // Stable cannot inspect even the payload.
  const data = copySnapshotData(envelope);
  exactSnapshotFields(data, ["kind", "version", "profile", "working_set"]);
  requireSnapshot(data.kind === LAB_THEORY_STATE_KIND && data.profile === "lab" && [1, REVIEWED_THEORY_STATE_VERSION].includes(data.version),
    "unsupported Lab theory envelope");
  if (data.version === 1) {
    // No fields/commands are admitted to V1 by this migration. Validation
    // completes before empty review authority is added or storage is touched.
    return upgradeTheoryWorkingSet(rehydrateTheoryWorkingSet(data, lab), lab);
  }
  const input = data.working_set;
  exactSnapshotFields(input, [...LEGACY_THEORY_STATE_FIELDS, ...reviewFields]);
  requireSnapshot(input.schema_version === REVIEWED_THEORY_STATE_VERSION && input.profile === "lab", "unsupported V2 working set");
  reviewFields.forEach(key => requireSnapshot(Array.isArray(input[key]), "invalid review collection: " + key));
  const evidence = rehydrateTheoryWorkingSet({ kind: LAB_THEORY_STATE_KIND, version: 1, profile: "lab",
    working_set: legacyEvidenceProjection(input) }, lab);
  const history = new Map(evidence.citation_history.map(entry => [entry.command_id, entry]));
  let state = upgradeTheoryWorkingSet(createTheoryWorkingSet(lab), lab);
  for (const entry of input.command_log) {
    const command = entry.command.type === "add_citation" ? { ...entry.command, context_ref: null } : entry.command;
    const previousHistoryLength = state.citation_history.length;
    state = applyTheoryCommand(state, command, lab);
    // Restore the exact historical context/record identity immediately after
    // each evidence mutation, before any review command can examine it. No
    // current #89 resolver participates in rehydration.
    const historical = history.get(entry.command.id);
    if (historical) {
      const generated = state.citation_history.at(-1);
      requireSnapshot(state.citation_history.length === previousHistoryLength + 1 && generated.command_id === historical.command_id &&
        sameSnapshot({ ...generated, before: withoutContext(generated.before), after: withoutContext(generated.after) },
          { ...historical, before: withoutContext(historical.before), after: withoutContext(historical.after) }), "historical mutation differs from replay");
      const id = (historical.before ?? historical.after).id;
      const citations = state.citations.filter(citation => citation.id !== id);
      if (historical.after !== null) citations.push(historical.after);
      citations.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      state = freezeSnapshot({ ...state, citations,
        citation_history: [...state.citation_history.slice(0, -1), historical] });
    }
    // Preserve original accepted capture command/context reference, after its
    // context-independent semantics and historical capture have been checked.
    const accepted = state.command_log.at(-1);
    requireSnapshot(accepted.sequence === entry.sequence && accepted.outcome === entry.outcome && accepted.result_id === entry.result_id,
      "V2 journal outcome disagrees with replay");
    state = freezeSnapshot({ ...state, command_log: [...state.command_log.slice(0, -1), freezeSnapshot(entry)] });
  }
  validateTheoryWorkingSet(state, lab);
  requireSnapshot(sameSnapshot(state, input), "V2 authority disagrees with deterministic review/evidence replay");
  return state;
}

export function serializeReviewedTheoryWorkingSet(state, options) {
  requireLab(options);
  validateTheoryWorkingSet(state, lab);
  requireSnapshot(state.schema_version === REVIEWED_THEORY_STATE_VERSION, "explicit V2 working set required");
  const envelope = { kind: LAB_THEORY_STATE_KIND, version: REVIEWED_THEORY_STATE_VERSION, profile: "lab", working_set: copySnapshotData(state) };
  rehydrateReviewedTheoryWorkingSet(envelope, lab);
  return freezeSnapshot(envelope);
}
