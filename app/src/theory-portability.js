import { createTopic, createTheory, createTheoryVersion, reviseTheoryVersion, createClaim,
  createEvidenceGroup, restoreTheoryCitationSnapshot, citationDuplicateKey } from "./theory-citations.js";
import { createVerseRangeTarget } from "./semantic-targets.js";
import { restoreVerificationPlanSnapshot, restoreCitationReviewSnapshot, restoreEvidenceGroupReviewSnapshot,
  restoreCounterevidenceReviewSnapshot } from "./theory-verification-reviews.js";
import { READER_THEORY_FIXTURE } from "./theory-reader-fixture.js";
import { copySnapshotData, exactSnapshotFields, freezeSnapshot, sameSnapshot, snapshotKey, snapshotIdentity } from "./theory-snapshot-validation.js";

export const THEORY_BUNDLE_KIND = "bibleapp:theory-bundle";
export const THEORY_BUNDLE_VERSION = 1;
export const THEORY_SEMANTIC_FIELDS = Object.freeze([
  "topics", "theories", "theory_versions", "current_versions", "claims", "citations", "verification_plans",
  "current_verification_plans", "citation_reviews", "evidence_group_reviews", "counterevidence_reviews", "pinned_theory_ids",
]);
const recordCollections = THEORY_SEMANTIC_FIELDS.filter(key => !["current_versions", "current_verification_plans", "pinned_theory_ids"].includes(key));
const reviewCollections = ["citation_reviews", "evidence_group_reviews", "counterevidence_reviews"];
const brands = new WeakSet();
const requireValue = (condition, message) => { if (!condition) throw new TypeError("Theory portability: " + message); };
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const orderRecords = records => [...records].sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0) || compare(a.id, b.id));
const lookup = (records, id, label) => {
  const record = records.get(id);
  requireValue(record, "unknown " + label);
  return record;
};
const conflictsOrder = (a, b) => compare(snapshotKey(a), snapshotKey(b));
export class TheoryPortabilityConflict extends TypeError {
  constructor(conflicts) {
    const details = freezeSnapshot([...conflicts].sort(conflictsOrder));
    super("Theory import conflicts: " + details.map(conflict => conflict.code + " (" + conflict.collection + ")").join(", "));
    this.name = "TheoryPortabilityConflict";
    this.conflicts = details;
  }
}
const rejectConflict = (code, collection, id) => { throw new TheoryPortabilityConflict([{ code, collection, id }]); };
export const isPortableTheoryBundle = value => brands.has(value);

function indexed(list, label) {
  requireValue(Array.isArray(list), label + " must be an array");
  const map = new Map();
  for (const value of list) {
    requireValue(snapshotIdentity(value?.id) && !map.has(value.id), "duplicate/invalid " + label + " identity");
    map.set(value.id, value);
  }
  return map;
}
function reconstruct(list, factory, label) {
  const input = indexed(list, label);
  const made = new Map();
  for (const value of [...input.values()].sort((a, b) => compare(a.id, b.id))) {
    const record = factory(value);
    requireValue(sameSnapshot(value, record), "noncanonical " + label + " payload");
    made.set(record.id, record);
  }
  return made;
}
function reconstructLineage(list, factory, label) {
  const input = indexed(list, label);
  const made = new Map(), visiting = new Set();
  function visit(id) {
    if (made.has(id)) return made.get(id);
    requireValue(!visiting.has(id), "cyclic " + label + " lineage");
    const value = lookup(input, id, label + " lineage");
    visiting.add(id);
    const previous = value.supersedes_id === null ? null : visit(value.supersedes_id);
    const record = factory(value, previous);
    requireValue(sameSnapshot(value, record), "noncanonical " + label + " payload");
    visiting.delete(id);
    made.set(id, record);
    return record;
  }
  [...input.keys()].sort(compare).forEach(visit);
  return made;
}
function familyHeads(records, family, collection) {
  const families = new Map();
  for (const value of records) {
    const key = family(value);
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(value);
  }
  const result = new Map();
  for (const [key, values] of families) {
    const superseded = new Set(values.map(value => value.supersedes_id).filter(Boolean));
    const heads = values.filter(value => !superseded.has(value.id));
    if (heads.length !== 1 || values.filter(value => value.supersedes_id === null).length !== 1) {
      rejectConflict("divergent_" + (collection === "theory_versions" ? "theory_version" : collection === "verification_plans" ? "plan" : "review_family") + "_heads", collection, key);
    }
    result.set(key, heads[0]);
  }
  return result;
}
function uniqueMappings(input, fields, identity, target, records, label) {
  const result = new Map();
  for (const entry of input) {
    exactSnapshotFields(entry, fields);
    requireValue(snapshotIdentity(entry[identity]) && !result.has(entry[identity]), "duplicate/invalid " + label + " mapping");
    lookup(records, entry[target], label);
    result.set(entry[identity], entry);
  }
  return result;
}
function assertLogicalCitations(citations) {
  const keys = new Map();
  for (const citation of citations) {
    const key = citationDuplicateKey(citation);
    if (keys.has(key) && keys.get(key) !== citation.id) rejectConflict("logical_citation_collision", "citations", [keys.get(key), citation.id].sort(compare).join(" / "));
    keys.set(key, citation.id);
  }
}
function reviewFamily(review, plans) {
  const plan = lookup(plans, review.plan_version_id, "review plan");
  return snapshotKey([review.kind, review.theory_version_id, plan.plan_id,
    review.kind === "citation_review" ? review.citation_id : review.kind === "evidence_group_review" ? review.evidence_group_id : null]);
}

