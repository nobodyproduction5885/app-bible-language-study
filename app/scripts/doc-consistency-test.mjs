import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const text = name => readFileSync(new URL(name, root), "utf8");
const scripts = JSON.parse(text("package.json")).scripts;
const docs = ["README.md", "NOTICE.md", "docs/STATUS.md", "docs/SOURCE_SEARCH_GENERATION.md"];

test("source documentation keeps the corpus boundary and local links intact", () => {
  for (const name of docs) {
    const doc = text(name);
    assert.match(doc, /corpus/i, name);
    const file = new URL(name, root);
    for (const [, ref] of doc.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|mailto:|#)/i.test(ref)) continue;
      const target = new URL(ref, file);
      assert.ok(target.href.startsWith(root.href), name);
      assert.ok(statSync(target).isFile(), name + " -> " + ref);
    }
    for (const [, task] of doc.matchAll(/\bnpm run ([a-z][\w:-]*)/g)) {
      assert.ok(Object.hasOwn(scripts, task), task);
    }
  }
  assert.ok(text(".gitignore").split(/\r?\n/).includes("/app/data/"));
  assert.match(text("NOTICE.md"), /excludes the study corpus/i);
});
