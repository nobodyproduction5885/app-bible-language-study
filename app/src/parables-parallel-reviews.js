// Local, reviewed editorial relations; not an alteration of the original Parables index.
// Evidence and exact packaged BSB source blobs: docs/study-sets/PARALLEL_REVIEW.md.
// A reviewed relation may be a direct parallel or a related passage for individual reading.
// It does NOT assert verse-by-verse alignment, doctrinal approval, photo rights,
// source-token equivalence, or acceptance of the whole recovered collection.
const LOCAL_REVIEW_SOURCE_ID = "bsb-passage-review";
const LOST_SHEEP_SOURCE_ID = "lost-sheep-passage-review";
const RELATED_SOURCE_ID = "related-parables-passage-review";

function passage(book, relation, ...segments) {
  return { book, relation, segments };
}

const REVIEWED_RELATIONSHIPS = {
  "purpose-of-parables": {
    category: "teaching_context", source_id: "purpose-teaching-context",
    members: [
      passage("matthew", "anchor", [13, 10, 17]),
      passage("mark", "parallel", [4, 10, 12]),
      passage("luke", "parallel", [8, 9, 10]),
    ],
    note: "Read these teaching passages individually. In Matthew the disciples ask why Jesus speaks in parables, and he contrasts seeing and hearing. Mark places the question among the Twelve and those around Jesus. In Luke the disciples ask what the parable means.",
  },
  "sower": {
    source_id: LOCAL_REVIEW_SOURCE_ID,
    members: [
      passage("matthew", "anchor", [13, 1, 9, "parable"], [13, 18, 23, "explanation"]),
      passage("mark", "parallel", [4, 1, 9, "parable"], [4, 13, 20, "explanation"]),
      passage("luke", "parallel", [8, 4, 8, "parable"], [8, 11, 15, "explanation"]),
    ],
    note: "Project passage-level review of BSB Matthew 13:1–9,18–23, Mark 4:1–9,13–20, and Luke 8:4–8,11–15: each presents the Sower and the path, rocky, thorny, and good soils, then an explanation. Literary wording and verse/section lengths differ; no verse or token alignment is implied.",
  },
  "hidden-treasure": {
    source_id: "treasure-and-pearl-readings",
    members: [passage("matthew", "anchor", [13, 44, 44])],
    note: "The finder hides the treasure again, sells his possessions with joy and buys the field. The next reading follows a merchant already searching for pearls.",
  },
  "pearl-of-great-value": {
    source_id: "treasure-and-pearl-readings",
    members: [passage("matthew", "anchor", [13, 45, 46])],
    note: "Verse 45 introduces a merchant looking for fine pearls. Verse 46 completes the story when he sells his possessions to buy one pearl.",
  },
  "mustard-seed": {
    source_id: LOCAL_REVIEW_SOURCE_ID,
    members: [
      passage("matthew", "anchor", [13, 31, 32]),
      passage("mark", "parallel", [4, 30, 32]),
      passage("luke", "parallel", [13, 18, 19]),
    ],
    note: "Project passage-level review of BSB Matthew 13:31–32, Mark 4:30–32, and Luke 13:18–19: each uses mustard-seed growth to illustrate the kingdom. Plant/tree wording differs; no verse or token alignment is implied.",
  },
  "leaven": {
    source_id: LOCAL_REVIEW_SOURCE_ID,
    members: [
      passage("matthew", "anchor", [13, 33, 33]),
      passage("luke", "parallel", [13, 20, 21]),
    ],
    note: "Project passage-level review of BSB Matthew 13:33 and Luke 13:20–21: each describes a woman mixing leaven into three measures of flour until all is leavened. Differences in introduction and wording do not imply verse or token alignment.",
  },
  "tenants": {
    source_id: LOCAL_REVIEW_SOURCE_ID,
    members: [
      passage("matthew", "anchor", [21, 33, 44]),
      passage("mark", "parallel", [12, 1, 11]),
      passage("luke", "parallel", [20, 9, 18]),
    ],
    note: "Project passage-level review of BSB Matthew 21:33–44, Mark 12:1–11, and Luke 20:9–18: each recounts the vineyard landowner, violent tenants, rejected son/heir, judgment, and rejected-stone citation. Narrative and verse details differ; no verse or token alignment is implied.",
  },
  "lost-sheep": {
    source_id: LOST_SHEEP_SOURCE_ID,
    members: [
      passage("matthew", "anchor", [18, 10, 14]),
      passage("luke", "parallel", [15, 3, 7]),
    ],
    comparison_editions: ["asv", "dbt", "drb", "kjv", "slt", "wbt", "web", "ylt"],
    note: "Both passages describe seeking one sheep out of a hundred. Matthew speaks of the little ones. Luke emphasizes rejoicing over repentance. The full Matthew 18:10–14 range includes verse 11, which is absent in the bundled BSB and ERV.",
  },
  "weeds": {
    source_id: RELATED_SOURCE_ID,
    members: [
      passage("matthew", "anchor", [13, 24, 30, "parable"], [13, 36, 43, "explanation"]),
      passage("mark", "related", [4, 26, 29]),
    ],
    note: "Both stories follow a field to harvest. In Matthew an enemy sows weeds among wheat, and Jesus later explains the harvest. In Mark the farmer sleeps and wakes while the grain grows. Read each account separately.",
  },
  "wedding-banquet": {
    source_id: RELATED_SOURCE_ID,
    members: [
      passage("matthew", "anchor", [22, 1, 14]),
      passage("luke", "related", [14, 16, 24]),
    ],
    note: "Both banquets begin with invitations that guests refuse. Matthew tells of a king arranging his son’s wedding and examining a guest’s clothing. Luke names the invitees’ excuses and the people brought in from the streets and lanes.",
  },
  "talents": {
    source_id: RELATED_SOURCE_ID,
    members: [
      passage("matthew", "anchor", [25, 14, 30]),
      passage("luke", "related", [19, 11, 27]),
    ],
    note: "Both masters entrust money to servants and later ask what they did with it. Matthew gives three servants different sums according to ability. Luke frames the accounting around a nobleman seeking kingship and assigns cities as rewards.",
  },
};

