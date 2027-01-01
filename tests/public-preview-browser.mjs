import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { documents } from "./helpers/preview-edition.mjs";

// Intercept every request. Never serve a local edition, even when one is installed.
const app = new URL("../app/", import.meta.url);
const origin = "https://preview.invalid";
const browser = await chromium.launch({ channel: "msedge" });
try {
  const browserContext = await browser.newContext({ serviceWorkers: "block" });
  const page = await browserContext.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let status = 404;
  let missing = "/data/manifest.json";
  await browserContext.route("**/*", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (url.origin === origin) {
      if (path === missing && status !== 200) return route.fulfill({ status });
      if (Object.hasOwn(documents, "." + path)) return route.fulfill({ json: documents["." + path] });
      if (/^\/(index\.html|app\.js|styles[\w-]*\.css|src\/[\w/-]+(?:\.generated)?\.js|preview\/(index\.html|reader\.(js|css)|practice\.js))$/.test(path)) {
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
  const summary = page.getByRole("complementary", { name: /Word study/ });
  assert.ok(await summary.isVisible());
  const bounds = async selector => page.locator(selector).boundingBox();
  const editions = await bounds(".editions");
  assert.ok((await summary.boundingBox()).x >= editions.x + editions.width);
  const firstLight = page.getByRole("button", { name: "first light" });
  const water = page.locator('[data-word="water"]').last();
  const garden = page.locator('[data-word="garden"]').last();
  const popup = page.locator("#definition-popup");
  const mode = () => page.locator("#mode").innerText();
  assert.equal(await mode(), "Following");
  assert.ok(await page.locator("#cite").isDisabled());
  assert.deepEqual(await page.locator(".preview").allTextContents(), ["water", "water"]);
  assert.equal(await page.locator('[lang="he"][dir="rtl"]').innerText(), "מַיִם");
  assert.equal(await page.locator('[lang="grc"]').innerText(), "ὕδωρ");
  await firstLight.hover();
  assert.equal(await page.locator('[lang="grc"]').innerText(), "αὐγή");
  assert.equal(await page.locator('[lang="he"]').innerText(), "שַׁחַר");
  assert.ok(await popup.isHidden());
  await garden.focus();
  assert.equal(await page.locator("#word").innerText(), "Garden");
  await page.locator(".unlinked").first().hover();
  assert.ok(await page.locator("dl").isHidden());
  assert.equal(await page.locator('[lang="grc"]').textContent(), "");
  assert.match(await page.locator("#definition").innerText(), /No language data/);
  await water.click();
  assert.equal(await mode(), "Locked");
  assert.ok(await popup.isVisible());
  await water.click();
  assert.equal(await mode(), "Locked");
  await firstLight.hover();
  await garden.hover();
  await firstLight.focus();
  assert.equal(await page.locator("#word").innerText(), "Water");
  await page.locator("#cite").click();
  const lockedCitation = "The Garden 1:1 · Edition B · “water”";
  assert.equal(await page.locator("#citation").innerText(), lockedCitation);
  await garden.dispatchEvent("pointerenter");
  await garden.dispatchEvent("click");
  assert.equal(await page.locator("#citation").innerText(), lockedCitation);
  await page.keyboard.press("Escape");
  assert.equal(await mode(), "Locked");
  await garden.click();
  assert.equal(await page.locator("#word").innerText(), "Garden");
  await page.locator("#dismiss").click();
  assert.ok(await popup.isHidden());
  assert.equal(await mode(), "Locked");
  await page.locator("#clear").click();
  assert.equal(await mode(), "Following");
  await firstLight.hover();
  assert.match(await page.locator("#word").innerText(), /First light/);
  await page.getByRole("button", { name: "quiet" }).hover();
  assert.equal(await page.locator('[lang="he"]').textContent(), "");
  assert.ok(await page.locator("dl").isHidden());
  await water.click();
  await page.keyboard.press("Escape");
  assert.equal(await mode(), "Following");
  assert.ok(await popup.isHidden());
  await water.click();
  await page.locator("#first").click();
  assert.equal(await mode(), "Following");
  await firstLight.press("Space");
  assert.deepEqual(await pressed.allTextContents(), ["dawn", "first light"]);
  await page.setViewportSize({ width: 320, height: 640 });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(await fits());
  const stacked = await bounds(".editions");
  assert.ok((await summary.boundingBox()).y >= stacked.y + stacked.height);
  await page.getByRole("button", { name: "quiet" }).click();
  assert.deepEqual(await pressed.allTextContents(), ["quiet"]);
  assert.match(await page.locator("#comparison").innerText(), /no match/);
  assert.ok(await page.locator("dl").isHidden());
  assert.deepEqual(await storage(), { databases: [], local: [], session: [] });

  const find = async text => {
    const input = page.getByRole("searchbox");
    await input.fill(text);
    await input.press("Enter");
  };
  await find("Garden 1:1");
  assert.match(await page.locator("#search-result").innerText(), /both editions/);
  await find("missing");
  assert.match(await page.locator("#search-result").innerText(), /No match/);
  await find("מים");
  assert.deepEqual(await pressed.allTextContents(), ["water", "water"]);
  await find("FIRST LIGHT");
  assert.equal(await page.locator(":focus").innerText(), "first light");
  await page.locator("#cite").press("Enter");
  const citation = "The Garden 1:1 · Edition B · “first light”";
  assert.equal(await page.locator("#citation").innerText(), citation);
  const text = "First light describes the morning.";
  await page.locator("#note").fill(text);
  await page.getByRole("button", { name: "Save note" }).click();
  assert.equal(await page.locator(":focus").getAttribute("id"), "cite");
  await page.reload();
  assert.equal(await page.locator("#notes p").innerText(), text);
  await page.locator("#notes button").click();
  assert.equal(await page.locator(":focus").innerText(), "first light");
  assert.ok(await fits());

  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  const file = await download;
  const buffer = await readFile(await file.path());
  assert.deepEqual(JSON.parse(buffer).notes, [{ citation, text }]);
  const restored = await browserContext.newPage();
  restored.setDefaultTimeout(8000);
  restored.on("pageerror", error => errors.push(error.message));
  await restored.goto(origin + "/preview/index.html");
  assert.equal(await restored.locator("#notes li").count(), 0);
  const restore = async bytes => {
    const chooser = restored.waitForEvent("filechooser");
    await restored.locator("#restore").click();
    await (await chooser).setFiles({ name: file.suggestedFilename(), mimeType: "application/json", buffer: bytes });
  };
  await restore(buffer);
  assert.equal(await restored.locator("#notes p").innerText(), text);
  await restore(Buffer.from("{"));
  await restored.locator("#note-status").filter({ hasText: "Could not restore" }).waitFor();
  assert.equal(await restored.locator("#notes p").innerText(), text);
  // Simulate a failed write in this disposable page only. Keep the draft available to copy.
  await restored.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("Storage full", "QuotaExceededError"); };
  });
  await restored.getByRole("button", { name: "quiet" }).click();
  await restored.locator("#cite").click();
  await restored.locator("#note").fill("Keep this draft");
  await restored.getByRole("button", { name: "Save note" }).click();
  assert.match(await restored.locator("#save-error").innerText(), /Could not save/);
  assert.equal(await restored.locator("#note").inputValue(), "Keep this draft");
  await restored.keyboard.press("Escape");
  await restored.reload();
  assert.deepEqual(await restored.locator("#notes p").allTextContents(), [text]);
  await restored.goto(origin + "/preview/index.html?profile=lab");
  assert.equal(await restored.locator("#notes li").count(), 0);
  assert.equal(await restored.locator("#profile").innerText(), "Lab");
  await restored.evaluate(() => sessionStorage.setItem("bibleapp:fictional-garden-notes:lab", "{"));
  await restored.reload();
  await restored.getByRole("button", { name: "first light" }).click();
  assert.ok(await restored.locator("#cite").isDisabled());
  assert.ok(await restored.locator("#restore").isDisabled());
  assert.match(await restored.locator("#word").innerText(), /First light/);
  await restored.close();
  assert.deepEqual(await storage(), { databases: [], local: [], session: ["bibleapp:fictional-garden-notes:stable"] });
  await page.getByRole("link", { name: /Back to reader/ }).click();
  await welcome.waitFor();
  assert.ok(await fits());
  async function checkRecovery(profile) {
    await page.locator("#recoverStudy").click();
    await page.getByText("Saved study", { exact: true }).waitFor();
    assert.equal(await page.locator(".user-data-panel").getAttribute("data-feature-profile"), profile);
    assert.equal(await page.locator("#homeButton").isVisible(), false, "Home needs a loaded edition");
    assert.ok(await page.locator(".app-shell").isHidden());
    assert.ok(await page.locator("#bookPickerButton").isHidden());
    assert.ok(await page.locator("#recoveryTitle").evaluate(el => el === document.activeElement));
    assert.ok(await fits());
    await page.getByText("Advanced backup options", { exact: true }).click();
    assert.ok(await fits());
    await page.getByText("Show or copy backup JSON", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".export-textarea")?.value);
    const backup = await page.locator(".export-textarea").inputValue();
    assert.equal(JSON.parse(backup).kind, "bibleapp:user-data");
    await page.getByText("Paste backup JSON", { exact: true }).click();
    await page.getByLabel("Backup JSON to import").fill(backup);
    await page.getByRole("button", { name: "Preview replacement" }).click();
    assert.match(await page.locator(".import-status").innerText(), /Replacement would leave/);
    await page.getByRole("button", { name: "Merge backup" }).click();
    await page.locator(".import-status.success").waitFor();
    await page.getByRole("button", { name: "Back to welcome" }).click();
    await welcome.waitFor();
    assert.deepEqual(errors, []);
  }

  await checkRecovery("stable");
  assert.deepEqual((await storage()).databases.map(db => db.name), ["bibleapp"]);

  for (const [profile, path] of [["lab", "/data/package-manifest.json"], ["stable", "/data/distribution-manifest.json"]]) {
    missing = path;
    const context = "?profile=" + profile + "#/read/sample/garden/1/1";
    const before = await storage();
    await page.goto(origin + "/index.html" + context);
    await welcome.waitFor();
    await page.locator("#editionWelcome a").click();
    await page.getByRole("link", { name: /Back to reader/ }).click();
    await welcome.waitFor();
    assert.equal(page.url(), origin + "/index.html" + context);
    assert.deepEqual(await storage(), before);
    await checkRecovery(profile);
    assert.equal(page.url(), origin + "/index.html" + context);
    assert.deepEqual((await storage()).databases.map(db => db.name).sort(), ["bibleapp", "bibleapp-lab"]);
  }

  status = 503;
  await page.locator("#retryEdition").click();
  await page.locator(".error-state").waitFor();
  assert.ok(await welcome.isHidden());
  assert.ok(await page.locator("#homeButton").isHidden());

  status = 200;
  await page.locator("#retryEdition").click();
  await page.locator("#chapterContent").filter({ hasText: "A fictional garden." }).waitFor();
  assert.ok(await welcome.isHidden());
  await page.locator("#showMyData").click();
  await page.locator("#detailContent .user-data-panel").waitFor();
  assert.deepEqual(errors, []);
  console.log("Edge passed practice search, citations, reload, export, restore, profile isolation, recovery and normal reading.");
} finally {
  await browser.close();
}
