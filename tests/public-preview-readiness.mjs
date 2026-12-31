// Source-level readiness only. Content and rendered pages need the offline edition.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";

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
