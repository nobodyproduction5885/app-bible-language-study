// Test the backup controls with invented metadata only.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../app/tools/serve-app.mjs";

const { server, url } = await startStaticAppServer({ port: 0 });
let browser;
try {
  browser = await chromium.launch({ channel: "msedge" });
  const page = await browser.newPage({ viewport: { width: 360, height: 600 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.route(url + "/fixture", route => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><html data-theme="dark"><link rel="stylesheet" href="/styles.css"><body></body></html>',
  }));
  await page.goto(url + "/fixture");
  await page.evaluate(async () => {
    const { backupSection } = await import("/src/views/backup-history.js");
    window.calls = [];
    const latest = { time: "2026-01-04T12:00:00Z", name: "latest" };
    const prior = { time: "2026-01-02T12:00:00Z", name: "prior" };
    const versions = { Notes: [latest, prior], Settings: [prior] };
    document.body.replaceChildren(backupSection(async request => {
      window.calls.push(request);
      if (request.action === "list") return { locations: [
        { source: "primary", versions, state: "ready", checked: latest.time },
        { source: "secondary", versions: { Notes: [], Settings: [] }, state: "unavailable" },
        { source: "cloud", versions, state: "synced", checked: latest.time },
      ] };
      if (request.action === "restore") throw new Error("Newer copy found");
      if (request.kind === "Notes" && request.source === "cloud") {
        await new Promise(resolve => { window.delayed = resolve; });
      }
      return { time: prior.time, same: request.name === "latest", digest: request.kind + request.name,
        stats: { passage_writeups: 4, passage_writeup_drafts: 2, token_renderings: 3, verse_drafts: 1 } };
    }));
  });
  const find = name => page.getByRole("button", { name, exact: true });
  const fits = async selector => assert(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth));
  await fits(".bh");
  assert.equal(await page.locator("tbody tr").count(), 3);
  await page.getByText("Last checks").click();
  assert.equal(await page.locator(".bh-checks > div").count(), 3);
  await find("Refresh").click();
  await find("View backup history").click();
  await page.getByText("Already in use").waitFor();
  assert(await find("Review restore").isDisabled());
  await fits(".bh-dialog");
  await page.getByLabel("Saved version").selectOption("prior");
  await page.getByText(/4 write-ups/).waitFor();
  await find("Review restore").click();
  await find("Back").click();
  assert.equal(await page.evaluate(() => window.calls.some(x => x.action === "restore")), false);
  await page.getByLabel("Backup location").selectOption("cloud");
  await find("Settings").click();
  await page.evaluate(() => window.delayed());
  await page.getByText(/Theme, word highlights/).waitFor();
  await find("Review restore").click();
  await page.getByText(/Notes and drafts will stay/).waitFor();
  await find("Restore and restart").click();
  await page.getByText("Newer copy found").waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)),
    { action: "restore", source: "cloud", kind: "Settings", name: "prior", digest: "Settingsprior" });
  await page.keyboard.press("Escape");
  await page.locator(".bh-dialog").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Backup controls, preview, confirmation and stale responses passed.");
} finally {
  await browser?.close();
  server.close();
}
