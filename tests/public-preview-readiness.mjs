// No study edition, browser or installed packages required.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";
import { configureDataAdapter, invalidatePhysicalPackData } from "../app/src/data-service.js";
import { createBrowserDataAdapter } from "../app/src/platform/browser-data.js";
import { loadReaderEdition } from "../app/src/reader-startup.js";
import { previewContext } from "../app/src/preview-navigation.js";
import { documents } from "./helpers/preview-edition.mjs";

const index = new URL("../app/index.html", import.meta.url);
const html = readFileSync(index, "utf8");

test("the preview shell loads local code and styles under a local script policy", () => {
  const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i)?.[1];
  assert.ok(csp);
  const directives = csp.split(";").map(s => s.trim());
  for (const key of ["default-src 'self'", "script-src 'self'", "connect-src 'self'", "object-src 'none'"]) {
    assert.ok(directives.includes(key), key);
  }
  const assets = [...html.matchAll(/<(?:script\b[^>]*?\bsrc|link\b[^>]*?rel="stylesheet"[^>]*?\bhref)="([^"]+)"/gi)];
  assert.ok(assets.some(([, url]) => url === "./app.js"));
  assert.ok(assets.some(([, url]) => url === "./styles.css"));
  for (const [, url] of assets) {
    assert.match(url, /^\.\/[\w./-]+\.(js|css)$/);
    assert.ok(!url.includes(".."));
    assert.ok(statSync(new URL(url, index)).isFile(), url);
  }
});

const main = "./data/manifest.json";
const pkg = "./data/package-manifest.json";
const dist = "./data/distribution-manifest.json";

function startup(responses = {}, kind = "browser") {
  const data = createBrowserDataAdapter({
    async fetchImpl(path) {
      assert.ok(Object.hasOwn(documents, path));
      return responses[path] ?? Response.json(documents[path]);
    },
  });
  invalidatePhysicalPackData();
  configureDataAdapter(data);
  return loadReaderEdition({ kind, data });
}

test("valid manifests still reach the reader on both platforms", async () => {
  for (const kind of ["browser", "tauri-windows"]) {
    const edition = await startup({}, kind);
    assert.deepEqual(edition.manifest, documents[main]);
    assert.deepEqual(edition.packageManifest, documents[pkg]);
    assert.equal(edition.distributionManifest.distribution_id, "fixture");
  }
});

test("only the browser offers a demo for a missing startup manifest", async () => {
  for (const path of [main, pkg, dist]) {
    const missing = { [path]: new Response(null, { status: 404 }) };
    assert.equal(await startup(missing), null);
    await assert.rejects(startup(missing, "tauri-windows"), /Could not load/);
    await assert.rejects(startup({ [path]: new Response(null, { status: 503 }) }), /Could not load/);
    await assert.rejects(startup({ [path]: new Response("{") }), /parse|JSON/i);
  }
});

test("a missing package does not hide a corrupt distribution", async () => {
  await assert.rejects(startup({
    [pkg]: new Response(null, { status: 404 }),
    [dist]: Response.json({}),
  }), /distribution manifest kind/);
});

test("the demo round trip keeps Stable, Lab and reader routes under the same local directory", () => {
  const root = "https://reader.invalid/subdir/";
  for (const query of ["", "?profile=stable", "?profile=lab"]) {
    for (const route of ["", "#/home", "#/read/sample/garden/1", "#/read/sample/2_timothy/2/1"]) {
      const start = new URL(root + "index.html" + query + route);
      const demo = new URL("./preview/index.html" + previewContext(start), start);
      const back = new URL("../index.html" + previewContext(demo), demo);
      assert.equal(back.href, start.href);
    }
  }
});

test("demo links discard destinations, unrelated parameters and malformed fragments", () => {
  const context = suffix => previewContext(new URL("https://reader.invalid/" + suffix));
  assert.equal(context("?return=https://example.invalid/&profile=LAB&extra=ignored#/home"), "?profile=lab#/home");
  assert.equal(context("?profile=unknown#//example.invalid"), "");
  assert.equal(context("?profile=lab#/read/sample/%2F/1"), "?profile=lab");
  assert.equal(context("?profile=stable%26next%3Dexample#/read/sample/garden/1"), "#/read/sample/garden/1");
});

test("backup recovery has its own return control outside the reader shell", () => {
  const recovery = html.match(/<div class="edition-card" id="editionRecovery" hidden>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(recovery);
  assert.match(recovery, /id="returnToWelcome"/);
  assert.match(recovery, /id="recoveryPanel"/);
  assert.doesNotMatch(recovery, /id="(?:homeButton|bookPickerButton|chapterPickerButton|nextChapter)"/);
  assert.ok(html.indexOf(recovery) < html.indexOf('class="app-header"'));
});

test("the fictional demo is opt-in and serves local assets with connections disabled", () => {
  assert.match(html, /id="editionWelcome" hidden/);
  assert.match(html, /href="\.\/preview\/index\.html">Try the fictional demo/);
  const page = new URL("preview/index.html", index);
  const demo = readFileSync(page, "utf8");
  assert.match(demo, /content="default-src 'none'; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'"/);
  assert.match(demo, /Fictional demo/);
  for (const file of ["reader.js", "reader.css"]) {
    assert.ok(demo.includes('="./' + file + '"'));
    assert.ok(statSync(new URL(file, page)).isFile());
  }
});