function matchesPassage(member, expected) {
  return member?.book_id === expected.book && member.relation === expected.relation &&
    member.segments?.length === expected.segments.length &&
    expected.segments.every(([chapter, start, end, part], index) => {
      const actual = member.segments[index];
      return actual?.chapter === chapter && actual.verse_start === start &&
        actual.verse_end === end && actual.part === part;
    });
}

// A distinct app-owned source record keeps the original photographed table's
// rights_status: unknown. A review of relationships cannot authorize the photo.
export function applyReviewedParablesRelationships(set) {
  if (set?.set_id !== "parables-of-jesus" || set.status !== "needs_review" ||
      !Array.isArray(set.groups) || !Array.isArray(set.sources) ||
      set.sources.some(source => source.source_id === LOCAL_REVIEW_SOURCE_ID)) {
    return set;
  }
  const groups = set.groups.map(group => {
    const candidate = Object.hasOwn(REVIEWED_RELATIONSHIPS, group.group_id) && REVIEWED_RELATIONSHIPS[group.group_id];
    if (!candidate || group.review?.status !== "needs_review" || group.category !== (candidate.category || "parable") ||
        group.members?.length !== candidate.members.length ||
        !candidate.members.every((member, index) => matchesPassage(group.members[index], member))) return group;
    return {
      ...group,
      review: {
        status: group.category === "teaching_context" ? "needs_review" : "reviewed",
        source_id: candidate.source_id, note: candidate.note,
        ...(candidate.comparison_editions && { comparison_editions: [...candidate.comparison_editions] }),
      },
    };
  });
  return {
    ...set,
    // Do not mutate the pinned 25-group source projection or its original rights.
    sources: [...set.sources, {
      source_id: "treasure-and-pearl-readings", title: "Two individual readings in Matthew 13",
      kind: "project_review", rights_status: "project_authored",
      note: "Passage descriptions based on packaged BSB Matthew 13:44 and 13:45–46.",
    }, {
      source_id: "purpose-teaching-context", title: "Purpose of Parables teaching context in the packaged BSB",
      kind: "project_review", rights_status: "project_authored",
      note: "Individual passage descriptions for Matthew 13:10–17, Mark 4:10–12 and Luke 8:9–10. Parallel relationships remain unreviewed.",
    }, {
      source_id: LOCAL_REVIEW_SOURCE_ID,
      title: "App-local BSB Gospel passage relationship review, 2026-10-30",
      kind: "project_review",
      rights_status: "project_authored",
      note: "Passage-level classification supported by exact bundled BSB Matthew/Mark/Luke; see docs/study-sets/PARALLEL_REVIEW.md. This separate source does not change unknown original-photo rights.",
    }, {
      source_id: LOST_SHEEP_SOURCE_ID, title: "Lost Sheep review across ten packaged editions",
      kind: "project_review", rights_status: "project_authored",
      note: "The exact Matthew and Luke ranges and edition availability are documented in docs/study-sets/PARALLEL_REVIEW.md.",
    }, {
      source_id: RELATED_SOURCE_ID, title: "Related Gospel parables in the packaged BSB",
      kind: "project_review", rights_status: "project_authored",
      note: "The review records the distinct narratives in Weeds, Wedding Feast and Talents. Each passage opens individually.",
    }],
    groups,
  };
}