// Import JSON becomes live semantic authority only after all domain and review
// factories have reconstructed it. Collection ordering is canonical; captured
// text/context/source/review snapshots retain their exact payload and ordering.
export function restorePortableTheoryBundle(input) {
  const data = copySnapshotData(input);
  exactSnapshotFields(data, ["kind", "version", ...THEORY_SEMANTIC_FIELDS]);
  requireValue(data.kind === THEORY_BUNDLE_KIND && data.version === THEORY_BUNDLE_VERSION, "unsupported theory bundle");
  for (const key of THEORY_SEMANTIC_FIELDS) requireValue(Array.isArray(data[key]), "invalid " + key);
  const topics = reconstruct(data.topics, item => createTopic({ id: item.id, question: item.question }), "topic");
  const theories = reconstruct(data.theories, item => createTheory({ id: item.id,
    topic: lookup(topics, item.topic_id, "theory topic") }), "theory");
  const versions = reconstructLineage(data.theory_versions, (item, previous) => previous
    ? reviseTheoryVersion(previous, item.statement)
    : createTheoryVersion({ theory: lookup(theories, item.theory_id, "version theory"), statement: item.statement }), "theory version");
  for (const version of versions.values()) requireValue(lookup(theories, version.theory_id, "version theory").topic_id === version.topic_id,
    "foreign version topic");
  const versionHeads = familyHeads([...versions.values()], item => item.theory_id, "theory_versions");
  const currentVersions = uniqueMappings(data.current_versions, ["theory_id", "theory_version_id"], "theory_id", "theory_version_id", versions, "current version");
  requireValue(currentVersions.size === theories.size && versionHeads.size === theories.size, "every theory requires one current version");
  for (const theory of theories.values()) requireValue(currentVersions.get(theory.id)?.theory_version_id === versionHeads.get(theory.id)?.id,
    "current theory mapping must name its sole lineage head");
  const claims = reconstruct(data.claims, item => createClaim({ id: item.id,
    theory_version: lookup(versions, item.theory_version_id, "claim version"), statement: item.statement }), "claim");
  const citationCache = new Map();
  function restoreCitation(item) {
    const key = snapshotKey(item);
    if (citationCache.has(key)) return citationCache.get(key);
    requireValue(item?.evidence_group?.reference, "citation evidence group required");
    const group = createEvidenceGroup(createVerseRangeTarget({ translation_id: item.target?.translation_id, reference: item.evidence_group.reference }));
    requireValue(sameSnapshot(item.evidence_group, group), "noncanonical citation group");
    const value = restoreTheoryCitationSnapshot(item, {
      theory_version: lookup(versions, item.theory_version_id, "citation version"),
      claim: item.claim_id === null ? null : lookup(claims, item.claim_id, "citation claim"), evidence_group: group,
    });
    citationCache.set(key, value);
    return value;
  }
  const citations = reconstruct(data.citations, restoreCitation, "citation");
  assertLogicalCitations([...citations.values()]);
  const plans = reconstructLineage(data.verification_plans, (item, previous) => restoreVerificationPlanSnapshot(item, {
    theory_version: lookup(versions, item.theory_version_id, "plan theory version"), previous,
  }), "verification plan");
  const planHeads = familyHeads([...plans.values()], item => item.plan_id, "verification_plans");
  const currentPlans = uniqueMappings(data.current_verification_plans, ["theory_version_id", "plan_version_id"],
    "theory_version_id", "plan_version_id", plans, "current plan");
  const plannedVersions = new Set([...plans.values()].map(plan => plan.theory_version_id));
  requireValue(currentPlans.size === plannedVersions.size, "every planned version requires one current plan mapping");
  for (const [versionId, mapping] of currentPlans) {
    lookup(versions, versionId, "current plan theory version");
    const plan = lookup(plans, mapping.plan_version_id, "current plan");
    requireValue(plan.theory_version_id === versionId && planHeads.get(plan.plan_id)?.id === plan.id,
      "current plan mapping must name an exact-version lineage head");
  }
  const restoredReviews = {};
  const allReviewIds = new Set();
  for (const collection of reviewCollections) {
    const values = reconstructLineage(data[collection], (item, previous) => {
      const plan = lookup(plans, item.plan_version_id, "review plan");
      if (previous) requireValue(reviewFamily(previous, plans) === reviewFamily(item, plans), "foreign review family lineage");
      if (previous) requireValue(plan.revision >= lookup(plans, previous.plan_version_id, "previous review plan").revision,
        "review lineage cannot move backwards through plan revisions");
      const dependencies = { plan, previous };
      if (collection === "citation_reviews") return restoreCitationReviewSnapshot(item, { ...dependencies, citation: restoreCitation(item.citation_snapshot) });
      if (collection === "evidence_group_reviews") return restoreEvidenceGroupReviewSnapshot(item, dependencies);
      return restoreCounterevidenceReviewSnapshot(item, { ...dependencies, restoreCitation });
    }, collection);
    for (const value of values.values()) {
      requireValue(!allReviewIds.has(value.id), "duplicate identity across review kinds");
      allReviewIds.add(value.id);
    }
    familyHeads([...values.values()], item => reviewFamily(item, plans), collection);
    restoredReviews[collection] = orderRecords(values.values());
  }
  requireValue(data.pinned_theory_ids.every(id => theories.has(id)) && new Set(data.pinned_theory_ids).size === data.pinned_theory_ids.length,
    "invalid pinned theory identities");
  const bundle = freezeSnapshot({ kind: THEORY_BUNDLE_KIND, version: THEORY_BUNDLE_VERSION,
    topics: orderRecords(topics.values()), theories: orderRecords(theories.values()), theory_versions: orderRecords(versions.values()),
    current_versions: [...currentVersions.values()].sort((a, b) => compare(a.theory_id, b.theory_id)),
    claims: orderRecords(claims.values()), citations: orderRecords(citations.values()), verification_plans: orderRecords(plans.values()),
    current_verification_plans: [...currentPlans.values()].sort((a, b) => compare(a.theory_version_id, b.theory_version_id)),
    ...restoredReviews, pinned_theory_ids: [...data.pinned_theory_ids].sort(compare),
  });
  brands.add(bundle);
  return bundle;
}
export const rehydratePortableTheoryBundle = restorePortableTheoryBundle;
export const validatePortableTheoryBundle = input => { restorePortableTheoryBundle(input); return true; };

