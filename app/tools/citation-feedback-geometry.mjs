import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

// Measure painted text line boxes and controls, clipped by every ancestor
// scrollport. An in-flow feedback region may legitimately share its pane.
export async function measureCitationFeedback(page) {
  return page.evaluate(() => {
    const feedback = document.querySelector(".reader-citation-feedback:not([hidden])");
    if (!feedback) return { visible: false };
    const rect = box => ({ left: box.left, top: box.top, right: box.right, bottom: box.bottom });
    const intersection = (a, b) => {
      const box = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
      return box.right - box.left > 0.5 && box.bottom - box.top > 0.5 ? box : null;
    };
    const contains = (outer, inner) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1 && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
    const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const study = document.querySelector("#detailPane"), reader = document.querySelector("#chapterContent").closest("section");
    const drawer = innerWidth <= 768 && study.classList.contains("visible");
    const shown = node => {
      if (node.closest("[hidden], [inert], [aria-hidden='true']")) return false;
      if (drawer && reader.contains(node)) return false;
      for (let current = node; current; current = current.parentElement) {
        const css = getComputedStyle(current);
        if (css.display === "none" || css.visibility === "hidden") return false;
      }
      return true;
    };
    const clip = (box, node) => {
      let result = intersection(box, viewport);
      for (let parent = node.parentElement; result && parent; parent = parent.parentElement) {
        const css = getComputedStyle(parent), bounds = parent.getBoundingClientRect();
        const x = /auto|scroll|hidden|clip/.test(css.overflowX), y = /auto|scroll|hidden|clip/.test(css.overflowY);
        if (x || y) result = intersection(result, {
          left: x ? bounds.left + parent.clientLeft : result.left,
          right: x ? bounds.left + parent.clientLeft + parent.clientWidth : result.right,
          top: y ? bounds.top + parent.clientTop : result.top,
          bottom: y ? bounds.top + parent.clientTop + parent.clientHeight : result.bottom,
        });
      }
      return result;
    };
    const boxes = [];
    // Include the mapped-lemma rows in Word study: their visible rendering is
    // neither a generic Search result nor Reader text, especially in the
    // mobile full-screen Study drawer. Keep the clipped text/overlap gate.
    for (const root of document.querySelectorAll("#chapterContent .verse-body, .search-result, .concept-lemma-occurrence, .reference-passage, .parallel-verse-text, .commentary-body, .commentary-scripture .footnote-scripture-passage, .language-study-selection-summary blockquote")) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let text;
      while ((text = walker.nextNode())) {
        const parent = text.parentElement;
        if (!text.textContent.trim() || feedback.contains(parent) || parent.closest("button") || !shown(parent)) continue;
        const range = document.createRange(); range.selectNodeContents(text);
        for (const box of range.getClientRects()) {
          const visible = clip(rect(box), parent);
          if (visible) boxes.push({ kind: "text", label: text.textContent.trim().slice(0, 60), bounds: visible });
        }
      }
    }
    const selectors = ".verse-row button, .search-result button, .concept-lemma-occurrence button, .concept-lemma-occurrences summary, .crossref-item button, .parallel-verse button, .commentary-scripture button, .commentary-scripture summary, .language-study-selection-summary button, .chapter-actions button, .detail-header button, .detail-context button, .reader-floating-nav button";
    for (const button of document.querySelectorAll(selectors)) {
      if (feedback.contains(button) || !shown(button)) continue;
      const visible = clip(rect(button.getBoundingClientRect()), button);
      if (visible) boxes.push({ kind: "action", label: button.getAttribute("aria-label") || button.textContent.trim(), bounds: visible });
    }
    const bounds = rect(feedback.getBoundingClientRect()), visibleFeedback = clip(bounds, feedback);
    const owner = study.contains(feedback) ? study : reader.contains(feedback) ? reader : null;
    const overlaps = visibleFeedback ? boxes.flatMap(box => {
      const overlap = intersection(visibleFeedback, box.bounds);
      return overlap ? [{ ...box, overlap }] : [];
    }) : [];
    return {
      visible: Boolean(visibleFeedback), count: document.querySelectorAll(".reader-citation-feedback").length,
      bounds, viewport, owner: owner === study ? "study" : owner === reader ? "reader" : null,
      pane: owner ? rect(owner.getBoundingClientRect()) : null,
      inPane: Boolean(owner && contains(rect(owner.getBoundingClientRect()), bounds)),
      inViewport: contains(viewport, bounds), drawer, visibleBoxes: boxes.length, visibleTextBoxes: boxes.filter(box => box.kind === "text").length, overlaps,
      controls: [...feedback.querySelectorAll("button")].map(button => {
        const box = button.getBoundingClientRect();
        return { label: button.textContent, width: box.width, height: box.height, visible: contains(viewport, box) && contains(bounds, box) };
      }),
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
}

export async function checkCitationFeedback(page, label, { touch = false, screenshot = false } = {}) {
  const result = await measureCitationFeedback(page);
  const directory = process.env.CITATION_FEEDBACK_EVIDENCE_DIR;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, label + ".json"), JSON.stringify(result, null, 2) + "\n");
    if (screenshot || result.overlaps?.length || !result.inPane) await page.screenshot({ path: path.join(directory, label + ".png") });
  }
  assert(result.visible, label + ": visible confirmation");
  assert.equal(result.count, 1, label + ": single confirmation");
  assert(result.inPane, label + ": confirmation contained in one pane " + JSON.stringify(result.bounds));
  assert(result.inViewport, label + ": confirmation within viewport");
  assert(result.visibleBoxes > 0, label + ": visible passages/actions were measured");
  assert(result.visibleTextBoxes > 0, label + ": passage text remains visible");
  assert.deepEqual(result.overlaps, [], label + ": confirmation intersects visible passage text or actions");
  assert(result.controls.every(control => control.visible), label + ": feedback controls visible");
  if (touch) assert(result.controls.every(control => control.width >= 44 && control.height >= 44), label + ": feedback touch targets");
  assert(result.overflow <= 1, label + ": horizontal overflow");
  return result;
}
