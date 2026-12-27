#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { UI_ACTION_CONTRACTS, DETAIL_VIEW_IDS } from "../app/src/ui-contracts.js";
import { createVerseTarget } from "../app/src/semantic-targets.js";
import { controlOwnership } from "../app/src/feature-ui.js";
import { createPassageWriteup, formatPassageWriteup } from "../app/src/passage-writeups.js";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const app = read("app/app.js"), markup = read("app/index.html");
const view = read("app/src/views/passage-writeups-view.js");
const css = read("app/styles-study.css");
const nativeFixture = read("app/tools/desktop-writeups-acceptance.mjs");
assert.doesNotMatch(nativeFixture, /select\[aria-label="Scripture placement /,
  "Retained native fixture must use current queue actions, never retired placement dropdowns.");
assert.match(nativeFixture, /await button\(client,"Add passage"\)/);
assert.match(nativeFixture, /button\[aria-label="Quote John 1:1 \[BSB\] above writing"\]/);
assert.match(nativeFixture, /button\[aria-label="Quote Romans 8:28–30 \[BSB\] below writing"\]/);
assert.equal(UI_ACTION_CONTRACTS.writeups.viewId, DETAIL_VIEW_IDS.writeups);
assert.equal(UI_ACTION_CONTRACTS.writeups.featureId, "writeups");
assert.equal(controlOwnership().showWriteups, "writeups", "Write-ups toolbar belongs to the shared Study writing workflow.");
assert.equal(controlOwnership().showMyData, "my-data", "Portable backup/recovery retains its own control owner.");
assert.match(markup, /id="showWriteups"[^>]*data-ui-action="writeups"/);
assert.match(app, /value: "writeups", control: els\.showWriteups, run: \(\) => detailViews\.showPassageWriteups\(\)/);
assert.match(app, /destination\.control\?\.addEventListener\("click", clearStudyContextAndCall\(destination\.run\)\)/,
  "Write-ups and the stable destination chooser must reuse the same existing Study dispatcher.");
assert.match(view, /stores\.js/, "Reuse the one stateful store module instance.");
assert.match(view, /listTagCatalog\(state\)/,
  "Draft note tags must read the existing shared catalog.");
assert.doesNotMatch(view, /\b(?:setTagAssertion|setVerseTag)\s*\(/,
  "Picking a note tag must not assert a Study Mark on Scripture.");
assert.doesNotMatch(view, /tags\.value\.split|(?:chapter|start|end)\.type\s*=\s*["']number["']/,
  "The ordinary note workflow must not require typed tag IDs or reference numbers.");
assert.match(view, /focusTarget = body/,
  "New and replaced editors place focus on the personal note body.");
assert.match(view, /resolveScripturePassage\(target\.translation_id, target\.reference\)/);
assert.match(view, /if \(!saved && isNew\) \{[\s\S]*?const selected = currentPassageTarget\(ctx\.state\);[\s\S]*?attachInitiallySelectedVerse = \(\) => \{/,
  "New write-ups may default only to an explicitly committed, loaded Reader selection.");
assert.match(view, /currentPassageTarget\(ctx\.state\)\?\.target_id === selected\.target_id/,
  "Automatic attachment must reject stale Reader selections.");
assert.match(view, /addVerifiedTarget\(selected, "initial"\)/,
  "Default verse must use the existing exact source verification path.");
assert.match(view, /origin !== "initial" && origin !== "row" &&\s*origin !== "crossref-source"\) restoreCaret\(\)/,
  "Automatic attachment, Reader-row verification, and cross-reference actions must not steal writing or checkbox focus.");
assert.match(view, /if \(!keyboard\) restoreCaret\(\)/,
  "Pointer row toggles restore the writer immediately; keyboard toggles retain checkbox focus.");
assert.match(view, /origin === "initial" &&/,
  "Async default attachment must recheck the current committed Reader selection identity.");
assert.match(view, /verified\?\.status !== "available"/);
assert.match(view, /const chooseSummary = element\("summary", "", "Add another passage"\)/,
  "Alternate passage entry is the only visible secondary attachment path.");
assert.match(view, /const add = button\("Add passage"/,
  "Fallback provides one clear Add passage action for a single verse or range.");
assert.match(view, /!chooser\.open && pending === "reference" && pendingReferenceOrigin === "chooser"/,
  "Closing the fallback cancels only its own pending verification, leaving Reader row checks independent.");
assert.match(view, /origin === "chooser" && !chooser\.open/,
  "A closed picker cannot accept a late exact-source result.");
assert.match(view, /createVerseRangeTarget\(input\) : createVerseTarget\(input\)/,
  "Single-verse and inclusive range selection continue using canonical verified targets.");
assert.doesNotMatch(view, /multiVersePicker|multiVerseChoices|addVerifiedBatch|addMultiple/,
  "Do not restore the redundant nested chapter-chip batch picker.");
assert.doesNotMatch(view, /const current = button\("Add current verse"/,
  "Reader row selection replaces the redundant current-verse button.");
assert.match(view, /deletePassageWriteup\(/);
assert.match(view, /commitPassageWriteupDraft\(ctx\.state, writeupId,[\s\S]*expected_revision: draft\.revision/,
  "Explicit Save atomically commits the exact persisted draft revision.");
assert.match(view, /savePassageWriteupDraft\(ctx\.state, next/);
assert.match(view, /registerPassageWriteupDraftEditor/);
assert.match(view, /const recoverySummary = element\("summary", "", "Draft tools \(optional\)"\)/,
  "Healthy Write-ups must label safety controls as optional.");
assert.match(view, /recoverySummary.textContent = storageFailed \|\| conflict/,
  "A real save failure or revision conflict must change the disclosure into an attention state.");
assert.match(view, /saveFailure = true;/,
  "Failed explicit Save must show the same honest attention state without claiming a Saved commit.");
assert.match(view, /retryDraft.hidden = !storageFailed/,
  "Retry remains invisible during healthy editing.");
assert.match(view, /discardUnconfirmed.hidden = !storageFailed/,
  "Destructive unconfirmed-edit recovery must appear only after a draft storage failure.");
assert.match(view, /compareSaved.hidden = !\(saved \|\| baseSaved \|\| conflict\)/,
  "New notes cannot offer a meaningless Saved-version comparison.");
assert.match(view, /ctx\.ensureReaderDataset\("crossrefs"\)/,
  "Write-ups reuses the existing Reader cross-reference dataset authority.");
assert.match(view, /ctx\.canUseCapability\?\.\("crossrefs"\)/,
  "Cross-reference suggestions honor disabled or unavailable packs.");
assert.match(view, /sourceForCrossrefs\(\)/);
assert.match(view, /crossrefRowSource = \{ target, route: window\.location\.hash/,
  "The intercepted Reader-row toggle must explicitly update cross-reference context.");
assert.match(view, /currentPassageTarget\(ctx\.state\)/,
  "Cross-reference suggestions are based on a real Reader verse, never a guessed chapter entry.");
assert.match(view, /extractScriptureReferences\(sourceLabel, ctx\.state\.manifest\?\.books \|\| \[\]\)/,
  "Cross-reference labels must resolve through the canonical book parser.");
assert.match(view, /parsed\.book_id !== item\.book_id/,
  "Displayed cross-reference book and stored book coordinates must match.");
assert.match(view, /parsed\.verse_start !== first \|\| parsed\.verse_end !== last/,
  "Partially mapped or compound reference labels cannot silently attach a fragment.");
assert.match(view, /crossrefRetry\.hidden = loaded\?\.status !== "error"/,
  "A transient data-load error must expose Retry; permanent unavailability must not.");
assert.match(view, /activeWriteupReaderSelection\(\) === rowEditor/,
  "Async suggestions must only act for the same visibly active Write-ups editor.");
assert.match(view, /const add = button\("\+ Add under " \+ sourceLabel/,
  "Cross-reference suggestions must offer one unambiguous add-under-parent action.");
assert.match(view, /const heading = element\("strong", "passage-writeup-crossref-label", label\)/,
  "The suggested Scripture label is not a navigation button.");
assert.doesNotMatch(view, /button\("Quote above", \(\) => selectCrossref/,
  "Suggestions may not mix nested children with the quotation placement workflow.");

assert.match(view, /resolveScripturePassage\(target\.translation_id, target\.reference\)/,
  "Preview and attachment retain exact selected-edition source verification.");
assert.match(view, /\["crossrefs", "crossref-source"\]\.includes\(origin\) && !crossrefIsCurrent\(\)/,
  "Pending source attachments must reject changed Reader or Study intent.");
assert.match(view, /linkWriteupCrossReference\(nextReferences, crossrefLinks, anchorId,/,
  "Cross references must link verified children to an explicit source, not a quote queue.");
assert.match(view, /renderLinkedChildren\(targetId\)/,
  "A supporting source must render its linked children directly beneath it.");
assert.match(view, /renderLinkedChildren\(block\.target_id\)/,
  "A quoted parent must retain its nested children beneath that parent.");
assert.match(view, /crossrefMetadataActive = true/,
  "The final unlink must remain explicitly durable, not resurrect from a prior draft.");
assert.match(view, /const linked = linkedCrossReferenceTargets\(note\.cross_reference_links \|\| \[\]\)/,
  "Saved note summaries show source verses, not a misleading flat list of children.");
assert.match(view, /details\.open = !collapsedCrossrefGroups\.has\(parentId\)/,
  "Cross-reference child disclosure state survives editor rerenders.");
assert.match(css, /\.passage-writeup-linked-actions \.passage-writeup-queue-button\s*\{[^}]*min-width:\s*44px;/s,
  "Nested move and remove controls preserve minimum 44px activation targets.");
assert.match(css, /@container study-workspace \(max-width: 420px\)[\s\S]*?\.passage-writeup-linked-child/,
  "Nested children must reflow to one column based on actual Study pane width.");
assert.match(view, /stepWriteupCrossReference\(crossrefLinks, anchorId, childId, direction\)/,
  "Child up/down actions must reorder only siblings of the same parent.");
assert.match(view, /const crossrefPageSize = 10/,
  "The cross-reference suggestion browser loads bounded pages, not every item at once.");
assert.match(view, /choicePreview\.dataset\.status === "ready"/,
  "Secondary passage addition requires a readable preview.");
assert.match(view, /const choicePreview = element\("div", "passage-writeup-choice-preview"/,
  "Secondary picker shows Scripture before attaching.");
assert.match(view, /referenceSection\.append\(currentHint, crossrefs, chooser\)/,
  "Cross References takes priority over the existing collapsed alternate picker.");
assert.match(css, /\.passage-writeup-crossref-list[\s\S]*?max-height:[^;]+; overflow-y: auto;/,
  "The suggestion list is scrollable and height bounded.");
assert.match(css, /\.passage-writeup-crossrefs > button\[hidden\] \{ display: none; \}/,
  "Hidden cross-reference pagination and retry controls remain inaccessible.");

assert.match(view, /For a complete data backup, use My Data/,
  "Plain-text recovery copy must not claim to replace the complete My Data backup.");
assert.doesNotMatch(view, /button\("Compare saved revision"/,
  "Retire the ambiguous old recovery action name.");
assert.match(css, /\.passage-writeup-recovery > button\[hidden\]/,
  "CSS must not override hidden emergency controls with global button styles.");

assert.match(view, /projectWriteupQueues\(references, scriptureBlocks\)/,
  "Compose distinct Above, Below and citation-only queues from existing private references.");
assert.match(view, /wireQueueDrop\(above, "above"\)/,
  "Above writing is a bounded drag destination.");
assert.match(view, /wireQueueDrop\(below, "below"\)/,
  "Below writing is a bounded drag destination.");
assert.match(view, /reorderQuotation\(block\.target_id, -1\)/,
  "Quote queue must have keyboard-reachable Move earlier controls.");
assert.match(view, /stepSupportingReference\(references, scriptureBlocks, targetId, direction\)/,
  "Supporting citation order remains separate from quote block order.");
assert.doesNotMatch(view, /placement\.setAttribute\("aria-label", "Scripture placement "/,
  "The old long placement dropdown list must be replaced by grouped quote controls.");

assert.match(view, /formatWriteupWithScripture\(current, resolved/);
assert.doesNotMatch(view, /createReaderHelpButton/,
  "Write-ups reuses contextual Study-header Help without a duplicate content button.");
assert.doesNotMatch(view, /\.innerHTML\s*=/, "Do not interpolate private note text into HTML.");
assert.match(view, /count\.setAttribute\("role", "status"\)/,
  "Only the saved-result count may be announced during search filtering.");
assert.match(view, /selectedReferences\.setAttribute\("role", "list"\)/,
  "Scripture references need a semantic list.");
assert.match(view, /item\.setAttribute\("role", "listitem"\)/,
  "Each selected Scripture reference needs list-item semantics.");
assert.match(view, /remove\.setAttribute\("aria-label", "Remove passage " \+ label\)/,
  "Repeated Remove passage controls need distinct canonical-reference names.");
assert.match(css, /\.passage-writeup-reference-form/);
assert.doesNotMatch(css, /\.passage-writeup-multi-verses/,
  "Retired multi-verse disclosure rules must not remain.");
assert.match(css, /data-queue-action="remove"/,
  "Only attached verse × actions receive the scoped circular style.");
assert.match(css, /\.passage-writeups-view \.passage-writeup-queue-button\[data-queue-action="remove"\]/,
  "The circular affordance must not restyle other queue controls.");
const reference = createVerseTarget({translation_id:"bsb",book_id:"john",chapter:1,verse_start:1});
const note = createPassageWriteup({id:"writeup:ui-contract",title:"Test",body:"Private fixture",
  references:[{target:reference}],created_at:"2026-10-21T12:00:00.000Z"});
assert.match(formatPassageWriteup(note), /Personal interpretation/);
console.log(JSON.stringify({status:"PASS",scope:"Reader write-ups static/identity contracts"}));
