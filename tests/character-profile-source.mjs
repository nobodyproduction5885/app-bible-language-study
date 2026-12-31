// Fictional identities and invented wording only. This exercises the application
// contracts without making claims about an actual translation or its coverage.
import assert from "node:assert/strict";
import test from "node:test";
import { createPersonDirectory, mentionTarget } from "../app/src/biblical-context/person-profiles.js";

const ref = "john:10:23";
const person = key => ({
  id: "entity:person:" + key, label: key, kind: "named", ref, search: key,
  books: ["john"], roles: ["traveler"], tribes: [], testaments: ["new"]
});
const [a, b, c] = ["alpha", "beta", "gamma"].map(person);
const catalog = { schema: 1, authority: "biblical-context", editions: ["bsb", "kjv"], people: [a, b, c] };
const first = { from: a.id, to: b.id, type: "parent", account: "Fixture", basis: "stated", refs: [ref] };
const next = { ...first, from: b.id, to: c.id };

test("profiles retain relation direction and filter by role, book and name", () => {
  const model = createPersonDirectory(catalog, [first, next]);
  assert.deepEqual(model.search({ query: "BETA", role: "traveler", book: "john" }), [b]);
  assert.deepEqual(model.lineage(c.id, "ancestors").rows.map(row => row.id), [b.id, a.id]);
  assert.deepEqual(model.lineage(a.id, "descendants", 1).rows.map(row => row.id), [b.id]);
  const uncertain = createPersonDirectory(catalog, [{ ...first, basis: "disputed" }, next]);
  assert.deepEqual(uncertain.lineage(a.id, "descendants").rows.map(row => row.id), [b.id]);
});

test("invalid identities, duplicate edges and cycles fail closed", () => {
  assert.throws(() => createPersonDirectory({ ...catalog, people: [a, a] }, []), /duplicate/);
  assert.throws(() => createPersonDirectory(catalog, [first, first]), /Duplicate/);
  assert.throws(() => createPersonDirectory(catalog, [first, next, { ...next, from: c.id, to: a.id }]), /cycle/);
  for (const change of [{ to: a.id }, { to: "entity:person:missing" }, { refs: [] }]) {
    assert.throws(() => createPersonDirectory(catalog, [{ ...first, ...change }]), /relationship/);
  }
});

test("text targets are limited to the recorded edition and exact name", () => {
  const row = { word: "Alpha", editions: 2, ref };
  const target = (edition, text) => mentionTarget(row, edition, text, catalog.editions);
  assert.ok(target("kjv", "Sample Alpha entry").target_id);
  assert.equal(target("bsb", "Sample Alpha entry"), null);
  assert.equal(target("kjv", "Sample Alphabet entry"), null);
  assert.equal(target("unknown", "Alpha"), null);
});
