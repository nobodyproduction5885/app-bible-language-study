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
    const run = stage => {
      const done = time => ({ state: "done", finished: time });
      return { started: latest.time, locations: {
        primary: stage === 0 ? { state: "waiting" } : done(latest.time),
        secondary: stage === 0 ? { state: "waiting" } : done("2026-01-04T12:00:02Z"),
        cloud: stage === 0 ? { state: "waiting" } : stage === 1 ?
          { state: "syncing" } : done("2026-01-04T12:00:05Z"),
      } };
    };
    window.mount = () => document.body.replaceChildren(backupSection(async request => {
      window.calls.push(request);
      if (request.action === "backup") {
        window.stage = 1;
        return { ready: true, manual: run(0) };
      }
      if (request.action === "list") return { manual: window.stage ? run(window.stage) : null, locations: [
        { source: "primary", versions, state: "ready", checked: latest.time },
        { source: "secondary", versions: { Notes: [], Settings: [] }, state: "unavailable" },
        { source: "cloud", versions: window.stage ?
          { Notes: versions.Notes, Settings: [latest, prior] } : versions,
          state: window.stage ? "pending" : "synced", checked: window.checkTime || prior.time },
      ] };
      if (request.action === "restore") throw new Error("Newer copy found");
      if (request.kind === "Notes" && request.source === "cloud") {
        await new Promise(resolve => { window.delayed = resolve; });
      }
      return { time: prior.time, same: request.name === "latest", digest: request.kind + request.name,
        stats: { passage_writeups: 4, passage_writeup_drafts: 2, token_renderings: 3, verse_drafts: 1 } };
    }));
    window.mount();
  });
  const find = name => page.getByRole("button", { name, exact: true });
  const fits = async selector => assert(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth));
  await fits(".bh");
  assert.equal(await page.locator("tbody tr").count(), 3);
  await find("Back Up Now").click();
  await page.getByText("Syncing…", { exact: true }).waitFor();
  await fits(".bh-run");
  await fits(".bh-controls");
  assert(await find("View backup history").isDisabled());
  assert(await find("Refresh").isDisabled());
  assert.equal(await page.locator(".bh-run time[datetime]").count(), 2);
  await page.evaluate(() => window.mount());
  await page.getByText("2 of 3 verified").waitFor();
  await page.evaluate(() => { window.stage = 2; });
  await page.getByText("3 of 3 verified").waitFor();
  assert.equal(await page.locator(".bh-run time[datetime]").count(), 3);
  assert.equal(await page.evaluate(() => window.calls.filter(x => x.action === "backup").length), 1);
  assert(await find("Back Up Now").isEnabled());
  const cloudBadge = page.locator("tbody tr:last-child .bh-state");
  assert.equal(await cloudBadge.textContent(), "Synced", "The manual check is newer than the pending report");
  await page.evaluate(() => { window.checkTime = "2026-01-04T12:01:00Z"; });
  await find("Refresh").click();
  await page.getByText("Pending", { exact: true }).waitFor();
  assert.equal(await cloudBadge.textContent(), "Pending", "Respect later scheduled results");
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
  await page.getByLabel("Saved version").selectOption("prior");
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
  console.log("Manual progress, resume, preview, confirmation and stale responses passed.");
} finally {
  await browser?.close();
  server.close();
}
