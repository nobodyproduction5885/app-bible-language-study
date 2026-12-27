#!/usr/bin/env node
// Real Edge controls over isolated browser storage; intercepted records below
// exercise unsupported bounds without changing the packaged corpus.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
// Import Playwright after argument validation; malformed CLI calls must fail without installing browser dependencies.
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { checkCitationFeedback } from "../tools/citation-feedback-geometry.mjs";
import { createVerseTarget, createVerseRangeTarget } from "../src/semantic-targets.js";

const json = name => JSON.parse(readFileSync(new URL("../data/" + name, import.meta.url), "utf8"));
const packageManifest = json("package-manifest.json");
const THEORY_A = "theory:salvation-security:a", THEORY_B = "theory:salvation-security:b";
const PICKER = ".reader-citation-picker[open]", FEEDBACK = ".reader-citation-feedback:not([hidden])";
// Edge may report CSP enforcement when parsing the deliberate hostile commentary
// fixture, even though the sanitizer strips its handlers before display.
// Never suppress unexpected CSP violations or errors from real source content.
const injectedHostileCommentary = new WeakSet();
const expectedBlockedHandlerPrefix =
  "Executing inline event handler violates the following Content Security Policy directive 'script-src 'self''.";
const action = root => root.locator("[data-scripture-citation-surface] [data-reader-citation-action]");
const state = page => page.evaluate(() => window.__studyCitations?.working);
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const settleScroll = page => page.evaluate(() => new Promise((resolve, reject) => {
  let previous = "", stable = 0; const deadline = performance.now() + 3000;
  const frame = () => {
    const current = JSON.stringify([scrollX, scrollY, document.querySelector("#detailContent").scrollTop]);
    stable = current === previous ? stable + 1 : 0; previous = current;
    if (stable >= 6) resolve(); else if (performance.now() > deadline) reject(new Error("Scroll did not settle")); else requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}));
const durable = async page => { await page.waitForFunction(() => window.__studyCitations?.persistence.status === "saved"); await settle(page); };
const last = working => working.citations.find(item => item.id === working.command_log.at(-1).result_id);
async function activate(locator, method = "pointer") {
  if (method === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else if (method === "touch") await locator.tap(); else await locator.click();
}
function commentaryFixture() {
  return { book: { id: "john" }, chapters: { 10: { 27: [{ source_id: "citation-test", source_name: "Commentary citation test fixture",
    commentary_html: '<p onclick="window.__unsafeCommentary = true">Fixture prose is not Scripture. See <a href="../../john/10-27.htm">John 10:27–29</a>; John 10:21; Matthew 5:3; John 10:30.</p><p>John 10:41–45; John 10:27–11:2; John 10:27, 29. Repeated: John 10:27–29.</p><script>window.__unsafeCommentary = true; John 1:1</script>',
  }] } } };
}
async function instrument(context, withCommentaryFixture = true) {
  await context.addInitScript(() => {
    window.__studyCitations = null; window.__theoryAccesses = [];
    document.addEventListener("reader-citations-changed", event => { window.__studyCitations = event.detail; });
    for (const method of ["get", "put", "add", "delete"]) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function(value, ...args) {
        if ((value?.name ?? value) === "theoryWorkingSet") window.__theoryAccesses.push(method);
        return original.call(this, value, ...args);
      };
    }
    for (const method of ["getItem", "setItem", "removeItem"]) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function(key, ...args) {
        if (String(key).includes("theory-working-set")) window.__theoryAccesses.push(method);
        return original.call(this, key, ...args);
      };
    }
  });
  const record = json("crossrefs/john.json");
  record.verses["10:27"] = { cross_references: [
    ...Array.from({ length: 4 }, (_, i) => ({ label: "Earlier passage " + i, book_id: "john", chapter: 10, verse_start: 22 + i })),
    { label: "Whole verse", book_id: "john", chapter: 10, verse_start: 27 },
    { label: "Supported range", book_id: "john", chapter: 10, verse_start: 27, verse_end: 29 },
    { label: "Collector verse", book_id: "john", chapter: 10, verse_start: 29 },
    { label: "Missing reviewed context", book_id: "john", chapter: 10, verse_start: 21 },
    { label: "Unsupported chapters", book_id: "john", chapter: 10, verse_start: 27, chapter_end: 11, verse_end: 29 },
    { label: "Incomplete passage", book_id: "john", chapter: 10, verse_start: 41, verse_end: 45, text: "Preview must never be captured" },
    { label: "Other book", book_id: "matthew", chapter: 5, verse_start: 3 },
  ], treasury: [] };
  await context.route("**/data/crossrefs/john.json*", route => route.fulfill({ json: record }));
  if (withCommentaryFixture) await context.route("**/data/commentaries/verses/john.json*", route => {
    injectedHostileCommentary.add(context);
    return route.fulfill({ json: commentaryFixture() });
  });
}
function health(page, url) {
  const errors = [], fixtureCspBlocks = [];
  page.on("console", message => {
    if (message.type() !== "error") return;
    const diagnostic = message.text();
    const sourceUrl = message.location().url;
    const sanitizerSource = !sourceUrl || (() => {
      try {
        const source = new URL(sourceUrl), expected = new URL("/src/sanitize-commentary.js", url);
        return source.origin === expected.origin && source.pathname === expected.pathname;
      } catch { return false; }
    })();
    if (injectedHostileCommentary.has(page.context()) && sanitizerSource
      && diagnostic.startsWith(expectedBlockedHandlerPrefix)) {
      fixtureCspBlocks.push(diagnostic);
      return;
    }
    errors.push(diagnostic);
  });
  page.on("pageerror", error => errors.push(error.message));
  page.on("requestfailed", request => errors.push(request.url() + ": " + request.failure()?.errorText));
  page.on("response", response => { if (response.url().startsWith(url) && response.status() >= 400) errors.push(response.status() + ": " + response.url()); });
  return () => {
    assert.deepEqual(errors, [], "Browser health");
    // An expected CSP block is not a code-execution error, provided the exact
    // malicious fixture was delivered. The commentary journey separately
    // asserts the handler and script are absent and window state is untouched.
    if (fixtureCspBlocks.length) assert(injectedHostileCommentary.has(page.context()),
      "Blocked handlers must originate after the deliberate commentary fixture.");
    return { expectedBlockedHandlers: fixtureCspBlocks.length };
  };
}
async function ready(page, lab = true) {
  await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 10" &&
    document.querySelector("#statusText")?.textContent.includes("data loaded") && document.querySelectorAll(".strong-token").length);
  if (lab) await durable(page);
  await page.waitForLoadState("networkidle"); await settle(page);
  assert.match(await page.title(), /Bible/);
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
}
async function hideForReader(page, method) {
  if (await page.evaluate(() => innerWidth <= 760 && document.querySelector("#detailPane").classList.contains("visible"))) {
    await activate(page.locator("#hideStudyWorkspace"), method); await settle(page);
  }
}
async function search(page, method = "pointer", query = "sheep listen") {
  await hideForReader(page, method);
  await activate(page.locator("#showSearch"), method);
  await page.locator('.search-form input[name="query"]').fill(query);
  await activate(page.locator('.search-form button[type="submit"]'), method);
  await page.locator(".search-result").first().waitFor(); await settle(page);
  return page.locator(".search-result").filter({ has: page.getByRole("button", { name: "John 10:27", exact: true }) });
}
async function references(page, method = "pointer") {
  await hideForReader(page, method);
  await activate(page.locator('.verse-row[data-verse="27"] .verse-number'), method);
  await activate(page.locator('#detailContext [data-ui-action="references"]'), method);
  await page.locator(".crossref-panel").waitFor(); await settle(page);
}
const cross = (page, label) => page.locator(".crossref-item").filter({ has: page.getByRole("button", { name: label, exact: true }) });
async function parallel(page, method = "pointer") {
  await references(page, method);
  await activate(page.locator('#detailContext [data-ui-action="translations"]'), method);
  await page.locator(".parallel-verse").first().waitFor(); await settle(page);
}
async function commentary(page, method = "pointer", wait = true) {
  await hideForReader(page, method);
  await activate(page.locator('.verse-row[data-verse="27"] .verse-number'), method);
  await activate(page.locator('#detailContext [data-ui-action="commentary"]'), method);
  if (wait) { await page.locator(".commentary-panel").waitFor(); await settle(page); }
}
const commentaryRef = (page, label) => page.locator(".commentary-scripture-entry").filter({ has: page.getByText(label, { exact: true }) });
async function expandReference(entry, method = "pointer") {
  if (!(await entry.evaluate(node => node.open))) await activate(entry.locator(":scope > summary"), method);
  await entry.page().waitForFunction(node => ["available", "unavailable"].includes(node.dataset.status), await entry.elementHandle());
}
const row = (page, id) => page.locator(".parallel-verse").filter({ has: page.locator(".parallel-verse-top").filter({ hasText: new RegExp("^" + id.toUpperCase() + " -") }) });
async function readerStudy(page, keep = false) {
  return page.evaluate(retain => {
    const detail = document.querySelector("#detailContent");
    if (retain) window.__keptStudyNodes = [...detail.childNodes];
    return { route: location.hash, translation: document.querySelector("#translationSelect").value,
      book: document.querySelector("#bookSelect").value, chapter: document.querySelector("#chapterSelect").value,
      scroll: [scrollX, scrollY, document.querySelector("#chapterContent").scrollTop, detail.scrollTop],
      width: document.documentElement.dataset.studyWorkspaceWidth, lock: document.querySelector("#detailPane").dataset.panelMode,
      back: document.querySelector("#detailBack").disabled, forward: document.querySelector("#detailForward").disabled,
      selection: getSelection().toString(),
      // Route arrival adds target-verse temporarily (1,600 ms); it is not a durable Reader context highlight.
      // Preserve every other class so citation actions cannot hide real selection/Study regressions.
      highlight: [...document.querySelectorAll(".reader-context-word, .reader-context-verse")].map(node => [
        [...node.classList].filter(name => name !== "target-verse").join(" "), node.dataset.verse, node.dataset.tokenIndex,
      ]),
      text: detail.textContent };
  }, keep);
}
async function preserved(page, before) {
  await settle(page); const after = await readerStudy(page);
  assert(after.scroll.every((value, i) => Math.abs(value - before.scroll[i]) <= 2), "Reader/Study scroll preserved: " + JSON.stringify({ before: before.scroll, after: after.scroll }));
  assert.deepEqual({ ...after, scroll: [] }, { ...before, scroll: [] }, "Reader/Study identity, selection, highlight, lock, width, history and content preserved");
  assert(await page.evaluate(() => window.__keptStudyNodes.every((node, i) => node === document.querySelector("#detailContent").childNodes[i])), "Same Study nodes");
}
function exact(citation, translation, start, end = start, role = "supports") {
  const book = json(`verses/${translation}/john.json`), pack = packageManifest.feature_packs.find(item => item.id === "translation-" + translation);
  assert.deepEqual(citation.target, start === end ? createVerseTarget(`john:10:${start}`, translation) : createVerseRangeTarget(`john:10:${start}`, end, translation));
  assert.equal(citation.quoted_snapshot, Array.from({ length: end - start + 1 }, (_, i) => book.chapters[10][start + i]).join("\n"));
  assert.deepEqual(citation.source_edition, { translation_id: translation, edition_id: translation, source_id: pack.id, version: pack.sha256 });
  assert.equal(citation.role, role);
  if (translation !== "bsb" || start < 22 || end > 30) assert.equal(citation.context.status, "incomplete");
  else assert.deepEqual(citation.context.bundle_ids, ["context-bundle:bsb-john10-22-30:v1"]);
}
async function cite(page, locator, { method = "pointer", theory = THEORY_A, collecting = false } = {}) {
  await locator.waitFor(); assert(await locator.isEnabled());
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate(node => {
    const scrollport = document.querySelector("#detailContent");
    if (scrollport.contains(node)) scrollport.scrollTop += node.getBoundingClientRect().bottom - scrollport.getBoundingClientRect().bottom + 12;
  });
  if (method === "keyboard") await locator.focus();
  await settleScroll(page);
  const before = await readerStudy(page, true);
  const phases = [{ phase: "before", scroll: before.scroll }];
  await activate(locator, method);
  phases.push({ phase: "opened", scroll: (await readerStudy(page)).scroll });
  if (!collecting) {
    const picker = page.locator(PICKER); await picker.waitFor();
    await picker.getByLabel("Search theories", { exact: true }).fill("salvation");
    phases.push({ phase: "filtered", scroll: (await readerStudy(page)).scroll });
    assert(await picker.locator(`[data-theory-id="${theory}"]`).count());
    await activate(picker.locator(`[data-theory-id="${theory}"]`), method);
  }
  await durable(page);
  try { await preserved(page, before); } catch (error) { console.error(JSON.stringify({ phases, after: (await readerStudy(page)).scroll })); throw error; }
  assert(await locator.evaluate(node => document.activeElement === node), "Cite restores exact invoker focus");
  return last(await state(page));
}
async function dismiss(page, method) {
  const control = page.locator(FEEDBACK).getByRole("button", { name: "Dismiss", exact: true });
  // Settle the existing Reader hover behavior before measuring the mutation.
  if (method === "pointer") await control.hover();
  await settle(page);
  const before = await readerStudy(page, true);
  const metrics = () => page.evaluate(() => {
    const node = document.querySelector("#detailContent");
    return { top: node.scrollTop, height: node.clientHeight, total: node.scrollHeight,
      reserve: node.style.getPropertyValue("--reader-citation-scroll-reserve"), tail: getComputedStyle(node, "::after").height,
      focus: document.activeElement?.outerHTML.slice(0, 300) };
  });
  const priorMetrics = await metrics();
  await activate(control, method);
  try { await preserved(page, before); }
  catch (error) { console.error(JSON.stringify({ priorMetrics, afterMetrics: await metrics() })); throw error; }
  assert.equal(await page.locator(FEEDBACK).count(), 0);
}
async function feedbackLoop(page, invoker, method, name, touch, theory = THEORY_A) {
  const saved = (await state(page)).citations;
  await checkCitationFeedback(page, name + "-added", { touch, screenshot: true });
  await invoker.scrollIntoViewIfNeeded(); await settleScroll(page);
  assert(await invoker.evaluate(node => {
    const action = node.getBoundingClientRect(), port = document.querySelector("#detailContent").getBoundingClientRect();
    return action.top >= port.top && action.bottom <= port.bottom && action.left >= port.left && action.right <= port.right;
  }), "The cited action remains fully scroll-reachable above the confirmation");
  await checkCitationFeedback(page, name + "-action-reachable", { touch });
  await cite(page, invoker, { method, theory });
  assert.match(await page.locator(FEEDBACK).textContent(), /Already cited/);
  assert.deepEqual((await state(page)).citations, saved);
  await checkCitationFeedback(page, name + "-duplicate", { touch });
  for (const [stage, label] of [["choices", "Change"], ["updated", "Context"], ["undone", "Undo"]]) {
    const before = await readerStudy(page, true);
    await activate(page.locator(FEEDBACK).getByRole("button", { name: label, exact: true }), method);
    await durable(page); await preserved(page, before);
    if (stage === "updated") assert.equal(last(await state(page)).role, "contextualizes");
    await checkCitationFeedback(page, name + "-" + stage, { touch, screenshot: stage === "choices" });
  }
  assert.match(await page.locator(FEEDBACK).textContent(), /Citation change undone/);
  assert.deepEqual((await state(page)).citations, saved, "Undo restores only the role update");
  assert(await invoker.evaluate(node => document.activeElement === node), "Undo returns exact citation focus");
  assert.equal(await page.locator(FEEDBACK).getByRole("button", { name: "Dismiss", exact: true }).count(), 1, "Undo retains Dismiss");
  await dismiss(page, method);
  assert(await invoker.evaluate(node => document.activeElement === node), "Dismiss returns exact citation focus");
}
async function feedbackTransitions(page, invoker) {
  await cite(page, invoker, { theory: THEORY_B });
  await page.locator(FEEDBACK).getByRole("button", { name: "Change", exact: true }).click();
  const originalViewport = page.viewportSize(), before = await readerStudy(page, true), saved = await state(page);
  await page.evaluate(() => { window.__keptFeedback = document.querySelector(".reader-citation-feedback"); });
  const identity = value => ({ ...value, scroll: [] });
  const check = async label => {
    await settleScroll(page);
    assert.deepEqual(identity(await readerStudy(page)), identity(before), label + ": resize/drawer preserves Reader and Study identity");
    assert(await page.evaluate(() => window.__keptFeedback === document.querySelector(".reader-citation-feedback") &&
      window.__keptStudyNodes.every((node, i) => node === document.querySelector("#detailContent").childNodes[i])), "Transitions retain the same confirmation and Study nodes");
    await checkCitationFeedback(page, label, { screenshot: true });
    assert.deepEqual(await state(page), saved, "Layout transitions cannot mutate citation authority");
  };
  for (const [width, height] of [[820, 600], [820, 900], [390, 600], [390, 844], [1280, 900]]) {
    await page.locator(FEEDBACK).getByRole("button", { name: "Supports", exact: true }).focus();
    await page.evaluate(() => { window.__keptFeedbackFocus = document.activeElement; });
    await page.setViewportSize({ width, height });
    await page.waitForFunction(() => document.querySelector(".reader-citation-feedback").parentElement.id === "detailPane");
    await check("resize-" + width + "x" + height);
    assert(await page.evaluate(() => document.activeElement === window.__keptFeedbackFocus), "Resize retains focused feedback choice");
    if (width === 390) {
      await page.locator("#detailContent").evaluate(node => { node.scrollTop = node.scrollHeight; });
      await settleScroll(page);
      const studyScroll = await page.locator("#detailContent").evaluate(node => node.scrollTop);
      await page.locator("#hideStudyWorkspace").click();
      await page.locator(FEEDBACK).scrollIntoViewIfNeeded(); await check("drawer-closed-reader-flow");
      await page.locator("#openStudyPanel").click();
      await page.waitForFunction(() => Math.abs(document.querySelector("#detailPane").getBoundingClientRect().left) < 1);
      await check("drawer-reopened-study-footer");
      assert.equal(await page.locator("#detailContent").evaluate(node => node.scrollTop), studyScroll, "Drawer close/reopen retains Study scroll");
    }
  }
  await page.locator("#detailContent").evaluate(node => { node.scrollTop = node.scrollHeight; });
  await settleScroll(page);
  const studyScroll = await page.locator("#detailContent").evaluate(node => node.scrollTop);
  await page.locator("#hideStudyWorkspace").click();
  await page.locator(FEEDBACK).scrollIntoViewIfNeeded(); await check("study-hidden-reader-flow");
  await dismiss(page, "keyboard");
  assert(await page.locator("#showStudyWorkspace").evaluate(node => document.activeElement === node), "Dismiss returns to the visible Study launcher when its invoker is hidden");
  await page.locator("#showStudyWorkspace").click();
  await page.setViewportSize(originalViewport); await settleScroll(page);
  assert.equal(await page.locator("#detailContent").evaluate(node => node.scrollTop), studyScroll, "Dismiss while Study is hidden retains its stored scroll on reopen");
}
async function geometry(page, label, touch = false) {
  const bounds = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth + 1,
    surfaces: [...document.querySelectorAll(".search-panel, .crossref-panel, .parallel-panel, .commentary-panel, .commentary-loading, .commentary-scripture, .reader-citation-picker[open], .reader-citation-feedback:not([hidden])")]
      .map(node => ({ overflow: node.scrollWidth > node.clientWidth + 1 })),
    controls: [...document.querySelectorAll("[data-scripture-citation-surface] button, .commentary-scripture summary")]
      .map(node => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height })).filter(item => item.width && item.height),
    forced: matchMedia("(forced-colors: active)").matches, reduced: matchMedia("(prefers-reduced-motion: reduce)").matches }));
  assert.equal(bounds.overflow, false, label + ": page overflow");
  assert(bounds.surfaces.every(item => !item.overflow), label + ": surface overflow");
  if (touch) assert(bounds.controls.every(item => item.width >= 44 && item.height >= 44), label + ": practical touch targets");
  const directory = process.env.STUDY_CITATION_SCREENSHOT_DIR || process.argv.find(arg => arg.startsWith("--screenshots="))?.slice(14);
  if (directory) { mkdirSync(directory, { recursive: true }); await page.screenshot({ path: path.join(directory, label + ".png"), fullPage: false }); }
  return bounds;
}
async function commentaryJourney(page, method, name, touch) {
  await commentary(page, method);
  const bodies = await page.locator(".commentary-body").allInnerTexts();
  assert.equal(await page.locator(".commentary-scripture-entry").count(), 7, "Explicit references dedupe; stripped script is not a source");
  assert.equal(await action(page.locator(".commentary-panel")).count(), 0, "References load only after expansion");
  assert.equal(await page.locator(".commentary-body [onclick], .commentary-body script, .commentary-body [data-reader-citation-action]").count(), 0);
  assert.equal(await page.evaluate(() => window.__unsafeCommentary), undefined);
  const range = commentaryRef(page, "John 10:27–29");
  await expandReference(range, method);
  assert.deepEqual(await range.locator(".footnote-scripture-passage bdi").allTextContents(), [27, 28, 29].map(verse => json("verses/bsb/john.json").chapters[10][verse]));
  exact(await cite(page, action(range), { method, theory: THEORY_B }), "bsb", 27, 29);
  await geometry(page, name + "-commentary", touch);
  await feedbackLoop(page, action(range), method, name + "-commentary", touch, THEORY_B);
  await activate(page.locator("#detailBack"), method); await activate(page.locator("#detailForward"), method);
  exact(await cite(page, action(range), { method, theory: THEORY_B }), "bsb", 27, 29);
  assert.match(await page.locator(FEEDBACK).textContent(), /Already cited/); await dismiss(page, method);
  const missingContext = commentaryRef(page, "John 10:21"); await expandReference(missingContext, method);
  exact(await cite(page, action(missingContext), { method, theory: THEORY_B }), "bsb", 21); await dismiss(page, method);
  for (const label of ["John 10:41–45", "John 10:27–11:2", "John 10:27 · unsupported reference format"]) {
    const entry = commentaryRef(page, label); await expandReference(entry, method);
    assert.equal(await entry.getAttribute("data-status"), "unavailable");
    assert.equal(await action(entry).count(), 0, "Unsupported references cannot save a shortened passage");
    assert.equal(await entry.locator(".footnote-scripture-passage").count(), 0);
  }
  assert.deepEqual(await page.locator(".commentary-body").allInnerTexts(), bodies, "Commentary wording remains unchanged");
  await hideForReader(page, method);
  await activate(page.locator("#collectCitations"), method);
  await activate(page.locator(`${PICKER} [data-theory-id="${THEORY_B}"]`), method); await durable(page);
  await activate(page.locator('.reader-collector-row [data-role="challenges"]'), method); await durable(page);
  await commentary(page, method);
  const collector = commentaryRef(page, "John 10:30"); await expandReference(collector, method);
  exact(await cite(page, action(collector), { method, collecting: true }), "bsb", 30, 30, "challenges");
  await checkCitationFeedback(page, name + "-commentary-collector", { touch, screenshot: true }); await dismiss(page, method);
  await hideForReader(page, method);
  await activate(page.locator(".reader-collector-row").getByRole("button", { name: "Done", exact: true }), method);
}
async function journey(page, method, name, touch) {
  const searchRow = await search(page, method, "sheep");
  const first = await cite(page, action(searchRow), { method }); exact(first, "bsb", 27);
  const media = await geometry(page, name + "-search", touch);
  if (name === "forced-reduced") assert(media.forced && media.reduced);
  await feedbackLoop(page, action(searchRow), method, name + "-search", touch);
  await references(page, method);
  const range = action(cross(page, "Supported range")); await range.waitFor();
  exact(await cite(page, range, { method }), "bsb", 27, 29);
  await geometry(page, name + "-range", touch); await feedbackLoop(page, range, method, name + "-range", touch);
  for (const label of ["Unsupported chapters", "Incomplete passage"]) {
    assert(await action(cross(page, label)).isDisabled()); assert(await cross(page, label).locator(".study-citation-unavailable").isVisible());
  }
  assert.match(await cross(page, "Incomplete passage").locator(".reference-passage").innerText(),
    /not available|outside|unavailable|could not/i);
  assert.doesNotMatch(await cross(page, "Incomplete passage").locator(".reference-passage").innerText(),
    /Preview must never be captured/, "Unverified fallback excerpts cannot masquerade as selected-edition Scripture.");
  exact(await cite(page, action(cross(page, "Missing reviewed context")), { method }), "bsb", 21); await dismiss(page, method);
  await parallel(page, method);
  exact(await cite(page, action(row(page, "kjv")), { method, theory: THEORY_B }), "kjv", 27); await geometry(page, name + "-parallel", touch); await dismiss(page, method);
  const lastTranslation = action(row(page, "ylt"));
  exact(await cite(page, lastTranslation, { method, theory: THEORY_B }), "ylt", 27);
  await feedbackLoop(page, lastTranslation, method, name + "-parallel", touch, THEORY_B);
  if (name === "desktop-light") await feedbackTransitions(page, lastTranslation);
  assert.equal(await page.locator("#translationSelect").inputValue(), "bsb");
  // Completed nodes remain usable after Back/Forward, with one active session.
  await activate(page.locator("#detailBack"), method); await activate(page.locator("#detailForward"), method);
  await hideForReader(page, method);
  await activate(page.locator("#collectCitations"), method);
  await activate(page.locator(`${PICKER} [data-theory-id="${THEORY_B}"]`), method); await durable(page);
  await activate(page.locator('.reader-collector-row [data-role="challenges"]'), method); await durable(page);
  if (touch) await parallel(page, method);
  exact(await cite(page, action(row(page, "wbt")), { method, collecting: true }), "wbt", 27, 27, "challenges"); await dismiss(page, method);
  const collectorSearch = await search(page, method);
  exact(await cite(page, action(collectorSearch), { method, collecting: true }), "bsb", 27, 27, "challenges"); await dismiss(page, method);
  await references(page, method);
  exact(await cite(page, action(cross(page, "Collector verse")), { method, collecting: true }), "bsb", 29, 29, "challenges"); await dismiss(page, method);
  assert.equal((await state(page)).active_theory_id, THEORY_B); assert.equal((await state(page)).active_role, "challenges");
  await hideForReader(page, method);
  await activate(page.locator(".reader-collector-row").getByRole("button", { name: "Done", exact: true }), method);
  await commentaryJourney(page, method, name, touch);
  const saved = await state(page); await page.reload(); await ready(page); assert.deepEqual(await state(page), saved);
  return saved;
}
async function details(locator) { if (!(await locator.getAttribute("open"))) await locator.locator(":scope > summary").click(); }
async function exportUI(page) {
  await page.locator("#showMyData").click(); await page.locator(".advanced-backup-options").waitFor();
  await details(page.locator(".advanced-backup-options")); await details(page.locator(".manual-json-panel:not(.paste-json-panel)"));
  await page.waitForFunction(() => document.querySelector(".export-textarea")?.value);
  return JSON.parse(await page.locator(".export-textarea").inputValue());
}
async function portability(browser, source, url, saved) {
  const backup = await exportUI(source); assert.equal(backup.version, 4); assert.equal(backup.stores.theories.version, 1);
  assert.deepEqual(backup.stores.theories.citations, saved.citations);
  const context = await browser.newContext();
  try {
    await instrument(context); const page = await context.newPage(), healthy = health(page, url);
    await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page);
    await page.locator("#showMyData").click(); await page.locator(".advanced-backup-options").waitFor();
    await details(page.locator(".advanced-backup-options")); await details(page.locator(".paste-json-panel"));
    await page.locator(".import-textarea").fill(JSON.stringify(backup));
    await page.getByRole("button", { name: "Replace all local data", exact: true }).click();
    await page.locator(".replace-confirmation button.danger-button").click();
    await page.waitForFunction(() => document.querySelector(".import-status")?.classList.contains("success")); await durable(page);
    assert.deepEqual((await state(page)).citations, saved.citations); assert.equal((await state(page)).schema_version, 3);
    await page.reload(); await ready(page); assert.deepEqual((await state(page)).citations, saved.citations);
    assert.deepEqual((await exportUI(page)).stores.theories, backup.stores.theories); healthy();
  } finally { await context.close(); }
}
async function hold(context, pattern) {
  let entered, release; const seen = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  let finished; const done = new Promise(resolve => { finished = resolve; });
  await context.route(pattern, async route => { entered(); await gate; await route.continue(); finished(); });
  return { seen, release, done };
}
async function unavailableSources(browser, url) {
  const results = [];
  for (const kind of ["missing-verse", "missing-revision"]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    try {
      await instrument(context);
      if (kind === "missing-verse") {
        const book = json("verses/kjv/john.json"); delete book.chapters[10][27];
        await context.route("**/data/verses/kjv/john.json*", route => route.fulfill({ json: book }));
      } else {
        const manifest = structuredClone(packageManifest); delete manifest.feature_packs.find(pack => pack.id === "translation-bsb").sha256;
        await context.route("**/data/package-manifest.json*", route => route.fulfill({ json: manifest }));
      }
      const page = await context.newPage(), healthy = health(page, url);
      await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page);
      let unavailable;
      if (kind === "missing-verse") { await parallel(page); unavailable = row(page, "kjv"); }
      else unavailable = await search(page);
      assert(await action(unavailable).isDisabled()); assert(await unavailable.locator(".study-citation-unavailable").isVisible());
      assert.equal((await state(page)).citations.length, 0); await geometry(page, kind);
      // Reference-looking snippets in other collections do not acquire Cite.
      if (kind === "missing-verse") {
        await page.locator("#showSearch").click();
        for (const collection of ["lexicon", "commentaries", "word-study"]) {
          await page.locator('.search-form select[name="collection"]').selectOption(collection);
          await page.locator('.search-form input[name="query"]').fill("sheep");
          await page.locator('.search-form button[type="submit"]').click();
          await page.waitForFunction(() => /results? in |exact English occurrence/.test(document.querySelector(".search-summary")?.textContent));
          assert.equal(await page.locator(".search-results [data-reader-citation-action]").count(), 0);
        }
      }
      healthy(); results.push({ name: kind, status: "PASS" });
    } finally { await context.close(); }
  }
  return results;
}
async function cancellation(browser, url) {
  const results = [];
  for (const kind of ["query", "removed-search", "translation-search", "removed-crossrefs", "route-crossrefs", "removed-parallel", "translation-parallel", "pending-picker"]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    try {
      await instrument(context); const page = await context.newPage(), healthy = health(page, url);
      await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page);
      const before = await state(page);
      if (kind === "pending-picker") {
        const result = await search(page); await action(result).click(); await page.locator(PICKER).waitFor();
        await page.evaluate(() => { location.hash = "#/read/bsb/john/9/1"; });
        await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 9");
        await page.locator(`${PICKER} [data-theory-id="${THEORY_A}"]`).click();
        assert.match(await page.locator(PICKER).textContent(), /surface changed/);
        await page.locator(PICKER).getByRole("button", { name: "Create theory", exact: true }).click();
        await page.locator(PICKER).getByLabel("Theory statement", { exact: true }).fill("Must not be created from a stale passage");
        await page.locator(PICKER).getByRole("button", { name: "Create and cite", exact: true }).click();
        assert.deepEqual(await state(page), before); await page.locator(PICKER).getByRole("button", { name: "Cancel", exact: true }).click();
      } else {
        const isSearch = kind.includes("search") || kind === "query", isCross = kind.includes("crossrefs");
        const delayed = await hold(context, isSearch ? "**/data/search/manifest.json*" : isCross ? "**/data/verses/bsb/matthew.json*" : "**/data/verses/kjv/john.json*");
        if (isSearch) {
          await page.locator("#showSearch").click(); await page.locator('.search-form input[name="query"]').fill("sheep");
          await page.locator('.search-form button[type="submit"]').click();
        } else if (isCross) await references(page);
        else { await references(page); await page.locator('#detailContext [data-ui-action="translations"]').click(); }
        await delayed.seen;
        if (kind === "query") await page.locator('.search-form input[name="query"]').fill("voice");
        else if (kind.startsWith("translation")) await page.locator("#translationSelect").selectOption("wbt");
        else if (kind.startsWith("route")) await page.evaluate(() => { location.hash = "#/read/bsb/john/9/1"; });
        else { await page.locator(isSearch ? "#manageTheories" : "#showSearch").click(); await page.locator("#detailBack").click(); }
        delayed.release(); await delayed.done; await page.waitForLoadState("networkidle"); await settle(page);
        if (kind === "query" || kind === "removed-search") assert.equal(await page.locator(".search-result").count(), 0);
        if (kind === "removed-crossrefs") { assert.equal(await action(cross(page, "Other book")).count(), 0); assert.match(await cross(page, "Other book").textContent(), /cancelled/); }
        if (kind === "removed-parallel") { assert.equal(await page.locator(".parallel-verse").count(), 0); assert.match(await page.locator(".parallel-list").textContent(), /cancelled/); }
        assert.deepEqual(await state(page), before, "Cancelled work cannot mutate the citation session");
      }
      healthy(); results.push({ name: kind, status: "PASS" });
    } finally { await context.close(); }
  }
  return results;
}
async function commentaryBoundaries(browser, url) {
  const results = [];
  for (const kind of ["removed", "settled-removed", "collapsed", "translation", "picker", "aggregate", "source", "restored-aggregate", "restored-source", "settled-aggregate", "settled-source", "missing-verse", "wrong-translation", "missing-revision", "selected-translation", "real-corpus"]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const bodyLoad = kind.endsWith("aggregate") ? "aggregate" : kind.endsWith("source") ? "source" : null;
    const restoredBody = bodyLoad && /^(?:restored|settled)-/.test(kind);
    let delayed;
    try {
      await instrument(context, kind !== "real-corpus");
      if (bodyLoad === "source") {
        const fixture = commentaryFixture();
        fixture.chapters[10][27] = [{ source_id: "ellicott", source_name: "Delayed source fixture", source_ref: { book_id: "john", chapter: 10, verse: 27, entry_index: 0 } }];
        await context.route("**/data/commentaries/verses/john.json*", route => route.fulfill({ json: fixture }));
      }
      if (["missing-verse", "wrong-translation"].includes(kind)) {
        const book = json("verses/bsb/matthew.json");
        if (kind === "missing-verse") delete book.chapters[5][3]; else book.translation.id = "kjv";
        await context.route("**/data/verses/bsb/matthew.json*", route => route.fulfill({ json: book }));
      }
      if (kind === "missing-revision") {
        const manifest = structuredClone(packageManifest); delete manifest.feature_packs.find(pack => pack.id === "translation-bsb").sha256;
        await context.route("**/data/package-manifest.json*", route => route.fulfill({ json: manifest }));
      }
      const page = await context.newPage(), healthy = health(page, url);
      await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page);
      const before = await state(page);
      if (kind === "selected-translation") { await page.locator("#translationSelect").selectOption("kjv"); await ready(page); }
      if (bodyLoad) {
        delayed = await hold(context, bodyLoad === "aggregate" ? "**/data/commentaries/verses/john.json*" : "**/data/commentaries/source/ellicott/john.json*");
        await commentary(page, "pointer", false);
      } else {
        const requested = [];
        page.on("request", request => { if (request.url().includes("/data/verses/bsb/matthew.json")) requested.push(request.url()); });
        await commentary(page);
        assert.deepEqual(requested, [], "Opening Commentary does not preload its Scripture references");
        if (kind === "real-corpus") {
          const entries = page.locator(".commentary-scripture-entry");
          const candidates = await entries.evaluateAll(nodes => nodes.map((node, index) => ({ index, reference: JSON.parse(node.dataset.scriptureReference), label: node.querySelector("summary").textContent })));
          const candidate = candidates.find(item => item.reference.chapter === item.reference.chapter_end && !item.label.includes("unsupported reference format"));
          assert(candidate, "Real packaged John 10:27 commentary has an explicit supported Scripture reference");
          const entry = entries.nth(candidate.index); await expandReference(entry);
          const citation = await cite(page, action(entry)), ref = candidate.reference;
          const book = json(`verses/bsb/${ref.book_id}.json`), targetInput = { translation_id: "bsb", ...ref };
          assert.deepEqual(citation.target, ref.verse_start === ref.verse_end ? createVerseTarget(targetInput) : createVerseRangeTarget(targetInput));
          assert.equal(citation.quoted_snapshot, Array.from({ length: ref.verse_end - ref.verse_start + 1 }, (_, index) => book.chapters[ref.chapter][ref.verse_start + index]).join("\n"));
          assert.equal(citation.source_edition.version, packageManifest.feature_packs.find(pack => pack.id === "translation-bsb").sha256);
          await checkCitationFeedback(page, "commentary-real-corpus", { screenshot: true });
        } else if (kind === "selected-translation") {
          const entry = commentaryRef(page, "John 10:27–29"); await expandReference(entry);
          exact(await cite(page, action(entry)), "kjv", 27, 29);
          assert.match(await page.locator(".commentary-scripture .footnote-scripture-version").textContent(), /^KJV/);
        } else if (["missing-verse", "wrong-translation", "missing-revision"].includes(kind)) {
          const entry = commentaryRef(page, "Matthew 5:3"); await expandReference(entry);
          if (kind === "missing-revision") {
            assert(await action(entry).isDisabled()); assert(await entry.locator(".study-citation-unavailable").isVisible());
          } else {
            assert.equal(await entry.getAttribute("data-status"), "unavailable");
            assert.equal(await action(entry).count(), 0); assert.equal(await entry.locator(".footnote-scripture-passage").count(), 0);
          }
          assert.deepEqual(await state(page), before, "Unavailable Commentary references never change authority");
        } else if (kind === "picker") {
          const entry = commentaryRef(page, "John 10:27–29"); await expandReference(entry); await action(entry).click(); await page.locator(PICKER).waitFor();
          await page.evaluate(() => { location.hash = "#/read/bsb/john/9/1"; });
          await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 9");
          await page.locator(`${PICKER} [data-theory-id="${THEORY_A}"]`).click();
          assert.match(await page.locator(PICKER).textContent(), /surface changed/);
          await page.locator(PICKER).getByRole("button", { name: "Create theory", exact: true }).click();
          await page.locator(PICKER).getByLabel("Theory statement", { exact: true }).fill("Stale commentary must not create this theory");
          await page.locator(PICKER).getByRole("button", { name: "Create and cite", exact: true }).click();
          assert.deepEqual(await state(page), before);
          await page.locator(PICKER).getByRole("button", { name: "Cancel", exact: true }).click();
        } else {
          delayed = await hold(context, "**/data/verses/bsb/matthew.json*");
          await commentaryRef(page, "Matthew 5:3").locator(":scope > summary").click();
        }
      }
      if (delayed) {
        let timer;
        try { await Promise.race([delayed.seen, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(kind + ": expected delayed source was not requested")), 30_000); })]); }
        finally { clearTimeout(timer); }
        const entry = bodyLoad ? null : await commentaryRef(page, "Matthew 5:3").elementHandle();
        if (kind === "collapsed") await commentaryRef(page, "Matthew 5:3").locator(":scope > summary").click();
        else if (kind === "translation") await page.locator("#translationSelect").selectOption("wbt");
        else {
          await page.locator("#showSearch").click();
          if (kind === "removed" || kind.startsWith("restored-")) await page.locator("#detailBack").click();
        }
        delayed.release(); await delayed.done; await page.waitForLoadState("networkidle"); await settle(page);
        if (kind === "settled-removed" || (restoredBody && kind.startsWith("settled-"))) { await page.locator("#detailBack").click(); await settle(page); }
        if (entry) assert.equal(await entry.evaluate(node => node.querySelectorAll("[data-reader-citation-action], .footnote-scripture-passage").length), 0, "Old promises cannot populate stale Commentary");
        else assert.equal(await page.locator(".commentary-panel").count(), 0, "Old aggregate/source cannot replace the newer or restored Study view");
        assert.deepEqual(await state(page), before, "Cancelled Commentary work cannot mutate the citation session");
        if (restoredBody) {
          const loading = page.locator(".commentary-loading");
          assert.match(await loading.textContent(), /cancelled/);
          assert.equal(await loading.getAttribute("aria-busy"), null, "Restored load is not perpetually busy");
          assert.equal(await action(loading).count(), 0);
          const beforeRetry = await readerStudy(page);
          assert.equal(beforeRetry.forward, false, "Search remains in forward history");
          await activate(loading.getByRole("button", { name: "Retry commentary", exact: true }), "keyboard");
          await page.locator(".commentary-panel").waitFor(); await settle(page);
          const afterRetry = await readerStudy(page);
          for (const key of ["route", "translation", "book", "chapter", "width", "lock", "back", "forward"]) {
            assert.deepEqual(afterRetry[key], beforeRetry[key], "Retry preserves " + key);
          }
          assert.deepEqual(await state(page), before, "Retry loads Commentary without citation mutations");
          await page.locator("#detailForward").click(); await page.locator(".search-panel").waitFor();
          await page.locator("#detailBack").click(); await page.locator(".commentary-panel").waitFor();
          assert.equal(await page.locator(".commentary-loading").count(), 0, "Retry adds no loading entry to history");
          await geometry(page, "commentary-" + kind);
        }
        if (["removed", "settled-removed"].includes(kind)) {
          assert.match(await commentaryRef(page, "Matthew 5:3").textContent(), /cancelled/);
          await commentaryRef(page, "Matthew 5:3").getByRole("button", { name: "Retry scripture", exact: true }).click();
          await action(commentaryRef(page, "Matthew 5:3")).waitFor();
          assert(await action(commentaryRef(page, "Matthew 5:3")).isEnabled(), "Explicit retry gets a new source lifetime");
          assert.deepEqual(await state(page), before, "Retry only loads Scripture; it never saves a citation");
        }
      }
      healthy(); results.push({ name: "commentary-" + kind, status: "PASS" });
    } finally { delayed?.release(); await context.close(); }
  }
  return results;
}
async function commentaryLoadFailures(browser, url) {
  const results = [];
  for (const profile of ["stable", "lab"]) for (const kind of ["aggregate", "source", "empty"]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const name = "commentary-read-" + profile + "-" + kind;
    try {
      await instrument(context);
      const fixture = commentaryFixture();
      if (kind === "empty") fixture.chapters[10][27] = [];
      if (kind === "source") {
        fixture.chapters[10][27] = [{ source_id: "citation-test", source_name: "Commentary recovery test fixture",
          source_ref: { book_id: "john", chapter: 10, verse: 27, entry_index: 0 } }];
        const source = { chapters: { 10: { 27: [{ commentary_html: "<p>Recovered fixture prose. See John 10:27–29.</p>" }] } } };
        await context.route("**/data/commentaries/source/citation-test/john.json*", route => route.fulfill({ json: source }));
      }
      await context.route("**/data/commentaries/verses/john.json*", route => {
        // This route overrides instrument's default; only aggregate recovery
        // delivers the deliberate one-handler fixture.
        if (kind === "aggregate") injectedHostileCommentary.add(context);
        return route.fulfill({ json: fixture });
      });
      const page = await context.newPage(), healthy = health(page, url);
      await page.goto(`${url}/${profile === "lab" ? "?profile=lab" : ""}#/read/bsb/john/10/27`);
      await ready(page, profile === "lab");
      const before = await state(page);
      // Inject one failed response at the real data-adapter boundary, not a
      // fake DOM result. All other reads and the explicit retry use fetch.
      // Browser health remains strict: no expected network errors are hidden.
      await page.evaluate(async ({ targetPath, fail }) => {
        const { configureDataAdapter } = await import(new URL("./src/data-service.js", document.baseURI).href);
        const target = new URL(targetPath, document.baseURI).pathname;
        window.__commentaryReadFault = { attempts: 0, failures: 0 };
        configureDataAdapter({ fetchResponse: async path => {
          if (new URL(path, document.baseURI).pathname === target) {
            window.__commentaryReadFault.attempts += 1;
            if (fail && window.__commentaryReadFault.attempts === 1) {
              window.__commentaryReadFault.failures += 1;
              return { ok: false, status: 503 };
            }
          }
          return fetch(path);
        } });
      }, { targetPath: kind === "source" ? "./data/commentaries/source/citation-test/john.json" : "./data/commentaries/verses/john.json", fail: kind !== "empty" });
      await commentary(page, "keyboard", false);
      if (kind === "empty") {
        await page.getByText("No commentary entries found for John 10:27.", { exact: true }).waitFor();
        assert.equal(await page.locator(".commentary-loading, .commentary-panel").count(), 0, "A valid empty index is not a failed load");
        assert.equal(await page.getByRole("button", { name: "Retry commentary", exact: true }).count(), 0);
      } else {
        const loading = page.locator('.commentary-loading[data-status="unavailable"]'); await loading.waitFor();
        assert.match(await loading.textContent(), /Commentary could not be loaded/);
        assert.doesNotMatch(await page.locator("#detailContent").textContent(), /No commentary entries|No commentary body/);
        assert.equal(await loading.getAttribute("aria-busy"), null);
        assert.equal(await page.locator(".commentary-panel, .commentary-scripture").count(), 0);
        assert.deepEqual(await page.evaluate(() => window.__commentaryReadFault), { attempts: 1, failures: 1 });
        assert.deepEqual(await state(page), before, "A failed read does not change citation authority");
        await geometry(page, name + "-unavailable");
        const prior = await readerStudy(page);
        await activate(loading.getByRole("button", { name: "Retry commentary", exact: true }), "keyboard");
        await page.locator(".commentary-panel").waitFor(); await settle(page);
        assert.equal(await page.locator(".commentary-loading").count(), 0);
        assert.match(await page.locator(".commentary-body").textContent(), kind === "source" ? /Recovered fixture prose/ : /Fixture prose is not Scripture/);
        assert.equal(await page.locator(".commentary-body [onclick], .commentary-body script").count(), 0,
          "Recovery must sanitize the deliberate hostile commentary fixture");
        assert.equal(await page.evaluate(() => window.__unsafeCommentary), undefined,
          "Recovery must not execute the hostile commentary canary");
        const after = await readerStudy(page);
        for (const key of ["route", "translation", "book", "chapter", "width", "lock", "back", "forward"]) {
          assert.deepEqual(after[key], prior[key], name + ": retry preserves " + key);
        }
      }
      assert.deepEqual(await page.evaluate(() => window.__commentaryReadFault), { attempts: kind === "empty" ? 1 : 2, failures: kind === "empty" ? 0 : 1 });
      assert.deepEqual(await state(page), before, "Reading/retry never saves a citation");
      if (profile === "stable") {
        assert.equal(await page.locator(".commentary-scripture, [data-reader-citation-action]").count(), 0);
        assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), []);
      }
      await geometry(page, name + "-complete");
      const { expectedBlockedHandlers } = healthy();
      assert(expectedBlockedHandlers <= (kind === "aggregate" ? 1 : 0),
        "Only the single deliberately injected handler may produce an expected parse-time CSP block");
      results.push({ name, status: "PASS" });
    } finally { await context.close(); }
  }
  return results;
}
async function strongOccurrenceBoundaries(browser, url) {
  const results = [];
  const scenarios = [
    { name: "strong-occurrence-lab-pointer", profile: "lab", method: "pointer", viewport: { width: 1280, height: 900 } },
    { name: "strong-occurrence-lab-touch-collector", profile: "lab", method: "touch",
      viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, collecting: true },
    { name: "strong-occurrence-stable", profile: "stable", method: "pointer", viewport: { width: 1280, height: 900 } },
  ];
  for (const { name, profile, method, collecting, ...options } of scenarios) {
    const context = await browser.newContext(options);
    try {
      await instrument(context);
      const page = await context.newPage(), healthy = health(page, url);
      await page.goto(url + (profile === "lab" ? "/?profile=lab#/read/bsb/john/10/27" : "/#/read/bsb/john/10/27"));
      await ready(page, profile === "lab");
      if (collecting) {
        await hideForReader(page, method);
        await activate(page.locator("#collectCitations"), method);
        await activate(page.locator(`${PICKER} [data-theory-id="${THEORY_B}"]`), method);
        await durable(page);
        await activate(page.locator('.reader-collector-row [data-role="challenges"]'), method);
        await durable(page);
      }
      await hideForReader(page, method);
      await activate(page.locator("#showSearch"), method);
      await page.locator('.search-form select[name="collection"]').selectOption("word-study");
      await page.locator('.search-form input[name="query"]').fill("wisdom");
      await activate(page.locator('.search-form button[type="submit"]'), method);
      await page.locator(".concept-lemma-occurrence").first().waitFor({ state: "attached", timeout: 90000 });
      const group = page.locator(".concept-lemma-group")
        .filter({ has: page.locator(".concept-lemma-occurrence") }).first();
      await activate(group.locator(".concept-lemma-occurrences > summary"), method);
      const row = group.locator(".concept-lemma-occurrence").first();
      if (profile === "stable") {
        assert.equal(await page.locator(".concept-search [data-reader-citation-action]").count(), 0,
          "Stable cannot render theory citation actions on Strong's occurrences");
        assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), [], "Stable cannot access Lab theory authority");
        assert.equal(await state(page), undefined);
      } else {
        const citeControl = action(row);
        await citeControl.waitFor({ state: "visible", timeout: 45000 });
        assert(await citeControl.isEnabled(), "The packaged Strong's occurrence should have an enabled verse Cite action");
        assert.match(await row.getAttribute("data-strong-code"), /^[HG]\d+$/);
        const ref = JSON.parse(await row.getAttribute("data-verse-reference"));
        const savedBefore = await state(page);
        const citation = await cite(page, citeControl, { method, theory: THEORY_B, collecting: Boolean(collecting) });
        const book = json(`verses/bsb/${ref.book_id}.json`);
        assert.deepEqual(citation.target, createVerseTarget(`${ref.book_id}:${ref.chapter}:${ref.verse_start}`, "bsb"));
        assert.equal(citation.quoted_snapshot, book.chapters[ref.chapter][ref.verse_start],
          "The full exact packaged verse, not the mapped Strong's rendering, is saved");
        assert.deepEqual(citation.source_edition, {
          translation_id: "bsb", edition_id: "bsb", source_id: "translation-bsb",
          version: packageManifest.feature_packs.find(item => item.id === "translation-bsb").sha256,
        });
        assert.equal(citation.role, collecting ? "challenges" : "supports");
        assert.equal((await state(page)).citations.length, savedBefore.citations.length + 1);
        if (collecting) {
          const feedbackGeometry = await checkCitationFeedback(page, name + "-added",
            { touch: Boolean(options.hasTouch), screenshot: true });
          if (options.hasTouch) assert.equal(feedbackGeometry.drawer, true,
            "Touch collector must measure the visible Study drawer rather than hidden Reader text");
          await dismiss(page, method);
          await hideForReader(page, method);
          await activate(page.locator(".reader-collector-row").getByRole("button", { name: "Done", exact: true }), method);
        } else {
          // feedbackLoop checks the visible Add confirmation, then duplicate,
          // Change and Undo before owning Dismiss. Do not dismiss it first.
          await feedbackLoop(page, citeControl, method, name, false, THEORY_B);
          const saved = await state(page);
          await activate(citeControl, method);
          await page.locator(PICKER).waitFor();
          await page.evaluate(() => { location.hash = "#/read/bsb/john/9/1"; });
          await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 9");
          await page.locator(`${PICKER} [data-theory-id="${THEORY_A}"]`).click();
          assert.match(await page.locator(PICKER).textContent(), /surface changed/);
          assert.deepEqual(await state(page), saved, "Stale Strong's occurrence must not save another citation");
          await page.locator(PICKER).getByRole("button", { name: "Cancel", exact: true }).click();
        }
      }
      healthy();
      results.push({ name, status: "PASS" });
    } finally { await context.close(); }
  }
  return results;
}
export async function runStudyScriptureCitationInteractionTests() {
  const scenarioArgs = process.argv.filter(arg => arg.startsWith("--scenario="));
  assert(scenarioArgs.length <= 1, "Choose only one --scenario value");
  const only = scenarioArgs[0]?.slice(11);
  if (only === "language-study-phrase") {
    const { runLanguageStudyPhraseCitationTests } = await import("./language-study-phrase-citation-test.mjs");
    return runLanguageStudyPhraseCitationTests();
  }
  const scenarios = [
    { name: "desktop-light", viewport: { width: 1280, height: 900 }, colorScheme: "light" },
    { name: "narrow-dark", viewport: { width: 820, height: 900 }, colorScheme: "dark" },
    { name: "mobile-touch", viewport: { width: 390, height: 844 }, colorScheme: "dark", hasTouch: true, isMobile: true },
    { name: "forced-reduced", viewport: { width: 1024, height: 800 }, forcedColors: "active", reducedMotion: "reduce" },
  ];
  if (scenarioArgs.length) assert([...scenarios.map(item => item.name), "commentary-boundaries", "strong-occurrences"].includes(only), "Unknown or empty --scenario value: " + only);
  const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  assert(executablePath, "Microsoft Edge is required");
  const { chromium } = await import("playwright-core");
  const { server, url } = await startStaticAppServer({ port: 0 }); let browser; const results = [];
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    for (const scenario of scenarios.filter(scenario => !only || scenario.name === only)) {
      const { name, ...options } = scenario, context = await browser.newContext(options);
      try {
        await instrument(context); const page = await context.newPage(), healthy = health(page, url);
        await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page);
        let saved;
        try { saved = await journey(page, options.hasTouch ? "touch" : name === "desktop-light" ? "pointer" : "keyboard", name, options.hasTouch); }
        catch (error) { await geometry(page, name + "-failure"); console.error("Study surface:", (await page.locator("#detailContent").innerHTML()).slice(0, 5000)); throw error; }
        if (name === "desktop-light") {
          await portability(browser, page, url, saved);
          await page.goto(`${url}/#/read/bsb/john/10/27`); await ready(page, false);
          await search(page); await references(page); await parallel(page); await commentary(page);
          assert.equal(await page.locator("[data-reader-citation-action], #collectCitations, .reader-citation-picker, .commentary-scripture").count(), 0);
          assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), []); assert.equal(await state(page), undefined);
          await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page); assert.deepEqual(await state(page), saved);
          results.push({ name: "Stable isolation and v4 reload round trip", status: "PASS" });
        }
        healthy(); results.push({ name, status: "PASS" });
      } finally { await context.close(); }
    }
    if (!only) results.push(...await unavailableSources(browser, url), ...await cancellation(browser, url));
    if (!only || only === "commentary-boundaries") results.push(...await commentaryBoundaries(browser, url), ...await commentaryLoadFailures(browser, url));
    if (!only || only === "strong-occurrences") results.push(...await strongOccurrenceBoundaries(browser, url));
    assert(results.length > 0, "No citation scenarios executed");
    console.log(JSON.stringify({ suite: "Verified non-Reader Scripture citations", browser: "Microsoft Edge", status: "PASS", scope: only || "all", results }, null, 2));
    return results;
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await runStudyScriptureCitationInteractionTests();
