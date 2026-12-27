import { LAB_THEORY_STATE_KIND, LEGACY_THEORY_STATE_FIELDS } from "./theory-persistence.js";
import { rehydrateReviewedTheoryWorkingSet, serializeReviewedTheoryWorkingSet } from "./theory-review-persistence.js";
import { applyTheoryCommand, validateTheoryWorkingSet } from "./theory-working-set.js";
import { VERIFICATION_STATE_FIELDS } from "./theory-verification-reviews.js";
import { restorePortableTheoryBundle, THEORY_SEMANTIC_FIELDS } from "./theory-portability.js";
import { createEvidenceGroup, restoreTheoryCitationSnapshot } from "./theory-citations.js";
import { createVerseRangeTarget } from "./semantic-targets.js";
import { copySnapshotData, exactSnapshotFields, freezeSnapshot, requireSnapshot, sameSnapshot, snapshotKey, snapshotIdentity } from "./theory-snapshot-validation.js";

export const IMPORTED_THEORY_STATE_VERSION = 3;
const lab = Object.freeze({ profile: "lab" });
const fields = [...LEGACY_THEORY_STATE_FIELDS, ...VERIFICATION_STATE_FIELDS, "import_origin"];
const requireLab = options => {
  exactSnapshotFields(copySnapshotData(options), ["profile"]);
  requireSnapshot(options.profile === "lab", "Lab profile required");
};

// Imported semantic authority is an explicit immutable baseline. Only real
// subsequent local actions enter the journal/Undo stack; importing is no review.
export function prepareImportedTheoryWorkingSet(input) {
  const bundle = restorePortableTheoryBundle(input);
  const semantic = Object.fromEntries(THEORY_SEMANTIC_FIELDS.map(key => [key, bundle[key]]));
  const state = freezeSnapshot({ ...semantic, schema_version: 3, profile: "lab", import_origin: bundle,
    active_theory_id: null, active_theory_version_id: null, active_role: "supports", recent_theories: [],
    command_log: [], citation_history: [], review_history: [] });
  validateTheoryWorkingSet(state, lab);
  return state;
}

export function migrateReviewedTheoryWorkingSet(state, options) {
  requireLab(options);
  if (state.schema_version === 3) { validateTheoryWorkingSet(state, lab); return state; }
  // Validate every accepted V2 fact and journal entry before changing version.
  const accepted = rehydrateReviewedTheoryWorkingSet(serializeReviewedTheoryWorkingSet(state, lab), lab);
  return freezeSnapshot({ ...accepted, schema_version: 3, import_origin: null });
}

export function rehydrateImportedTheoryWorkingSet(envelope, options) {
  requireLab(options);
  const data = copySnapshotData(envelope);
  exactSnapshotFields(data, ["kind", "version", "profile", "working_set"]);
  requireSnapshot(data.kind === LAB_THEORY_STATE_KIND && data.profile === "lab" && [1, 2, 3].includes(data.version), "unsupported Lab theory envelope");
  if (data.version < 3) {
    const accepted = rehydrateReviewedTheoryWorkingSet(data, lab);
    return freezeSnapshot({ ...accepted, schema_version: 3, import_origin: null });
  }
  const input = data.working_set;
  exactSnapshotFields(input, fields);
  requireSnapshot(input.schema_version === 3 && input.profile === "lab", "unsupported V3 working set");
  if (input.import_origin === null) {
    const { import_origin, ...legacy } = input;
    const accepted = rehydrateReviewedTheoryWorkingSet({ kind: data.kind, version: 2, profile: "lab",
      working_set: { ...legacy, schema_version: 2 } }, lab);
    return freezeSnapshot({ ...accepted, schema_version: 3, import_origin: null });
  }
  let state = prepareImportedTheoryWorkingSet(input.import_origin);
  requireSnapshot(Array.isArray(input.command_log) && Array.isArray(input.citation_history), "invalid imported journal");
  const citationCache = new Map(state.citations.map(citation => [snapshotKey(citation), citation]));
  const historicalByCommand = new Map();
  for (const mutation of input.citation_history) {
    exactSnapshotFields(mutation, ["command_id", "kind", "before", "after", "undo_of"]);
    requireSnapshot(!historicalByCommand.has(mutation.command_id), "duplicate imported mutation");
    historicalByCommand.set(mutation.command_id, mutation);
  }
  const restoreCitation = value => {
    if (value === null) return null;
    const key = snapshotKey(value);
    if (citationCache.has(key)) return citationCache.get(key);
    const group = createEvidenceGroup(createVerseRangeTarget({ translation_id: value.target?.translation_id,
      reference: value.evidence_group?.reference }));
    const restored = restoreTheoryCitationSnapshot(value, {
      theory_version: state.theory_versions.find(version => version.id === value.theory_version_id),
      claim: value.claim_id === null ? null : state.claims.find(claim => claim.id === value.claim_id), evidence_group: group,
    });
    citationCache.set(key, restored);
    return restored;
  };
  const withoutContext = citation => citation === null ? null : Object.fromEntries(Object.entries(citation).filter(([key]) => key !== "context"));
  for (const entry of input.command_log) {
    exactSnapshotFields(entry, ["sequence", "command", "outcome", "result_id"]);
    requireSnapshot(entry.sequence === state.command_log.length + 1, "invalid imported command sequence");
    if (entry.command.type === "add_citation") requireSnapshot(entry.command.context_ref == null ||
      snapshotIdentity(entry.command.context_ref), "invalid historical context reference");
    const command = entry.command.type === "add_citation" ? { ...entry.command, context_ref: null } : entry.command;
    const before = state;
    state = applyTheoryCommand(state, command, lab);
    requireSnapshot(state !== before, "repeated imported command ID");
    const historical = historicalByCommand.get(entry.command.id);
    if (historical) {
      const generated = state.citation_history.at(-1);
      requireSnapshot(state.citation_history.length === before.citation_history.length + 1 && generated.command_id === entry.command.id &&
        sameSnapshot({ ...generated, before: withoutContext(generated.before), after: withoutContext(generated.after) },
          { ...historical, before: withoutContext(historical.before), after: withoutContext(historical.after) }), "imported history differs from replay");
      const mutation = freezeSnapshot({ ...historical, before: restoreCitation(historical.before), after: restoreCitation(historical.after) });
      const id = (mutation.before ?? mutation.after).id;
      const citations = state.citations.filter(citation => citation.id !== id);
      if (mutation.after) citations.push(mutation.after);
      citations.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      state = freezeSnapshot({ ...state, citations, citation_history: [...state.citation_history.slice(0, -1), mutation] });
    }
    const generated = state.command_log.at(-1);
    requireSnapshot(generated.sequence === entry.sequence && generated.outcome === entry.outcome && generated.result_id === entry.result_id,
      "imported journal outcome differs from replay");
    state = freezeSnapshot({ ...state, command_log: [...state.command_log.slice(0, -1), freezeSnapshot(entry)] });
  }
  validateTheoryWorkingSet(state, lab);
  requireSnapshot(sameSnapshot(state, input), "imported authority differs from baseline and genuine command replay");
  return state;
}

export function serializeImportedTheoryWorkingSet(state, options) {
  requireLab(options);
  validateTheoryWorkingSet(state, lab);
  requireSnapshot(state.schema_version === 3, "explicit V3 working set required");
  const envelope = { kind: LAB_THEORY_STATE_KIND, version: 3, profile: "lab", working_set: copySnapshotData(state) };
  rehydrateImportedTheoryWorkingSet(envelope, lab);
  return freezeSnapshot(envelope);
}
