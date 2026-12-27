// The existing reviewed fixture remains distinct from the recovered proposed index.
// See docs/study-sets/README.md for the two different editorial statuses.
import { RECOVERED_PARABLES_SET } from "./parables-study-set.generated.js";
import { applyReviewedParablesRelationships } from "./parables-parallel-reviews.js";
export const STUDY_SETS = [{
  format: "bibleapp:study-set", schema_version: 1,
  set_id: "mustard-seed-fixture", title: "Mustard seed · provisional fixture",
  status: "provisional_fixture",
  description: "A small working example, not the imported Parables of Jesus collection. Scripture comes from your selected local edition.",
  sources: [{ source_id: "project-review", title: "App source review, 2026-10-29", kind: "project_review", rights_status: "project_authored", note: "Original reference metadata; bundled Scripture retains its existing notices. Editorial relationships are passage-level, not token alignment." }],
  groups: [{
    group_id: "kingdom-growth", title: "Mustard seed: kingdom growth",
    review: { status: "reviewed", source_id: "project-review", note: "Matthew 13:31–32 and Mark 4:30–32 both compare the kingdom to a small mustard seed growing large enough to shelter birds. Matthew 17:20 is a distinct faith teaching, related by imagery only." },
    members: [
      { member_id: "matthew-kingdom", book_id: "matthew", segments: [{ chapter: 13, verse_start: 31, verse_end: 32 }], relation: "anchor" },
      { member_id: "mark-kingdom", book_id: "mark", segments: [{ chapter: 4, verse_start: 30, verse_end: 32 }], relation: "parallel" },
      { member_id: "matthew-faith", book_id: "matthew", segments: [{ chapter: 17, verse_start: 20, verse_end: 20 }], relation: "related" },
    ],
  }, {
    group_id: "faith-teaching", title: "Mustard seed: faith teaching",
    review: { status: "reviewed", source_id: "project-review", note: "A separate single-passage group for the faith teaching. No direct parallel is asserted in this fixture." },
    members: [{ member_id: "matthew-faith", book_id: "matthew", segments: [{ chapter: 17, verse_start: 20, verse_end: 20 }], relation: "anchor" }],
  }],
}, applyReviewedParablesRelationships(RECOVERED_PARABLES_SET)];
