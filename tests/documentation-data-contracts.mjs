import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { checkDocumentationDataGuidance, dataGuides } from "../tools/documentation-data-contract.mjs";

const guidance = "Browser-profile storage and application-directory storage use bibleapp:user-data version 3. Stable and Lab do not automatically synchronize.\n";
async function fixture(run) {
  const root = await mkdtemp(path.join(tmpdir(), "bible-doc-guidance-"));
  try {
    await mkdir(path.join(root, "docs"));
    for (const file of dataGuides) await writeFile(path.join(root, file), guidance);
    await writeFile(path.join(root, "docs/README.md"), "[Reader](../README.md#reading)\n");
    await run(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}
test("all four guides explain both platforms and local portability", () => fixture(async (root) => {
  assert.deepEqual(await checkDocumentationDataGuidance(root), {
    platform_data_guidance: "PASS", guides_checked: 4, relative_links_checked: 1,
  });
}));
test("missing native guidance or obsolete browser-only authority fails", () => fixture(async (root) => {
  await writeFile(path.join(root, "README.md"), guidance.replace("application-directory storage", "storage"));
  await assert.rejects(checkDocumentationDataGuidance(root));
  await writeFile(path.join(root, "README.md"), guidance + "User-created state is browser-local and exportable.\n");
  await assert.rejects(checkDocumentationDataGuidance(root));
}));
test("missing, wrong-case and escaping links fail even on case-insensitive filesystems", () => fixture(async (root) => {
  for (const href of ["../readme.md", "MISSING.md", "../../outside.md"]) {
    await writeFile(path.join(root, "docs/README.md"), `[Link](${href})\n`);
    await assert.rejects(checkDocumentationDataGuidance(root));
  }
}));