function omitUnusedBootstrap(bundle) {
  const topic = bundle.topics.find(item => item.id === READER_THEORY_FIXTURE.topic.id);
  if (!topic || topic.question !== READER_THEORY_FIXTURE.topic.question) return bundle;
  const removed = new Set();
  for (const seed of READER_THEORY_FIXTURE.theories) {
    const theory = bundle.theories.find(item => item.id === seed.id);
    if (!theory || theory.topic_id !== topic.id || bundle.pinned_theory_ids.includes(theory.id)) continue;
    const versions = bundle.theory_versions.filter(version => version.theory_id === theory.id);
    if (versions.length !== 1 || !sameSnapshot(versions[0], createTheoryVersion({ theory, statement: seed.statement }))) continue;
    const versionId = versions[0].id;
    if (bundle.claims.some(claim => claim.theory_version_id === versionId) || bundle.citations.some(citation => citation.theory_id === theory.id) ||
      bundle.verification_plans.some(plan => plan.theory_version_id === versionId) ||
      reviewCollections.some(collection => bundle[collection].some(review => review.theory_version_id === versionId))) continue;
    removed.add(theory.id);
  }
  if (!removed.size) return bundle;
  const theories = bundle.theories.filter(theory => !removed.has(theory.id));
  return restorePortableTheoryBundle({ ...bundle, theories,
    topics: bundle.topics.filter(item => item.id !== topic.id || theories.some(theory => theory.topic_id === item.id)),
    theory_versions: bundle.theory_versions.filter(version => !removed.has(version.theory_id)),
    current_versions: bundle.current_versions.filter(mapping => !removed.has(mapping.theory_id)),
  });
}
export function exportPortableTheoryBundle(working) {
  // The owning runtime validates its operational state. This projection validates
  // every exported semantic record anew without depending on any journal/profile.
  const data = { kind: THEORY_BUNDLE_KIND, version: THEORY_BUNDLE_VERSION };
  for (const key of THEORY_SEMANTIC_FIELDS) data[key] = working[key] ?? (working.schema_version === 1 &&
    ["verification_plans", "current_verification_plans", ...reviewCollections].includes(key) ? [] : undefined);
  const bundle = omitUnusedBootstrap(restorePortableTheoryBundle(data));
  return THEORY_SEMANTIC_FIELDS.every(key => bundle[key].length === 0) ? null : bundle;
}

