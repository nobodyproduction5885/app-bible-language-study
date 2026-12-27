import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export const dataGuides = ["README.md", "docs/ARCHITECTURE.md", "docs/SECURITY_POSTURE.md", "docs/DESKTOP.md"];

export async function checkDocumentationDataGuidance(root) {
  let checkedLinks = 0;
  for (const document of [...dataGuides, "docs/README.md"]) {
    const text = await readFile(path.join(root, document), "utf8");
    const prose = text.replace(/\s+/g, " ");
    if (dataGuides.includes(document)) {
      for (const pattern of [/browser-profile storage/i, /application-directory storage/i,
        /bibleapp:user-data/, /version[- ]3|version `3`/i, /Stable/, /Lab/,
        /do not automatically synchronize|does not automatically synchronize|no automatic synchronization/i]) {
        assert.match(prose, pattern, `${document} must explain ${pattern}`);
      }
      assert.doesNotMatch(prose, /User-created state is stored in browser storage|User-created state is browser-local and exportable/,
        `${document} must not present browser storage as the only platform`);
    }
    for (const match of text.matchAll(/\[[^\]]*\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)) {
      const href = match[1];
      if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(href)) continue;
      const pathname = decodeURIComponent(href.split(/[?#]/)[0]);
      if (!pathname) continue;
      const target = path.resolve(root, path.dirname(document), pathname);
      const relative = path.relative(root, target);
      assert.ok(relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
        `${document}: relative link escapes repository: ${href}`);
      let current = root;
      for (const segment of relative.split(path.sep).filter(Boolean)) {
        const names = await readdir(current);
        assert.ok(names.includes(segment), `${document}: missing or wrong-case link: ${href}`);
        current = path.join(current, segment);
      }
      checkedLinks++;
    }
  }
  return { platform_data_guidance: "PASS", guides_checked: dataGuides.length, relative_links_checked: checkedLinks };
}
