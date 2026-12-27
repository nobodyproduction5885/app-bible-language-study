#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createReaderHelpPreferences, readerHelpStorageKey, READER_DECORATION_STORAGE_KEY, READER_DECORATION_MODES, normalizeReaderDecorationMode } from "../app/src/reader-preferences.js";
import { READER_HELP_REVISION, READER_HELP_TIPS, readerHelpTopicForView } from "../app/src/reader-help.js";

function fixture(initial = {}) {
  const values = new Map(Object.entries(initial));
  const writes = [];
  return { values, writes, storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => { writes.push({ key, value }); values.set(key, value); } } };
}
const stableKey = readerHelpStorageKey("stable");

test("word highlights retain the compatibility key, four values and default", () => {
  assert.equal(READER_DECORATION_STORAGE_KEY, "bibleAppReaderWordDecoration");
  assert.deepEqual(READER_DECORATION_MODES, ["always", "off", "verse", "word"]);
  for (const mode of READER_DECORATION_MODES) assert.equal(normalizeReaderDecorationMode(mode), mode);
  for (const value of [null, "", "hidden", {}, "ALWAYS"]) assert.equal(normalizeReaderDecorationMode(value), "always");
});
test("catalog is six bounded offline topics with stable IDs and an explicit revision", () => {
  assert.equal(READER_HELP_REVISION, 4);
  assert.equal(READER_HELP_TIPS.length, 6);
  assert.equal(new Set(READER_HELP_TIPS.map(tip => tip.id)).size, 6);
  assert(READER_HELP_TIPS.every(tip => /^[a-z-]+$/.test(tip.id) && tip.title && tip.text.length < 150));
  assert.equal(readerHelpTopicForView("writeups"), "writeups");
  assert.equal(readerHelpTopicForView("strongs"), "source-words");
  assert.equal(readerHelpTopicForView("language-study"), "source-words");
  assert.match(READER_HELP_TIPS.find(tip => tip.id === "source-words")?.text || "", /not verified source-text order/);
  assert.equal(readerHelpTopicForView("tags"), "study-marks");
  assert.equal(readerHelpTopicForView("unknown"), "study-preview");
});
test("initialization reads without writing or probing storage", () => {
  const { storage, writes } = fixture();
  const prefs = createReaderHelpPreferences({ profileId: "stable", getStorage: () => storage });
  assert.deepEqual(prefs.snapshot().value, { version: 1, showTips: true, dismissedTipIds: [] });
  assert.equal(prefs.snapshot().persistence, "available");
  assert.deepEqual(writes, []);
});
test("dismissal, show-tips and reset survive reload without touching study or appearance keys", () => {
  const other = { bibleAppReaderWordDecoration: "word", "bibleapp:translation-workspace:v1": "untouched" };
  const { storage, values, writes } = fixture(other);
  const prefs = createReaderHelpPreferences({ profileId: "stable", getStorage: () => storage });
  prefs.dismissTip("source-words"); prefs.setShowTips(false);
  const restored = createReaderHelpPreferences({ profileId: "stable", getStorage: () => storage });
  assert.deepEqual(restored.snapshot().value, { version: 1, showTips: false, dismissedTipIds: ["source-words"] });
  restored.resetTips();
  assert.deepEqual(JSON.parse(values.get(stableKey)), { version: 1, showTips: true, dismissedTipIds: [] });
  assert(writes.every(row => row.key === stableKey));
  for (const [key, value] of Object.entries(other)) assert.equal(values.get(key), value);
});
test("Stable and Lab Help preferences remain separate on shared storage", () => {
  const { storage } = fixture();
  const stable = createReaderHelpPreferences({ profileId: "stable", getStorage: () => storage });
  const lab = createReaderHelpPreferences({ profileId: "lab", getStorage: () => storage });
  assert.notEqual(stable.snapshot().key, lab.snapshot().key);
  stable.dismissTip("writeups"); lab.setShowTips(false);
  assert.deepEqual(createReaderHelpPreferences({ profileId: "stable", getStorage: () => storage }).snapshot().value, { version: 1, showTips: true, dismissedTipIds: ["writeups"] });
  assert.deepEqual(createReaderHelpPreferences({ profileId: "lab", getStorage: () => storage }).snapshot().value, { version: 1, showTips: false, dismissedTipIds: [] });
  assert.throws(() => readerHelpStorageKey("unresolved"), TypeError);
});
for (const [label, raw] of [
  ["malformed", "{broken"], ["future", '{"version":2,"showTips":false,"dismissedTipIds":[]}'],
  ["unknown field", '{"version":1,"showTips":true,"dismissedTipIds":[],"ownerFuture":"keep"}'],
  ["unknown tip", '{"version":1,"showTips":true,"dismissedTipIds":["future-topic"]}'],
  ["duplicate tip", '{"version":1,"showTips":true,"dismissedTipIds":["writeups","writeups"]}'],
]) test(`${label} bytes are preserved while choices remain usable in session memory`, () => {
  const { storage, values, writes } = fixture({ [stableKey]: raw });
  const prefs = createReaderHelpPreferences({ profileId: "stable", getStorage: () => storage });
  prefs.dismissTip("writeups"); prefs.setShowTips(false);
  assert.deepEqual(prefs.snapshot().value, { version: 1, showTips: false, dismissedTipIds: ["writeups"] });
  assert.equal(prefs.snapshot().persistence, "session");
  prefs.resetTips();
  assert.equal(values.get(stableKey), raw);
  assert.deepEqual(writes, []);
});
test("missing, throwing getter/read/write storage uses bounded memory without a saved claim", () => {
  for (const getStorage of [() => null, () => { throw Error("denied"); }, () => ({ getItem() { throw Error("denied"); }, setItem() { throw Error("unexpected write"); } }), () => ({ getItem() { return null; }, setItem() { throw Error("quota"); } })]) {
    const prefs = createReaderHelpPreferences({ profileId: "stable", getStorage });
    prefs.dismissTip("writeups"); prefs.setShowTips(false);
    assert.equal(prefs.snapshot().persistence, "session");
    assert.deepEqual(prefs.snapshot().value.dismissedTipIds, ["writeups"]);
  }
});
test("snapshots cannot mutate the saved/session state and unknown commands cannot write", () => {
  const { storage, writes } = fixture();
  const prefs = createReaderHelpPreferences({ profileId: "stable", getStorage: () => storage });
  prefs.snapshot().value.dismissedTipIds.push("writeups");
  assert.deepEqual(prefs.snapshot().value.dismissedTipIds, []);
  assert.throws(() => prefs.dismissTip("unknown"), TypeError);
  assert.throws(() => prefs.setShowTips("false"), TypeError);
  assert.deepEqual(writes, []);
});
test("suppressed hover hints leave every catalog topic available for an explicit request", () => {
  const { storage } = fixture();
  const prefs = createReaderHelpPreferences({ profileId: "stable", getStorage: () => storage });
  for (const tip of READER_HELP_TIPS) prefs.dismissTip(tip.id);
  prefs.setShowTips(false);
  assert.equal(prefs.snapshot().value.dismissedTipIds.length, 6);
  assert.equal(READER_HELP_TIPS.length, 6);
  assert(READER_HELP_TIPS.every(tip => tip.title && tip.text));
  prefs.resetTips();
  assert.deepEqual(prefs.snapshot().value, { version: 1, showTips: true, dismissedTipIds: [] });
});
test("Settings and contextual Help preserve existing context/event boundaries", async () => {
  const read = name => readFile(new URL(`../${name}`, import.meta.url), "utf8");
  const [html, app, settings, picker, portrait] = await Promise.all([
    read("app/index.html"), read("app/app.js"), read("app/src/reader-settings.js"), read("app/src/reader-picker-flow.js"), read("app/src/portrait-workspace.js"),
  ]);
  assert.equal((html.match(/id="readerDecorationMode"/g) || []).length, 1);
  for (const id of ["readerSettingsPanel", "readerContextHelp"]) {
    assert.equal((html.match(new RegExp(`id="${id}"`, "g")) || []).length, 1);
    assert.match(html, new RegExp(`id="${id}"[^>]+popover="auto"[^>]+aria-modal="false"`));
    assert(picker.includes(`"#${id}"`), `${id} must preserve frozen Reader selection.`);
  }
  assert.match(app, /profileId: platform\.profile\.id/);
  assert(app.includes('event.target.closest?.("#readerSettingsPanel, #readerContextHelp")'));
  assert(app.includes('document.querySelector("#readerSettingsPanel:popover-open, #readerContextHelp:popover-open")'));
  assert.match(app, /event\.relatedTarget\?\.closest\?\.\("[^"]*#readerContextHelp/,
    "Touch compatibility mouseout into Help must preserve the Reader word.");
  assert(portrait.includes('document.querySelector("#readerSettingsPanel:popover-open, #readerContextHelp:popover-open")'),
    "Both active surfaces must own keyboard navigation above the mobile drawer.");
  assert.match(settings, /overlay-coordinator\.js/);
  assert.match(settings, /helpInvoker\.closest\("#readerSettingsPanel, #detailPane"\)/,
    "Contextual Help must use Settings or Study as its clipping boundary.");
  assert.match(settings, /if \(!host\) \{ closeHelp\(\); return; \}/,
    "Detached or unsupported Help invokers must not fall back over the Reader.");
  assert.match(settings, /helpStudyContent !== find\("#detailContent"\)\?\.firstElementChild/,
    "Persistent Study Help must dismiss when its displayed content node is replaced.");
  assert.match(settings, /helpStudyContent = invoker\.closest\("#detailPane"\)/,
    "Help must capture the true Study content owner, not just its stable header button.");
  assert.match(settings, /document\.addEventListener\("detail:updated", positionHelp\)/,
    "Study replacement must use the existing detail lifecycle rather than an observer.");
  assert.match(settings, /if \(options\.restoreFocus && helpOpen\(\)\) \{[\s\S]*?closeHelp\(options\);[\s\S]*?if \(isOpen\(\)\) activateOverlay\(owner\);/,
    "Escape closes child Help and restores the surviving Settings overlay owner.");
});
test("one Help preference owner projects optional hover hints without hiding manual Help", async () => {
  const read = name => readFile(new URL(`../app/src/${name}`, import.meta.url), "utf8");
  const [settings, buttons, catalog] = await Promise.all([
    read("reader-settings.js"), read("reader-help-button.js"), read("reader-help.js"),
  ]);
  assert.equal((settings.match(/createReaderHelpPreferences\s*\(/g) || []).length, 1,
    "Settings and contextual Help must share one profile preference instance.");
  assert.match(settings, /configureReaderHelpButtons\(id => \{[\s\S]*?value\.showTips && !value\.dismissedTipIds\.includes\(id\)/);
  assert.match(buttons, /button\.title = showCue\(tip\.id\) \? tip\.title : "Help"/); 
  assert.match(buttons, /button\.textContent !== "\?"/);
  assert(buttons.includes('button.setAttribute("aria-label", `Help: ${tip.title}`);'),
    "Icon Help must retain its topic-specific accessible label.");
  assert(!/button\.(?:hidden|disabled|inert)\s*=/.test(buttons),
    "Hiding hover hints must never hide the explicit Help button.");
  assert(!/createReaderHelpPreferences|localStorage|sessionStorage/.test(buttons),
    "Help renderers must use the shared projection rather than a second preference store.");
  const openHelp = settings.match(/function openHelp\(invoker, id\) \{([\s\S]*?)\n  \}/)?.[1];
  assert(openHelp && !/showTips|dismissedTipIds/.test(openHelp),
    "An explicit Help request must remain available when suggested labels are hidden.");
  for (const [name, source] of [["Settings", settings], ["Help buttons", buttons], ["Help catalog", catalog]]) {
    assert(!/\bfetch\s*\(|XMLHttpRequest|\bWebSocket\s*\(|https?:\/\//.test(source), `${name} must remain offline.`);
    assert(!/new\s+(?:MutationObserver|ResizeObserver|IntersectionObserver)\s*\(/.test(source),
      `${name} must reuse existing render/lifecycle hooks without another observer.`);
  }
});

test("one accessible Study Help icon and no redundant pronunciation dialog are owned by the current UI", async () => {
  const html = await readFile(new URL("../app/index.html", import.meta.url), "utf8");
  const help = await readFile(new URL("../app/src/reader-help-button.js", import.meta.url), "utf8");
  const language = await readFile(new URL("../app/src/language-tooltips.js", import.meta.url), "utf8");
  const header = html.match(/<div class="detail-header">[\s\S]*?<div id="detailWorkspace"/)?.[0] || "";
  assert.equal((header.match(/data-reader-help-topic="/g) || []).length, 1);
  assert.match(header, /data-reader-help-topic="study-preview"[^>]*>\?<\/button>/);
  assert.match(html, /id="readerSettingsButton"[^>]*aria-label="Settings"[^>]*><span class="settings-gear-icon"/);
  assert.match(help, /button\.textContent !== "\?"/);
  assert(!language.includes("export function createTransliterationGuide("));
  assert(language.includes("export function createTransliterationSymbolHints("));
});
