import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";

// CSS viewport layout at ordinary desktop/mobile sizes and the Study drawer boundary.
const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 820, height: 900 },
  { width: 769, height: 900 },
  { width: 768, height: 900 },
  { width: 390, height: 844 },
];

async function settleLayout(page, label) {
  const result = await page.evaluate(async () => {
    await document.fonts.ready;
    const selectors = [".app-header", "#detailPane", ".detail-header", ".detail-title-block",
      ".detail-header-actions", "#studyDestinationNav", "#detailContext", "#detailContent"];
    const header = document.querySelector(".app-header"), pane = document.querySelector("#detailPane");
    let previous = "", stableFrames = 0;
    const changes = [];
    for (let frame = 0; frame < 180; frame += 1) {
      await new Promise(requestAnimationFrame);
      const geometry = Object.fromEntries(selectors.map(selector => {
        const bounds = document.querySelector(selector).getBoundingClientRect();
        return [selector, { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom }];
      }));
      const animations = document.getAnimations().filter(animation => {
        const target = animation.effect?.target;
        return animation.playState === "running" && target && (header.contains(target) || pane.contains(target));
      }).map(animation => ({ target: animation.effect.target.id || animation.effect.target.className,
        property: animation.transitionProperty || "" }));
      const help = pane.querySelector("[data-reader-help-topic]");
      const state = { geometry, animations, scroll: [scrollX, scrollY],
        helpReady: Boolean(help?.classList.contains("reader-help-button")),
        headerSize: getComputedStyle(document.documentElement).getPropertyValue("--app-header-block-size"),
        drawerOpen: pane.classList.contains("visible"), inert: pane.inert };
      const signature = JSON.stringify(state);
      stableFrames = signature === previous && state.helpReady && animations.length === 0 ? stableFrames + 1 : 0;
      if (signature !== previous) changes.push(state);
      previous = signature;
      // Width cycling restores the Reader anchor over four animation frames.
      // Capture only after five unchanged frames, completed transitions and Help setup.
      if (stableFrames >= 5) return { settled: true, frames: frame + 1 };
    }
    return { settled: false, changes };
  });
  assert(result.settled, `${label}: layout did not settle: ${JSON.stringify(result)}`);
  return result.frames;
}

