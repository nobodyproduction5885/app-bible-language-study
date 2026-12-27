import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { serializeTheoryWorkingSet, rehydrateTheoryWorkingSet } from "../app/src/theory-persistence.js";
import { createTheoryWorkingSet, applyTheoryCommand, replayTheoryCommands, projectTheoryProof,
  validateTheoryWorkingSet } from "../app/src/theory-working-set.js";
import { validateTheoryRecord, CITATION_ROLES } from "../app/src/theory-citations.js";
import { createJohn10ContextFixture } from "../app/src/biblical-context/john10-fixture.js";
import { createVerseRangeTarget, createVerseTarget, createTextSpanTarget } from "../app/src/semantic-targets.js";

const john = JSON.parse(readFileSync(new URL("../app/data/verses/bsb/john.json", import.meta.url), "utf8"));
const bundle = createJohn10ContextFixture(john);
const lab = { profile: "lab" };
const dependencies = { ...lab, context_bundles: [bundle] };
const clone = (value) => JSON.parse(JSON.stringify(value));
const command = (name, type, payload = {}) => ({ id: "command:persistence:" + name, type, ...payload });
const create = (id) => command("create:" + id, "create_theory", {
  topic: { id: "topic:persistence", question: "How should the passage be understood?" },
  theory_id: "theory:" + id, statement: "Position " + id,
});
const select = (id) => command("select:" + id, "set_active_theory", { theory_id: "theory:" + id });
const source = { translation_id: "bsb", edition_id: "bsb", source_id: "translation:bsb", version: "historical-edition-v1" };
const target = createVerseRangeTarget("john:10:27", 29, "bsb");
const group = createVerseRangeTarget("john:10:22", 30, "bsb");
const quote = [27, 28, 29].map((verse) => john.chapters["10"][verse]).join("\n");
const add = (name, extra = {}) => command("add:" + name, "add_citation", { citation_id: "citation:" + name,
  target, quoted_snapshot: quote, source_edition: source, evidence_group_scope: group, context_ref: bundle.id, ...extra });
const role = (name, value) => command("change:" + name + ":" + value, "change_citation_role", { citation_id: "citation:" + name, role: value });
const undo = (id) => command("undo:" + id, "undo_citation_mutation");
const base = () => replayTheoryCommands(createTheoryWorkingSet(lab), [create("a"), create("b"), select("a")], lab);
const run = (state, commands, options = dependencies) => replayTheoryCommands(state, commands, options);
const envelope = (state) => serializeTheoryWorkingSet(state, lab);
const reload = (state) => rehydrateTheoryWorkingSet(clone(envelope(state)), lab);
const stored = () => envelope(run(base(), [add("one")]));
function corrupt(change) { const value = clone(stored()); change(value); return value; }

