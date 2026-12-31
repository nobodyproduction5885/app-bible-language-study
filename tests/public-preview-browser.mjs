import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { documents } from "./helpers/preview-edition.mjs";

// Intercept every request. Never serve a local edition, even when one is installed.
const app = new URL("../app/", import.meta.url);
const origin = "https://preview.invalid";
const browser = await chromium.launch({ channel: "msedge" });
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let status = 404;
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (url.origin === origin) {
      if (path === "/data/manifest.json" && status !== 200) return route.fulfill({ status });
      if (Object.hasOwn(documents, "." + path)) return route.fulfill({ json: documents["." + path] });
      if (/^\/(index\.html|app\.js|styles[\w-]*\.css|src\/[\w/-]+(?:\.generated)?\.js|preview\/(index\.html|reader\.(js|css)))$/.test(path)) {
        const contentType = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
        return route.fulfill({ body: await readFile(new URL(path.slice(1), app)), contentType: contentType + "; charset=utf-8" });
      }
    }
    errors.push("Unexpected request");
    return route.abort();
  });

  const storage = () => page.evaluate(async () => ({
    databases: await indexedDB.databases(), local: Object.keys(localStorage), session: Object.keys(sessionStorage),
  }));
  const welcome = page.locator("#editionWelcome");
  await page.goto(origin + "/index.html");
  await welcome.waitFor();
  assert.equal(await page.locator(":focus").getAttribute("id"), "editionTitle");
  assert.deepEqual(await storage(), { databases: [], local: [], session: [] });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.waitForURL(origin + "/preview/index.html");
  const pressed = page.locator('button[aria-pressed="true"]');
  assert.deepEqual(await pressed.allTextContents(), ["water", "water"]);
  assert.equal(await page.locator('[lang="he"][dir="rtl"]').innerText(), "מַיִם");
  assert.equal(await page.locator('[lang="grc"]').innerText(), "ὕδωρ");
  await page.getByRole("button", { name: "first light" }).press("Space");
  assert.deepEqual(await pressed.allTextContents(), ["dawn", "first light"]);
  await page.setViewportSize({ width: 320, height: 640 });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(await fits());
  await page.getByRole("button", { name: "quiet" }).click();
  assert.deepEqual(await pressed.allTextContents(), ["quiet"]);
  assert.match(await page.locator("#comparison").innerText(), /no match/);
  assert.ok(await page.locator("dl").isHidden());
  assert.deepEqual(await storage(), { databases: [], local: [], session: [] });
  await page.getByRole("link", { name: /Back to reader/ }).click();
  await welcome.waitFor();
  assert.ok(await fits());
  await page.locator("#recoverStudy").click();
  await page.getByText("Saved study", { exact: true }).waitFor();
  assert.ok((await storage()).databases.length > 0);

  await page.reload();
  await welcome.waitFor();
  status = 503;
  await page.locator("#retryEdition").click();
  await page.locator(".error-state").waitFor();
  assert.ok(await welcome.isHidden());

  status = 200;
  await page.goto(origin + "/index.html?fixture=ready#/read/sample/garden/1");
  await page.locator("#chapterContent").filter({ hasText: "A fictional garden." }).waitFor();
  assert.ok(await welcome.isHidden());
  assert.deepEqual(errors, []);
  console.log("Edge passed demo, keyboard, narrow layout, storage, recovery, retry and normal reader checks.");
} finally {
  await browser.close();
}