async function geometry(page) {
  return page.evaluate(() => {
    const rect = (node) => {
      const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const pane = document.querySelector("#detailPane");
    const context = document.querySelector("#detailContext");
    const card = context.querySelector(".panel-context-navigation");
    const header = document.querySelector(".app-header");
    const detailHeader = document.querySelector(".detail-header");
    const floatingNav = document.querySelector(".detail-floating-nav");
    const workArea = document.querySelector("#detailWorkArea");
    const destinations = document.querySelector("#studyDestinationNav");
    const titleRow = rect(detailHeader.querySelector(".detail-title-block"));
    const actionsRow = rect(detailHeader.querySelector(".detail-header-actions"));
    const helpTarget = rect(detailHeader.querySelector("[data-reader-help-topic]"));
    const studyControls = [...detailHeader.querySelectorAll("h2, .detail-mode-status, button")]
      .map(node => ({ id: node.id || node.className, ...rect(node) })).filter(box => box.width > 0 && box.height > 0);
    const contextStyle = getComputedStyle(context);
    const headerControls = [".brand", ".reader-controls", "#statusText", ".app-header-actions"]
      .map((selector) => rect(header.querySelector(selector))).filter(box => box.width > 1 && box.height > 1);
    const contextRect = rect(context);
    const cardRect = rect(card);
    const horizontal = (child, parent) => child.left >= parent.left - 1 && child.right <= parent.right + 1;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      finePointer: matchMedia("(hover: hover) and (pointer: fine)").matches,
      header: rect(header),
      headerControls,
      headerPrimaryRowHeight: Math.max(rect(header.querySelector(".brand")).height, rect(header.querySelector(".app-header-actions")).height),
      headerReaderRowHeight: rect(header.querySelector(".reader-controls")).height,
      allHeaderControlsNoOverlap: headerControls.every((a, index) => headerControls.slice(index + 1).every(b =>
        a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)),
      headerSingleRow: Math.max(...headerControls.map((box) => box.top)) < Math.min(...headerControls.map((box) => box.bottom)),
      headerNoOverlap: headerControls.slice(1).every((box, index) => box.left >= headerControls[index].right - 1),
      headerContained: headerControls.every((box) => horizontal(box, rect(header))),
      pane: rect(pane),
      detailHeader: rect(detailHeader),
      floatingNav: rect(floatingNav),
      titleRow, actionsRow, helpTarget,
      largeTouchTargets: matchMedia("(max-width: 640px), (hover: none), (pointer: coarse)").matches,
      studyControls,
      studyControlsContained: studyControls.every(box => horizontal(box, rect(detailHeader)) &&
        box.top >= rect(detailHeader).top && box.bottom <= rect(detailHeader).bottom),
      studyControlsNoOverlap: studyControls.every((a, index) => studyControls.slice(index + 1).every(b =>
        a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)),
      historyInHeader: detailHeader.contains(floatingNav),
      historyRowsInBody: workArea.querySelectorAll(".detail-floating-nav").length,
      destinations: rect(destinations),
      bodyGap: rect(workArea).top - rect(detailHeader).bottom,
      destinationsGap: rect(destinations).top - rect(workArea).top,
      contextGap: contextRect.top - rect(destinations).bottom,
      context: contextRect,
      card: cardRect,
      cardFillsContext: Math.abs(cardRect.left - contextRect.left - parseFloat(contextStyle.paddingLeft)) <= 1 &&
        Math.abs(cardRect.width - (context.clientWidth - parseFloat(contextStyle.paddingLeft) - parseFloat(contextStyle.paddingRight))) <= 1,
      cardInsidePane: horizontal(cardRect, rect(pane)),
      contextInsidePane: horizontal(contextRect, rect(pane)) && contextRect.top >= rect(pane).top && contextRect.bottom <= rect(pane).bottom + 1,
      contextNoHorizontalOverflow: context.scrollWidth <= context.clientWidth + 1,
      contentHeight: document.querySelector("#detailContent").clientHeight,
      pageNoHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth + 1,
      contextButtons: card.querySelectorAll("button").length,
    };
  });
}

