// Exercise the actual local edition with an isolated origin and disposable notes.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { startPairedReader } from "../scripts/serve-berean.mjs";

const { server, url } = await startPairedReader();
const browser = await chromium.launch({ channel: "msedge" });
try {
  const page = await browser.newPage({ viewport: { width: 1300, height: 850 }, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("response", r => { if (!r.ok()) errors.push(r.status() + " " + r.url()); });
  page.on("request", r => { if (!r.url().startsWith(url + "/") && !r.url().startsWith("data:")) errors.push("External request"); });
  page.setDefaultTimeout(6000);
  const f = selector => page.locator(selector);
  const row = verse => f('.verse-row[data-verse="' + verse + '"]');
  const word = (verse, tid, id, n = 0) => row(verse)
    .locator('.sc-word[data-translation="' + tid + '"][data-strong-code="' + id + '"]').nth(n);
  const mode = async label => assert.ok((await f("#detailModeStatus").innerText()).startsWith(label));
  const go = async ref => {
    await page.goto(url + "/#/read/" + ref, { waitUntil: "networkidle" });
    await f(".sc-word").first().waitFor();
  };
  const study = async (v, tid, code, n = 0) => {
    await word(v, tid, code, n).click();
    await f("dialog[open] .sc-code").filter({ hasText: code }).waitFor();
    await mode("Locked");
    assert.equal(await f(".verse-row .sc-selected").count(), 1);
  };
  const close = async () => {
    await f(".sc-close").click();
    await mode("Locked");
  };
  const following = async () => {
    await f('.detail-pane[data-hover-locked="false"]').waitFor();
    await mode("Following");
    assert.equal(await f(".verse-row :is(.sc-selected,.sc-match,.sc-alternative)").count(), 0);
  };
  await go("bsb/psalms/23");
  const shepherd = word(1, "kjv", "H7462");
  await shepherd.hover();
  await f(".ws-definition").filter({ hasText: "tend a flock" }).waitFor();
  await mode("Following");
  assert.equal(await f(".ws-lemma bdi").getAttribute("lang"), "he");
  assert.equal(await f("dialog[open],.ws-cite").count(), 0);
  await word(1, "bsb", "H3068").focus();
  await f(".ws-code").filter({ hasText: "H3068" }).waitFor();
  await row(1).locator(".comparison-body .sc-unlinked").last().hover();
  await f(".ws-unavailable").waitFor();
  assert.equal(await f(".ws-lemma").count(), 0);
  await study(1, "kjv", "H7462");
  assert.equal(await f(".sc-comparison .sc-match").innerText(), "is my shepherd");
  await f(".sc-grammar summary").click();
  await f(".sc-grammar").filter({ hasText: "Participle" }).waitFor();
  await close();
  await word(1, "bsb", "H3068").hover();
  await word(1, "bsb", "H3068").focus();
  assert.equal(await f(".ws-word").innerText(), "shepherd");
  await study(1, "kjv", "H7462");
  await close();
  await study(1, "bsb", "H3068");
  await close();
  assert.equal(await f(".ws-word").innerText(), "The LORD");
  await f(".pair-heading").click();
  await following();
  await word(1, "bsb", "H7462").press("Enter");
  await f(".sc-dialog[open]").waitFor();
  await page.keyboard.press("Escape");
  await following();

  // Exercise both reference examples in the actual Word Study side panel.
  await go("bsb/2_timothy/2");
  await word(1, "bsb", "G2424").hover();
  await f(".ws-summary").filter({ hasText: "Dative Masculine Singular" }).waitFor();
  assert.equal(await f(".ws-lemma bdi").innerText(), "Ἰησοῦς");
  assert.equal(await f(".ws-parsing").innerText(), "N-DMS");
  assert.equal(await f(".ws-form bdi").innerText(), "Ἰησοῦ");
  assert.doesNotMatch(await f(".ws-summary").innerText(), /Phonetic spelling/);
  assert.equal(await f(".ws-letters > div").count(), 6);
  assert.match(await f(".ws-marks").innerText(), /Smooth breathing/);
  assert.match(await f(".ws-marks").innerText(), /Circumflex/);
  await study(1, "bsb", "G2424");
  await close();
  await f(".ws-summary .ws-related").filter({ hasText: "H3091" }).click();
  const entry = id => f(".sc-dialog[open] .sc-code").filter({ hasText: id }).waitFor();
  await entry("H3091");
  await close();
  assert.equal(await f(".ws-word").innerText(), "Jesus");
  await f(".ws-uses button").filter({ hasText: "KJV" }).click();
  await entry("G2424");
  assert.equal(await f(".sc-totals").innerText(), "974 uses in 934 verses");
  assert.equal(await f(".sc-version[aria-pressed=true]").innerText(), "KJV");
  await close();
  await f(".ws-panel .ws-neighbors button").filter({ hasText: "Next G2425" }).click();
  await entry("G2425");
  await f(".sc-entry .ws-neighbors button").filter({ hasText: "Previous G2424" }).click();
  await entry("G2424");
  await f(".sc-input").fill("G3202");
  await f(".sc-input").press("Enter");
  await entry("G3202");
  await f(".sc-entry .ws-neighbors button").filter({ hasText: "Next G3303" }).click();
  await entry("G3303");
  await close();
  await go("bsb/genesis/1");
  await word(1, "bsb", "H7225").focus();
  await f(".ws-summary").filter({ hasText: "ray-sheeth" }).waitFor();
  assert.equal(await f(".ws-lemma bdi").getAttribute("dir"), "rtl");
  assert.match(await f(".ws-summary").innerText(), /Noun - feminine singular/);
  assert.match(await f(".ws-summary").innerText(), /H7218/);
  assert.match(await f(".ws-summary").innerText(), /principal thing/);
  assert.equal(await f(".ws-letters").getAttribute("dir"), "rtl");
  assert.equal(await f(".ws-letters > div").count(), 5);
  await go("bsb/daniel/2");
  await word(4, "bsb", "H4430").focus();
  await f(".ws-code").filter({ hasText: "Aramaic" }).waitFor();
  assert.equal(await f(".ws-lemma bdi").getAttribute("lang"), "arc");

  await go("bsb/genesis/1");
  await word(27, "bsb", "H6754", 1).click();
  await f(".sc-code").filter({ hasText: "H6754" }).waitFor();
  assert.match(await f(".sc-context").innerText(), / · image$/);
  assert.deepEqual(await row(27).locator(".sc-selected").allTextContents(), ["in His", "image"]);
  assert.equal(await row(27).locator(".sc-match").getAttribute("data-token-index"), "4");
  assert.equal(await f(".sc-comparison .sc-selected").count(), 2);
  await close();
  await study(27, "kjv", "H6754");
  assert.deepEqual(await row(27).locator(".sc-match").allTextContents(), ["in His", "image"]);
  assert.match(await f(".ws-pair").innerText(), /in His … image/);
  await close();

  await go("bsb/john/1");
  await word(1, "kjv", "G3056").focus();
  await f(".ws-lemma bdi").filter({ hasText: "λόγος" }).waitFor();
  await study(1, "kjv", "G3056", 1);
  assert.match(await f(".sc-comparison").innerText(), /Match 2 of 3/);
  assert.equal(await row(1).locator(".sc-match").getAttribute("data-token-index"), "8");
  assert.equal(await row(1).locator(".sc-alternative").count(), 2);
  assert.equal(await f(".sc-origin .sc-related").innerText(), "G3004");
  await f(".sc-translations summary").click();
  await f(".sc-samples").nth(1).waitFor();
  assert.deepEqual(await f(".sc-samples .sc-edition").allTextContents(), ["BSB", "KJV"]);
  await close();
  await f("#clearDetail").click();
  await following();
  await study(1, "kjv", "G2258");
  assert.equal(await f(".verse-row .sc-match").count(), 0);
  assert.match(await f(".sc-comparison").innerText(), /No BSB wording is tagged G2258/);
  await f(".sc-grammar summary").click();
  await f(".sc-grammar").filter({ hasText: "No BSB form" }).waitFor();
  await close();
  await page.keyboard.press("Escape");
  await following();

  await go("bsb/john/3");
  await study(16, "bsb", "G622");
  assert.deepEqual(await row(16).locator(".sc-match").allTextContents(), ["should", "perish"]);
  assert.match(await f(".sc-comparison").innerText(), /one-to-one/);
  await close();
  await study(16, "bsb", "G3439");
  assert.equal(await row(16).locator(".sc-match").innerText(), "only begotten");
  await close();
  await study(16, "kjv", "G3439");
  assert.equal(await row(16).locator(".sc-match").innerText(), "one and only");
  await close();
  await word(16, "bsb", "G25").hover();
  await f(".ws-cite").click();
  const body = f('.passage-writeup-form textarea[name="body"]');
  await f(".passage-writeup-status").filter({ hasText: "verified in KJV" }).waitFor();
  const quote = "“only begotten” · KJV John 3:16 · G3439\n\n";
  assert.equal(await body.inputValue(), quote);
  await body.fill(quote + "Study this later.");
  await word(16, "bsb", "G25").hover();
  await word(16, "kjv", "G25").focus();
  assert.equal(await body.inputValue(), quote + "Study this later.");
  assert.match(await f(".passage-writeup-form").innerText(), /John 3:16 \[KJV\]/);
  await f('.passage-writeups-view[data-draft-status="persisted"]').waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await go("kjv/john/1");
  await study(1, "bsb", "G3056");
  assert.equal(await row(1).locator(".sc-match").getAttribute("data-translation"), "kjv");
  assert.ok(await f(".sc-dialog").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await f(".sc-cite").click();
  await f(".passage-writeup-status").filter({ hasText: "verified in BSB" }).waitFor();
  assert.equal(await body.inputValue(), "“Word” · BSB John 1:1 · G3056\n\n");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.argv.includes("--all-links")) {
    const stats = await page.evaluate(async () => {
      const { studySource } = await import("/src/paired-words.js");
      const read = async name => (await fetch("/data/" + name + ".json")).json();
      const result = { bsb: 0, kjv: 0, shared: 0, unmatched: 0 };
      for (const { id: bookId } of (await read("manifest")).books) {
        const books = await Promise.all(["bsb", "kjv"].map(tid => read("verses/" + tid + "/" + bookId)));
        for (const verseBook of books) {
          const companion = books.find(book => book !== verseBook);
          const translationId = verseBook.translation.id;
          for (const [chapter, verses] of Object.entries(verseBook.word_links)) {
            const state = { bookId, chapter, verseBook, companion };
            for (const [verse, links] of Object.entries(verses)) {
              const peer = companion.word_links[chapter][verse];
              for (const [start, end, code, index] of links) {
                const source = studySource(state, { translationId, verse, index, code, start });
                const [own, other] = source.lines;
                const expected = peer.filter(row => row[2] === code);
                const marked = other.links.filter(link => link.css === "sc-match");
                if (source.word !== verseBook.chapters[chapter][verse].slice(start, end) ||
                    source.start !== start || source.end !== end ||
                    !own.links.some(link => link.start === start && link.css === "sc-selected") ||
                    Boolean(expected.length) !== Boolean(marked.length) ||
                    marked.some(link => !expected.some(row => row[0] === link.start && row[1] === link.end))) {
                  throw new Error([translationId, bookId, chapter, verse, code, start].join(" "));
                }
                result[translationId]++;
                result[marked.length ? "shared" : "unmatched"]++;
              }
            }
          }
        }
      }
      return result;
    });
    assert.equal(stats.bsb, 379143);
    assert.equal(stats.kjv, 349308);
    console.log("Checked every linked English range", stats);
  }
  assert.deepEqual(errors, []);
  console.log("Word Study passed both directions, repeated and missing tags, hover, focus, locking, unlocking, sections and verified citations from either edition.");
} finally {
  await browser.close();
  server.close();
}
