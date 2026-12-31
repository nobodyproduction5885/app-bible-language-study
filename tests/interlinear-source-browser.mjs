// Run in a fresh Edge context. Serve only the shell and application modules.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const app = new URL("../app/", import.meta.url);
const origin = "https://reader.invalid";
const shell = (await readFile(new URL("index.html", app), "utf8"))
  .replace(/<script\b[^>]*><\/script>/gi, "");
const browser = await chromium.launch({ channel: "msedge" });
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: shell });
    if (/^\/src\/[\w/-]+\.js$/.test(url.pathname)) {
      const body = await readFile(new URL(url.pathname.slice(1), app));
      return route.fulfill({ contentType: "text/javascript", body });
    }
    return route.abort();
  });

  async function openPassage() {
    await page.goto(origin);
    await page.evaluate(async () => {
      const { initStores } = await import("/src/stores.js");
      const { beginDetailIntent } = await import("/src/dom.js");
      const { createWordMeaningControl } = await import("/src/word-meaning.js");
      const { createInterlinearTranslationViews } = await import("/src/views/interlinear-translation-view.js");
      const token = [1, "αλφα", "", "", "G1", 1, "fixture", "sample", "greek"];
      const state = {
        chapter: "1", bookId: "john", translationId: "bsb", manifest: {},
        verseBook: { chapters: { 1: { 1: "A fictional fixture." } } },
        interlinear: { chapters: { 1: { 1: [token] } } },
      };
      await initStores(state);
      const ctx = {
        state, currentReference: () => "Fixture 1:1",
        canUseCapability: id => id === "interlinear",
        isFeatureEnabled: id => id !== "study-marks",
        detailViews: {
          renderTargetTagBadges: () => null,
          renderStudyMarksTrigger: () => document.createElement("span"),
          renderWordMeaningControl: options => createWordMeaningControl({ state, ...options }),
        },
      };
      const views = createInterlinearTranslationViews(ctx, { appendLanguageBreakdown() {} });
      // An intent created by the reader must still be current inside the view.
      await views.showInterlinearVerse("Fixture 1:1", "1", { detailIntent: beginDetailIntent() });
    });
    await page.locator(".interlinear-token .word-meaning-trigger").click();
    await page.locator(".word-meaning-other").click();
    return page.locator(".word-meaning-custom-input");
  }

  const input = await openPassage();
  assert.equal(await input.inputValue(), "");
  await input.fill("fictional meaning");
  await page.locator(".word-meaning-save").click();
  const reopened = await openPassage();
  assert.equal(await reopened.inputValue(), "fictional meaning");
  assert.deepEqual(errors, []);
  console.log("Interlinear token edit survived reopening in Edge.");
} finally {
  await browser.close();
}