export async function checkReaderReflow(browser, url) {
  const results = [];
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: VIEWPORTS[1] });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    try {
      await page.goto(`${url}/#/read/bsb/john/4/18`, { waitUntil: "load" });
      assert.equal(await page.title(), "Bible App Reader");
      await page.locator('.verse-row[data-verse="18"] .strong-token[data-strong-code="G227"]').first().click();
      await page.waitForFunction(() => document.querySelector("#detailContent .strong-code")?.textContent === "G227" &&
        Boolean(document.querySelector("#detailContext .panel-context-navigation")));
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await page.evaluate(() => document.fonts.ready);
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize(viewport);
        const desktop = viewport.width >= 769;
        for (const mode of desktop ? ["compact", "standard", "expanded"] : ["drawer"]) {
          if (desktop) {
            for (let attempt = 0; attempt < 3; attempt += 1) {
              if (await page.evaluate(() => document.documentElement.dataset.studyWorkspaceWidth) === mode) break;
              await page.locator("#studyWorkspaceWidthCycle").click();
            }
            assert.equal(await page.evaluate(() => document.documentElement.dataset.studyWorkspaceWidth), mode);
          }
          const label = `${theme}/${viewport.width}x${viewport.height}/${mode}`;
          const settledFrames = await settleLayout(page, label);
          const state = await geometry(page);
          const diagnostic = `${label}: ${JSON.stringify(state)}`;
          assert(state.pageNoHorizontalOverflow, `Page overflow: ${diagnostic}`);
          assert(state.contextButtons > 0, `Missing actual context controls: ${diagnostic}`);
          assert(state.cardFillsContext && state.cardInsidePane && state.contextInsidePane && state.contextNoHorizontalOverflow,
            `Context card must fill and remain inside the Study pane: ${diagnostic}`);
          assert(state.contentHeight >= 44, `Context must leave usable Study content space: ${diagnostic}`);
          assert(state.historyInHeader && state.historyRowsInBody === 0,
            `History must remain in the shared header: ${diagnostic}`);
          assert([state.bodyGap, state.destinationsGap, state.contextGap].every(gap => Math.abs(gap) <= 1) && state.destinations.height >= 44,
            `Header, direct destinations and context must form contiguous usable rows: ${diagnostic}`);
          assert(state.studyControlsContained && state.studyControlsNoOverlap,
            `Study header controls must be contained and nonoverlapping: ${diagnostic}`);
          assert(state.helpTarget.width >= 44 && state.helpTarget.height >= 44,
            `Contextual Help must retain its 44px target: ${diagnostic}`);
          const actionHeight = !desktop || state.largeTouchTargets ? 44 : 32;
          const sameHeaderRow = Math.min(state.titleRow.bottom, state.actionsRow.bottom) > Math.max(state.titleRow.top, state.actionsRow.top);
          // One 44px Help/title row, optionally a separate 32px/44px action row,
          // plus the owning 4px row gap, 8px block padding and 1px border.
          const maximumHeaderHeight = sameHeaderRow ? 61 : 44 + actionHeight + 4 + 16 + 1;
          assert(state.titleRow.height <= 44.5 && state.actionsRow.height <= actionHeight + 0.5 &&
            state.detailHeader.height <= maximumHeaderHeight + 0.5,
            `Study chrome must not grow extra control rows: ${diagnostic}`);
          if (!desktop) assert(await page.locator('#detailPane').evaluate(node => node.classList.contains('visible') && !node.inert),
            `An already-open Study pane must remain open across the drawer breakpoint: ${diagnostic}`);
          if (desktop) {
            assert(state.header.height <= 88 && state.headerSingleRow && state.headerNoOverlap && state.headerContained,
              `Desktop header must remain a compact, nonoverlapping row: ${diagnostic}`);
          }
          const narrowFinePointer = viewport.width >= 641 && viewport.width <= 768 && state.finePointer;
          if (narrowFinePointer) {
            // The two global rows contain 44px My Data/Settings controls and
            // 54px Reader selectors, with 6px gap, 8px padding and 1px border.
            assert(state.headerPrimaryRowHeight <= 44.5 && state.headerReaderRowHeight <= 54.5 &&
              state.header.height <= 121.5 && state.allHeaderControlsNoOverlap && state.headerContained,
              `Fine-pointer narrow Reader chrome must remain two compact nonoverlapping rows: ${diagnostic}`);
            assert(state.floatingNav.height <= 40,
              `Fine-pointer narrow reflow must keep history controls compact: ${diagnostic}`);
            assert(state.context.height <= state.viewport.height * 0.34,
              `Fine-pointer narrow reflow must bound the WORD/VERSE context card: ${diagnostic}`);
          }
          // Keyboard focus must be able to reveal the final context action even
          // when a short viewport requires this bounded region to scroll.
          const last = page.locator("#detailContext button:not([disabled])").last();
          await page.locator('#clearDetail').focus();
          await last.focus();
          const reachable = await last.evaluate((node) => {
            const item = node.getBoundingClientRect();
            const host = document.querySelector("#detailContext").getBoundingClientRect();
            return { reachable: document.activeElement === node && item.top >= host.top - 1 && item.bottom <= host.bottom + 1,
              item: item.toJSON(), host: host.toJSON(), scrollTop: document.querySelector("#detailContext").scrollTop };
          });
          assert(reachable.reachable, `Final context action must be keyboard-reachable: ${label}: ${JSON.stringify(reachable)}`);
          if (process.env.BIBLEAPP_UI_EVIDENCE_DIR) {
            mkdirSync(process.env.BIBLEAPP_UI_EVIDENCE_DIR, { recursive: true });
            await page.screenshot({ path: path.join(process.env.BIBLEAPP_UI_EVIDENCE_DIR, `reader-reflow-${theme}-${viewport.width}-${mode}.png`) });
          }
          results.push({ theme, ...viewport, mode, settledFrames, finePointer: state.finePointer, headerHeight: state.header.height, paneWidth: state.pane.width });
        }
      }
      assert.deepEqual(errors, [], `${theme}: reflow acceptance reported browser errors`);
    } finally {
      await page.close();
    }
  }
  return { scope: "CSS viewport layout", cases: results };
}
