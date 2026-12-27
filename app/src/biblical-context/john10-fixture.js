import {
  createBookTarget, createChapterTarget, createVerseTarget, createVerseRangeTarget, createTextSpanTarget,
} from "../semantic-targets.js";
import { biblicalPersonId, validateBiblicalContextBundle } from "../biblical-context.js";

export const JOHN10_FIXTURE_ID = "context-bundle:bsb-john10-22-30:v1";
const textSource = "source:bundled-bsb-john10";
const metadataSource = "source:project-john10-context-v1";
const entityId = (name) => name.startsWith("person:") ? biblicalPersonId(name.slice(7)) : "entity:" + name;
const frameId = (name) => "context:john10:" + name;
const verse = (number) => createVerseTarget("john:10:" + number, "bsb");
const range = (first, last) => createVerseRangeTarget("john:10:" + first, last, "bsb");

// This is the owner's bounded, project-maintained scenario, not a generated entity corpus.
// Callers supply existing bundled BSB John data; this module never loads data or user state.
export function createJohn10ContextFixture(john) {
  if (john?.book?.id !== "john" || john?.translation?.id !== "bsb") {
    throw new TypeError("The John 10 fixture requires bundled BSB John text.");
  }
  const texts = john.chapters?.["10"];
  for (let number = 22; number <= 30; number += 1) {
    if (typeof texts?.[number] !== "string" || !texts[number].trim()) {
      throw new TypeError("Missing BSB John 10:" + number);
    }
  }
  function span(number, wording, occurrence) {
    const positions = [];
    let start = texts[number].indexOf(wording);
    while (start >= 0) {
      positions.push(start);
      start = texts[number].indexOf(wording, start + 1);
    }
    if ((!Number.isInteger(occurrence) && positions.length !== 1) ||
        (occurrence !== undefined && (!Number.isInteger(occurrence) || occurrence < 0)) ||
        positions[occurrence ?? 0] === undefined) {
      throw new TypeError("Fixture wording missing or ambiguous at John 10:" + number);
    }
    start = positions[occurrence ?? 0];
    return createTextSpanTarget(verse(number), {
      char_start: start, char_end: start + wording.length, text_snapshot: wording,
    });
  }
  function evidence(target, basis = "explicit", note = "Selected BSB wording in this passage.") {
    return {
      basis, review_status: "project_reviewed", confidence: basis === "explicit" ? 1 : null,
      uncertainty: basis === "explicit" ? null : { reason: note, competing_group: null },
      provenance: [
        { source_id: textSource, target, note: "Passage evidence; not a claim of full-canon coverage." },
        { source_id: metadataSource, note },
      ],
    };
  }
  function frame(name, scope, parent, kind) {
    return { id: frameId(name), record_type: "context_frame", frame_kind: kind, scope,
      parent_id: parent ? frameId(parent) : null,
      ...evidence(range(22, 30), "inferred_from_passage", "Project-scoped frame; book identity does not identify a narrator.") };
  }
  function entity(name, type, label, target, identityScope = null, basis = "explicit") {
    return { id: entityId(name), record_type: "entity", entity_type: type, label,
      identity_scope: identityScope, ...evidence(target, basis, "Project identity for the attested wording, not an exhaustive identification.") };
  }
  function mention(name, entity, number, wording, owner, occurrence) {
    const scope = span(number, wording, occurrence);
    return { id: "mention:john10:" + name, record_type: "entity_mention",
      entity_id: entityId(entity), frame_id: frameId(owner), scope, wording, ...evidence(scope) };
  }
  function role(name, entity, roleName, scope, owner, proof, basis = "explicit", overrides = []) {
    return { id: "role:john10:" + name, record_type: "context_role_assertion",
      entity_id: entityId(entity), role: roleName, scope, frame_id: frameId(owner), overrides,
      ...evidence(proof, basis, basis === "explicit" ? "Role stated in the selected passage." :
        "Project-reviewed continuity within this passage; not a permanent group role or narrator identity.") };
  }
  function relation(name, subject, predicate, object, number, wording, owner, kind = "reported_speech", attributedTo = "person:jesus") {
    const proof = span(number, wording);
    return { id: "relation:john10:" + name, record_type: "entity_relation",
      subject_id: entityId(subject), predicate, object_id: entityId(object),
      scope: verse(number), frame_id: frameId(owner), statement_kind: kind,
      attributed_to_id: kind === "narrative" ? null : entityId(attributedTo), ...evidence(proof) };
  }
  const bundle = {
    id: JOHN10_FIXTURE_ID, schema_version: 1, authority: "project_maintained_fixture",
    sources: [
      { id: textSource, record_type: "source_reference", source_kind: "bundled_translation",
        title: "Bundled Berean Study Bible, John 10:22–30", locator: "app/data/verses/bsb/john.json",
        version: "repository-bsb-john10-fixture-v1", rights_reference: "app/data/source-manifest.json; NOTICE.md" },
      { id: metadataSource, record_type: "source_reference", source_kind: "project_metadata",
        title: "Project-maintained John 10 Phase 1 context metadata",
        locator: "app/src/biblical-context/john10-fixture.js", version: "1",
        rights_reference: "LICENSE; docs/DATA_MODEL.md" },
    ],
    references: Array.from({ length: 9 }, (_, index) => ({
      target: verse(index + 22), text: texts[index + 22], source_id: textSource, source_tokens: [],
    })),
    entities: [
      entity("person:jesus", "person", "Jesus", span(23, "Jesus")),
      entity("group:john10-questioners", "group", "Immediate questioners in John 10", span(24, "the Jews"), range(24, 30), "inferred_from_passage"),
      entity("place:jerusalem", "place", "Jerusalem", span(22, "Jerusalem")),
      entity("place:john10-temple-courts", "architectural_place", "Temple complex / courts", span(23, "temple courts"), range(22, 30)),
      entity("place:solomons-colonnade", "architectural_place", "Solomon’s Colonnade", span(23, "Solomon’s Colonnade")),
      entity("observance:dedication", "observance", "Feast of Dedication", span(22, "Feast of Dedication")),
      entity("season:winter", "season", "Winter", span(22, "winter")),
      entity("title:christ", "title", "Christ", span(24, "the Christ")),
      entity("referent:john10-my-sheep", "referent", "“My sheep” (passage wording)", span(27, "My sheep"), range(26, 29)),
      entity("referent:john10-father", "referent", "The Father in Jesus’ discourse", span(29, "My Father", 0), range(25, 30)),
      entity("idea:john10-sheep-reading", "idea", "Proposed metaphorical referent of the sheep wording", verse(27), verse(27), "inferred_from_passage"),
    ],
    frames: [
      frame("book", createBookTarget("john", "bsb"), null, "book"),
      frame("chapter", createChapterTarget("john", 10, "bsb"), "book", "chapter"),
      frame("scene", range(22, 30), "chapter", "scene"),
      frame("walking", verse(23), "scene", "verse"),
      frame("question", verse(24), "scene", "speech"),
      frame("reply", range(25, 30), "scene", "speech"),
    ],
    aliases: [
      { id: "alias:john10:questioners-bsb", record_type: "entity_alias",
        entity_id: entityId("group:john10-questioners"), wording: "the Jews", translation_id: "bsb",
        alias_kind: "selected_translation_wording", scope: verse(24), frame_id: frameId("question"),
        ...evidence(span(24, "the Jews")) },
      { id: "alias:john10:sheep-bsb", record_type: "entity_alias",
        entity_id: entityId("referent:john10-my-sheep"), wording: "My sheep", translation_id: "bsb",
        alias_kind: "selected_translation_wording", scope: range(26, 29), frame_id: frameId("reply"),
        ...evidence(span(27, "My sheep")) },
    ],
    mentions: [
      mention("dedication", "observance:dedication", 22, "Feast of Dedication", "scene"),
      mention("winter", "season:winter", 22, "winter", "scene"),
      mention("jerusalem", "place:jerusalem", 22, "Jerusalem", "scene"),
      mention("jesus-walking", "person:jesus", 23, "Jesus", "walking"),
      mention("temple-courts", "place:john10-temple-courts", 23, "temple courts", "walking"),
      mention("colonnade", "place:solomons-colonnade", 23, "Solomon’s Colonnade", "walking"),
      mention("questioners", "group:john10-questioners", 24, "the Jews", "question"),
      mention("christ", "title:christ", 24, "the Christ", "question"),
      mention("jesus-replied", "person:jesus", 25, "Jesus", "reply"),
      mention("my-sheep-exclusion", "referent:john10-my-sheep", 26, "My sheep", "reply"),
      mention("my-sheep-description", "referent:john10-my-sheep", 27, "My sheep", "reply"),
      mention("father-giving", "referent:john10-father", 29, "My Father", "reply", 0),
      mention("father-hand", "referent:john10-father", 29, "My Father", "reply", 1),
    ],
    roles: [
      role("scene-location", "place:jerusalem", "location", range(22, 30), "scene", span(22, "in Jerusalem")),
      role("event", "observance:dedication", "event", range(22, 30), "scene", span(22, "Feast of Dedication")),
      role("season", "season:winter", "time", range(22, 30), "scene", span(22, "It was winter")),
      role("participant", "person:jesus", "participant", range(22, 30), "scene", verse(23), "inferred_from_passage"),
      role("walking-location", "place:solomons-colonnade", "location", verse(23), "walking",
        span(23, "in the temple courts in Solomon’s Colonnade"), "explicit", ["role:john10:scene-location"]),
      role("question-speaker", "group:john10-questioners", "speaker", verse(24), "question", span(24, "the Jews gathered around Him and demanded")),
      role("question-audience", "person:jesus", "audience", verse(24), "question", verse(24), "inferred_from_passage"),
      role("reply-speaker", "person:jesus", "speaker", range(25, 30), "reply", span(25, "Jesus replied")),
      role("reply-audience", "group:john10-questioners", "audience", range(25, 30), "reply", verse(24), "inferred_from_passage"),
    ],
    relations: [
      { id: "relation:john10:jerusalem-contains-temple", record_type: "entity_relation",
        subject_id: entityId("place:jerusalem"), predicate: "contains", object_id: entityId("place:john10-temple-courts"),
        scope: range(22, 30), frame_id: frameId("scene"), statement_kind: "narrative", attributed_to_id: null,
        ...evidence(range(22, 23), "inferred_from_passage", "Project-reviewed place containment from the connected setting in verses 22–23; no coordinates or historical boundary claim.") },
      { id: "relation:john10:temple-contains-colonnade", record_type: "entity_relation",
        subject_id: entityId("place:john10-temple-courts"), predicate: "contains", object_id: entityId("place:solomons-colonnade"),
        scope: range(22, 30), frame_id: frameId("scene"), statement_kind: "narrative", attributed_to_id: null,
        ...evidence(verse(23), "inferred_from_passage", "Project-reviewed nesting of the temple courts and named colonnade from verse 23; not an external gazetteer.") },
      relation("christ-question", "person:jesus", "asked_whether_is", "title:christ", 24,
        "If You are the Christ, tell us plainly.", "question", "question", "group:john10-questioners"),
      relation("not-my-sheep", "group:john10-questioners", "distinguished_from", "referent:john10-my-sheep", 26,
        "you are not My sheep", "reply"),
      relation("sheep-listen", "referent:john10-my-sheep", "listen_to", "person:jesus", 27,
        "My sheep listen to My voice", "reply"),
      relation("sheep-known", "referent:john10-my-sheep", "known_by", "person:jesus", 27,
        "I know them", "reply"),
      relation("sheep-follow", "referent:john10-my-sheep", "follow", "person:jesus", 27,
        "they follow Me", "reply"),
      relation("jesus-hand", "referent:john10-my-sheep", "cannot_be_snatched_from_hand_of", "person:jesus", 28,
        "No one can snatch them out of My hand.", "reply"),
      relation("father-hand", "referent:john10-my-sheep", "cannot_be_snatched_from_hand_of", "referent:john10-father", 29,
        "No one can snatch them out of My Father’s hand.", "reply"),
    ],
    interpretations: [
      { id: "interpretation:john10:sheep-referent", record_type: "interpretive_association",
        subject_id: entityId("referent:john10-my-sheep"), proposed_referent_id: entityId("idea:john10-sheep-reading"),
        statement: "A proposed metaphorical reading relates “My sheep” to people who listen to and follow Jesus; the literal wording remains separately anchored.",
        attributed_to_source_id: metadataSource, scope: verse(27), frame_id: frameId("reply"),
        ...evidence(verse(27), "interpretive", "Project-attributed reading only; it does not settle the referent or identify a permanent universal group.") },
    ],
  };
  validateBiblicalContextBundle(bundle);
  return bundle;
}