export function runTheoryPersistenceTests() {
  let passed = 0;
  function check(name, fn) { try { fn(); passed += 1; } catch (error) { error.message = name + ": " + error.message; throw error; } }
  check("empty and fixture working sets round-trip exactly into frozen factory state", () => {
    for (const state of [createTheoryWorkingSet(lab), base()]) {
      const restored = reload(state);
      assert.deepEqual(restored, state);
      assert.notEqual(restored, state);
      assert.equal(validateTheoryWorkingSet(restored, lab), true);
      assert.ok(Object.isFrozen(restored) && Object.isFrozen(restored.command_log));
      for (const [key, type] of [["topics", "topic"], ["theories", "theory"], ["theory_versions", "theory_version"]])
        restored[key].forEach((item) => assert.equal(validateTheoryRecord(item, type), true));
    }
  });
  check("exact envelope has no transient collecting or portable-data wrapper", () => {
    const value = stored();
    assert.deepEqual(Object.keys(value).sort(), ["kind", "profile", "version", "working_set"]);
    assert.equal(value.kind, "bibleapp:lab-theory-state");
    assert.equal(value.version, 1);
    assert.equal(value.profile, "lab");
    assert.equal("collecting" in value.working_set, false);
    assert.ok(Object.isFrozen(value) && Object.isFrozen(value.working_set.citations[0].context));
  });
  check("all seven citation roles and optional claims survive across revision history", () => {
    let state = base();
    state = run(state, [add("one", { claim: { id: "claim:old", statement: "Exact old-version claim" }, note: "Reader note" })]);
    const oldId = state.citations[0].theory_version_id;
    for (const value of CITATION_ROLES) {
      state = run(state, [role("one", value)]);
      const restored = reload(state);
      assert.deepEqual(restored, state);
      assert.equal(restored.citations[0].role, value);
      assert.equal(validateTheoryRecord(restored.claims[0], "claim"), true);
      assert.equal(validateTheoryRecord(restored.citations[0].evidence_group, "evidence_group"), true);
    }
    state = run(state, [command("revise:a", "revise_theory", { theory_id: "theory:a", statement: "Revised exact wording" })]);
    const restored = reload(state);
    assert.equal(restored.citations[0].theory_version_id, oldId);
    assert.equal(projectTheoryProof(restored, oldId, lab).assessments.length, 1);
    assert.deepEqual(restored, state);
  });
  check("role history current citation shares reconstructed references and undo survives reload", () => {
    const state = run(base(), [add("one"), role("one", "qualifies")]);
    const restored = reload(state);
    assert.equal(restored.citation_history[0].after, restored.citation_history[1].before);
    assert.equal(restored.citation_history[1].after, restored.citations[0]);
    const undone = run(restored, [undo("role")], lab);
    assert.equal(undone.citations[0], restored.citation_history[0].after);
    assert.equal(undone.citations[0].role, "supports");
    assert.deepEqual(reload(undone), undone);
  });
  check("removed citation and append-only undo history survive without current citations", () => {
    const removed = run(base(), [add("one"), command("remove:one", "remove_citation", { citation_id: "citation:one" })]);
    const restored = reload(removed);
    assert.deepEqual(restored.citations, []);
    assert.equal(restored.citation_history[0].after, restored.citation_history[1].before);
    const undone = run(restored, [undo("remove")], lab);
    assert.equal(undone.citations[0], restored.citation_history[1].before);
    assert.equal(reload(undone).citations[0].role, "supports");
    const emptyAgain = run(reload(undone), [undo("add")], lab);
    assert.equal(emptyAgain.citations.length, 0);
    assert.deepEqual(reload(emptyAgain), emptyAgain);
  });
  check("pins recency active role and active exact version survive", () => {
    const state = run(base(), [command("pin:b", "set_theory_pinned", { theory_id: "theory:b", pinned: true }),
      select("b"), command("active:role", "set_active_role", { role: "challenges" }), add("one")]);
    assert.deepEqual(reload(state), state);
  });
  check("historical context/provenance retained without resolving current fixture", () => {
    const historical = clone(bundle);
    historical.sources.forEach((entry) => { entry.version = "old-reviewed-source-version"; });
    const state = run(base(), [add("one")], { ...lab, context_bundles: [historical] });
    const restored = reload(state);
    assert.deepEqual(restored.citations[0].context, state.citations[0].context);
    assert.equal(restored.citations[0].context.frames[0].provenance[0].source_version, "old-reviewed-source-version");
    assert.equal(restored.citations[0].source_edition.version, "historical-edition-v1");
    assert.notEqual(bundle.sources[0].version, "old-reviewed-source-version");
  });
  check("missing context and exact selected text are retained", () => {
    const verse = createVerseTarget("john:10:28", "bsb");
    const text = john.chapters["10"][28];
    const selected = createTextSpanTarget(verse, { char_start: 0, char_end: 5, text_snapshot: text.slice(0, 5),
      canonical_extension: { retained: true } });
    const state = run(base(), [add("span", { target: selected, quoted_snapshot: text.slice(0, 5), evidence_group_scope: verse, context_ref: null })], lab);
    const restored = reload(state);
    assert.deepEqual(restored, state);
    assert.equal(restored.citations[0].context.status, "incomplete");
    assert.equal(restored.citations[0].context.queries[0].reason, "not_supplied");
  });
  check("identical replay stays same state and duplicate history remains exact after reload", () => {
    const first = add("one");
    const state = run(base(), [first, add("duplicate", { role: "challenges" })]);
    const restored = reload(state);
    assert.equal(applyTheoryCommand(restored, first, lab), restored);
    assert.equal(restored.command_log.at(-1).outcome, "duplicate_citation");
    assert.deepEqual(restored, state);
  });
  check("non-Lab profile rejects before reading an envelope accessor", () => {
    let read = false;
    const unsafe = Object.defineProperty({}, "kind", { get() { read = true; throw new Error("read"); }, enumerable: true });
    for (const profile of ["stable", "Lab", null]) assert.throws(() => rehydrateTheoryWorkingSet(unsafe, { profile }), /Lab/);
    assert.equal(read, false);
    assert.throws(() => serializeTheoryWorkingSet(base(), { profile: "stable" }), /Lab/);
  });
  check("foreign future unknown missing and transient fields are rejected", () => {
    for (const change of [
      (v) => { v.kind = "bibleapp:user-data"; }, (v) => { v.version = 2; }, (v) => { v.profile = "stable"; },
      (v) => { v.extra = true; }, (v) => { delete v.working_set.claims; }, (v) => { v.working_set.collecting = true; },
      (v) => { v.working_set.schema_version = 2; }, (v) => { v.working_set.current_versions[0].extra = true; },
    ]) assert.throws(() => rehydrateTheoryWorkingSet(corrupt(change), lab), TypeError);
  });
  check("plain-data boundary rejects accessors without invocation sparse arrays symbols and cycles", () => {
    let read = false;
    const accessor = clone(stored());
    Object.defineProperty(accessor, "version", { get() { read = true; return 1; }, enumerable: true });
    assert.throws(() => rehydrateTheoryWorkingSet(accessor, lab), TypeError);
    assert.equal(read, false);
    const sparse = clone(stored()); delete sparse.working_set.citations[0];
    const symbol = clone(stored()); symbol[Symbol("hidden")] = true;
    const cyclic = clone(stored()); cyclic.working_set.self = cyclic;
    for (const value of [sparse, symbol, cyclic]) assert.throws(() => rehydrateTheoryWorkingSet(value, lab), TypeError);
  });
  check("canonical target and exact version identity corruption fail closed", () => {
    for (const change of [
      (v) => { v.working_set.theory_versions[0].statement += " changed"; },
      (v) => { v.working_set.citations[0].target.target_id = "target:verse:bsb:new:john:10:30"; },
      (v) => { v.working_set.citations[0].source_edition.edition_id = "kjv"; },
      (v) => { v.working_set.citations[0].evidence_group.independence = "independent"; },
    ]) assert.throws(() => rehydrateTheoryWorkingSet(corrupt(change), lab), TypeError);
  });
  check("historical context rejects malformed completeness provenance query coverage and authority leaks", () => {
    for (const edit of [
      (c) => { c.status = "verified"; }, (c) => { c.queries.pop(); }, (c) => { c.frames[0].provenance[0].source_version = null; },
      (c) => { c.frames[0].basis = "interpretive"; }, (c) => { c.frames[0].confidence = 0.99; },
      (c) => { c.queries[0].target_id = "target:verse:bsb:wrong:john:10:27"; },
    ]) assert.throws(() => rehydrateTheoryWorkingSet(corrupt((v) => edit(v.working_set.citations[0].context)), lab), TypeError);
  });
  check("whole journal rejects malformed noncitation payloads and inconsistent outcomes or state", () => {
    for (const change of [
      (v) => { v.working_set.command_log[0].command.statement = 42; },
      (v) => { v.working_set.command_log[0].command.topic = { id: "topic:persistence", question: "Changed question" }; },
      (v) => { v.working_set.command_log[2].command.theory_id = "theory:b"; },
      (v) => { v.working_set.active_role = "parallel"; },
      (v) => { v.working_set.pinned_theory_ids.push("theory:b"); },
      (v) => { v.working_set.command_log[0].result_id = "theory:b"; },
    ]) assert.throws(() => rehydrateTheoryWorkingSet(corrupt(change), lab), TypeError);
  });
  check("history corruption cannot fabricate before after or undo targets", () => {
    const state = run(base(), [add("one"), role("one", "qualifies"), undo("role")]);
    for (const change of [
      (v) => { v.working_set.citation_history[1].before.quoted_snapshot = "different evidence"; },
      (v) => { v.working_set.citation_history[2].undo_of = "command:persistence:add:one"; },
      (v) => { v.working_set.citation_history.splice(1, 1); },
      (v) => { v.working_set.command_log.at(-1).outcome = "nothing_to_undo"; },
    ]) { const value = clone(envelope(state)); change(value); assert.throws(() => rehydrateTheoryWorkingSet(value, lab), TypeError); }
  });
  return { passed, failed: 0 };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(runTheoryPersistenceTests());