function mergedRecords(left, right, collection, conflicts) {
  const values = new Map(left.map(value => [value.id, value]));
  for (const value of right) {
    if (values.has(value.id) && !sameSnapshot(values.get(value.id), value)) conflicts.push({ code: "incompatible_id", collection, id: value.id });
    else values.set(value.id, value);
  }
  return orderRecords(values.values());
}
function isAncestor(ancestor, head, records) {
  let current = records.get(head);
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    if (current.id === ancestor) return true;
    seen.add(current.id);
    current = records.get(current.supersedes_id);
  }
  return false;
}
function mergedMappings(left, right, identity, target, records, collection, conflicts) {
  const values = new Map(left.map(value => [value[identity], value]));
  const byId = new Map(records.map(value => [value.id, value]));
  for (const value of right) {
    const previous = values.get(value[identity]);
    if (!previous || sameSnapshot(previous, value) || isAncestor(previous[target], value[target], byId)) values.set(value[identity], value);
    else if (!isAncestor(value[target], previous[target], byId)) conflicts.push({ code: "divergent_current_heads", collection, id: value[identity] });
  }
  return [...values.values()].sort((a, b) => compare(a[identity], b[identity]));
}
export function preparePortableTheoryMerge(current, incoming) {
  const right = restorePortableTheoryBundle(incoming);
  if (current === null) return right;
  const left = restorePortableTheoryBundle(current), conflicts = [];
  const merged = { kind: THEORY_BUNDLE_KIND, version: THEORY_BUNDLE_VERSION };
  for (const collection of recordCollections) merged[collection] = mergedRecords(left[collection], right[collection], collection, conflicts);
  if (conflicts.length) throw new TheoryPortabilityConflict(conflicts);
  merged.current_versions = mergedMappings(left.current_versions, right.current_versions, "theory_id", "theory_version_id",
    merged.theory_versions, "current_versions", conflicts);
  merged.current_verification_plans = mergedMappings(left.current_verification_plans, right.current_verification_plans, "theory_version_id", "plan_version_id",
    merged.verification_plans, "current_verification_plans", conflicts);
  merged.pinned_theory_ids = [...new Set([...left.pinned_theory_ids, ...right.pinned_theory_ids])].sort(compare);
  if (conflicts.length) throw new TheoryPortabilityConflict(conflicts);
  // Reconstruct the complete union before the coordinator may mutate any store.
  // This detects logical citation collisions and branched review/version heads.
  return restorePortableTheoryBundle(merged);
}
export const preparePortableTheoryReplace = incoming => restorePortableTheoryBundle(incoming);
