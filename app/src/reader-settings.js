import { activateOverlay, deactivateOverlay } from "./overlay-coordinator.js";
import { READER_HELP_REVISION, READER_HELP_TIPS, readerHelpTopicForView } from "./reader-help.js";
import { createReaderHelpPreferences } from "./reader-preferences.js";
import { configureReaderHelpButtons, refreshReaderHelpButtons } from "./reader-help-button.js";

export function initializeReaderSettings({ document, profileId, setDecorationMode, getViewId }) {
  const window = document.defaultView;
  const triggers = [...document.querySelectorAll("#readerSettingsButton, #studySettingsButton")];
  let trigger = triggers[0];
  const panel = document.querySelector("#readerSettingsPanel");
  const help = document.querySelector("#readerContextHelp");
  if (!trigger || !panel || !help) return;
  const find = selector => document.querySelector(selector);
  const closeButton = find("#readerSettingsClose");
  const helpClose = find("#readerContextHelpClose");
  const topic = find("#readerHelpTopic");
  const showTips = find("#readerShowTips");
  const index = find("#readerHelpIndex");
  const preferences = createReaderHelpPreferences({ profileId, getStorage: () => window.localStorage });
  let helpInvoker = null;
  let helpTopic = "";
  // The header Help trigger remains mounted when a Following word changes.
  // Anchor its explanation to the actual displayed Study content, not just
  // to that permanent button, so a newly previewed word dismisses stale Help.
  let helpStudyContent = null;
  let closedForBlur = false;
  let neutralPointerTarget = null;
  let neutralOutside = false;
  let neutralOwner = null;
  let insidePointer = false;
  let pointerPosition = null;
  let dismissedPointerPosition = null;
  const isOpen = () => panel.matches(":popover-open");
  const helpOpen = () => help.matches(":popover-open");
  const activePanel = () => helpOpen() ? help : isOpen() ? panel : null;
  const setExpanded = expanded => triggers.forEach(button => button.setAttribute("aria-expanded", String(expanded)));
  const owner = {
    document,
    isConnected: () => Boolean(activePanel()?.isConnected),
    close: (options = {}) => {
      if (options.restoreFocus && helpOpen()) {
        closeHelp(options);
        // Escape removes the coordinator owner before invoking close. Restore
        // ownership only for the surviving parent, never during replacement.
        if (isOpen()) activateOverlay(owner);
      } else closeSettings(options);
    }
  };
  const focus = node => { if (node?.isConnected && node.getClientRects().length) node.focus({ preventScroll: true }); };
  const releaseOverlay = () => { if (!activePanel()) deactivateOverlay(owner); };

  configureReaderHelpButtons(id => {
    const value = preferences.snapshot().value;
    return value.showTips && !value.dismissedTipIds.includes(id);
  });
  function renderPreferences() {
    const { value, persistence } = preferences.snapshot();
    showTips.checked = value.showTips;
    const status = persistence === "session"
      ? "Help choices apply for this session only." : "";
    find("#readerHelpStatus").textContent = status;
    find("#readerContextHelpStatus").textContent = status;
    refreshReaderHelpButtons(document);
    position();
  }
  function positionSettings() {
    if (!isOpen()) return;
    const gutter = 8, width = document.documentElement.clientWidth, height = window.innerHeight;
    const anchor = trigger.getBoundingClientRect();
    const below = height - anchor.bottom - 6 - gutter, above = anchor.top - 6 - gutter;
    panel.style.width = `${Math.min(400, Math.max(0, width - gutter * 2))}px`;
    panel.style.maxHeight = `${Math.max(0, Math.max(below, above))}px`;
    const bounds = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(gutter, Math.min(anchor.right - bounds.width, width - gutter - bounds.width))}px`;
    panel.style.top = `${Math.max(gutter, Math.min(below >= above ? anchor.bottom + 6 : anchor.top - 6 - bounds.height, height - gutter - bounds.height))}px`;
  }
  function positionHelp() {
    if (!helpOpen()) return;
    if (!helpInvoker?.isConnected || !helpInvoker.getClientRects().length) { closeHelp(); return; }
    // A stable Study-header Help control must not keep the old explanation
    // covering a newly previewed word. Lexicon hydration inside the SAME
    // mounted detail node is not a replacement and must leave Help alone.
    if (helpInvoker.closest("#detailPane") &&
        helpStudyContent !== find("#detailContent")?.firstElementChild) {
      closeHelp();
      return;
    }
    const host = helpInvoker.closest("#readerSettingsPanel, #detailPane");
    // Maintained Help invokers belong to Settings or Study. Unsupported or
    // detached invokers never fall back to covering the Reader passage.
    if (!host) { closeHelp(); return; }
    const region = host.getBoundingClientRect(), anchor = helpInvoker.getBoundingClientRect();
    const left = Math.max(8, region.left + 8), right = Math.min(document.documentElement.clientWidth - 8, region.right - 8);
    const top = Math.max(8, region.top + 8), bottom = Math.min(window.innerHeight - 8, region.bottom - 8);
    if (right - left < 120 || bottom - top < 160) { closeHelp({ restoreFocus: true }); return; }
    help.dataset.boundsOwner = host.id;
    help.style.width = `${Math.min(340, right - left)}px`;
    help.style.maxHeight = `${Math.min(380, bottom - top)}px`;
    const bounds = help.getBoundingClientRect();
    help.style.left = `${Math.max(left, Math.min(anchor.right - bounds.width, right - bounds.width))}px`;
    const below = anchor.bottom + 6;
    help.style.top = `${Math.max(top, Math.min(below + bounds.height <= bottom ? below : anchor.top - bounds.height - 6, bottom - bounds.height))}px`;
  }
  function position() { positionSettings(); positionHelp(); }
  function retainPointerBoundary(surface, restoreFocus) {
    if (restoreFocus && pointerPosition && surface.contains(document.elementFromPoint(...pointerPosition))) {
      dismissedPointerPosition = pointerPosition;
    }
  }
  function closeHelp({ restoreFocus = false } = {}) {
    if (helpOpen()) retainPointerBoundary(help, restoreFocus);
    if (helpOpen()) help.hidePopover();
    helpStudyContent = null;
    helpInvoker?.setAttribute("aria-expanded", "false");
    releaseOverlay();
    if (restoreFocus) focus(helpInvoker);
  }
  function closeSettings({ restoreFocus = false } = {}) {
    if (isOpen()) retainPointerBoundary(panel, restoreFocus);
    closeHelp();
    if (isOpen()) panel.hidePopover();
    setExpanded(false);
    releaseOverlay();
    if (restoreFocus) focus(trigger);
  }
  function openSettings(invoker) {
    closeHelp();
    trigger = invoker;
    closedForBlur = false;
    index.open = false;
    topic.value = readerHelpTopicForView(getViewId());
    renderPreferences();
    panel.showPopover();
    setExpanded(true);
    activateOverlay(owner);
    positionSettings();
    focus(closeButton);
  }
  function openHelp(invoker, id) {
    const tip = READER_HELP_TIPS.find(item => item.id === id);
    if (!tip) return;
    if (helpOpen() && helpInvoker === invoker) { closeHelp({ restoreFocus: true }); return; }
    closeHelp();
    if (!panel.contains(invoker)) closeSettings();
    helpInvoker = invoker;
    helpTopic = id;
    helpStudyContent = invoker.closest("#detailPane")
      ? find("#detailContent")?.firstElementChild || null
      : null;
    closedForBlur = false;
    find("#readerContextHelpTitle").textContent = tip.title;
    find("#readerContextHelpText").textContent = tip.text;
    help.dataset.tipId = id;
    help.dataset.displayedView = getViewId();
    help.dataset.studyMode = find("#detailPane")?.dataset.panelMode || "";
    // Settings Help is a native child popover. Outside Settings, only this one
    // requested tip opens above the existing Study view.
    (panel.contains(invoker) ? panel : document.body).append(help);
    renderPreferences();
    help.showPopover();
    invoker.setAttribute("aria-expanded", "true");
    activateOverlay(owner);
    positionHelp();
    if (helpOpen()) focus(helpClose);
  }
  for (const tip of READER_HELP_TIPS) {
    const option = document.createElement("option");
    option.value = tip.id; option.textContent = tip.title; topic.append(option);
  }
  panel.dataset.helpRevision = help.dataset.helpRevision = String(READER_HELP_REVISION);
  renderPreferences();
  triggers.forEach(button => button.addEventListener("click", () => isOpen() ? closeSettings({ restoreFocus: true }) : openSettings(button)));
  closeButton.addEventListener("click", () => closeSettings({ restoreFocus: true }));
  helpClose.addEventListener("click", () => closeHelp({ restoreFocus: true }));
  document.addEventListener("click", event => {
    const button = event.target.closest?.("button[data-reader-help-topic]");
    if (button) openHelp(button, button.dataset.readerHelpTopic);
  });
  find("#readerDecorationMode").addEventListener("change", event => {
    const saved = setDecorationMode(event.target.value);
    find("#readerDecorationStatus").textContent = saved ? "Word highlights saved on this device." : "Word highlights apply for this session only.";
    position();
  });
  showTips.addEventListener("change", () => { preferences.setShowTips(showTips.checked); renderPreferences(); });
  index.addEventListener("toggle", position);
  find("#readerHelpOpen").addEventListener("click", event => openHelp(event.currentTarget, topic.value));
  find("#readerHelpDismiss").addEventListener("click", () => closeHelp({ restoreFocus: true }));
  find("#readerHelpNever").addEventListener("click", () => { preferences.dismissTip(helpTopic); closeHelp({ restoreFocus: true }); renderPreferences(); });
  find("#readerHelpReset").addEventListener("click", () => { preferences.resetTips(); renderPreferences(); });
  for (const [surface, dismiss, returnTarget] of [[panel, closeSettings, () => trigger], [help, closeHelp, () => helpInvoker]]) {
    surface.addEventListener("beforetoggle", event => {
      if (event.newState !== "closed") return;
      if (surface === panel) setExpanded(false); else helpInvoker?.setAttribute("aria-expanded", "false");
    });
    surface.addEventListener("toggle", () => {
      releaseOverlay();
      if (!surface.matches(":popover-open") && !closedForBlur && surface.contains(document.activeElement)) focus(returnTarget());
    });
    surface.addEventListener("keydown", event => {
      if (event.key !== "Tab" || activePanel() !== surface) return;
      const controls = [...surface.querySelectorAll("button, select, input, summary, [tabindex='0']")]
        .filter(node => !node.disabled && !node.closest("[hidden]") && node.getClientRects().length && (surface === help || !help.contains(node)));
      if (document.activeElement !== (event.shiftKey ? controls[0] : controls.at(-1))) return;
      event.preventDefault(); event.stopPropagation(); dismiss({ restoreFocus: true });
    });
  }
  document.addEventListener("focusin", event => {
    if (insidePointer) return;
    if (helpOpen() && event.target !== helpInvoker && !help.contains(event.target)) closeHelp();
    if (isOpen() && !triggers.includes(event.target) && !panel.contains(event.target) && !help.contains(event.target)) closeSettings();
  });
  window.addEventListener("blur", () => { closedForBlur = true; closeSettings(); });
  window.addEventListener("pointerdown", event => {
    pointerPosition = [event.clientX, event.clientY];
    dismissedPointerPosition = null;
    neutralPointerTarget = null; neutralOutside = false; neutralOwner = null;
    const active = activePanel();
    insidePointer = Boolean(active?.contains(event.target));
    if (!active || event.target.closest?.("button, a, input, select, textarea, summary, label, [role='button']")) return;
    if (!insidePointer && event.target.closest?.("[tabindex], [data-tooltip], .strong-token, .speech-attribution")) return;
    neutralPointerTarget = event.target; neutralOutside = !insidePointer; neutralOwner = active;
    event.stopPropagation();
  }, true);
  window.addEventListener("pointerup", () => { insidePointer = false; }, true);
  window.addEventListener("pointercancel", () => { insidePointer = false; neutralPointerTarget = null; }, true);
  window.addEventListener("click", event => {
    const neutral = event.target === neutralPointerTarget;
    const restoreNeutralFocus = neutral && neutralOutside;
    const dismiss = neutralOwner === help ? closeHelp : closeSettings;
    neutralPointerTarget = null; neutralOutside = false; neutralOwner = null;
    if (neutral) { event.stopPropagation(); if (restoreNeutralFocus) dismiss({ restoreFocus: true }); }
  }, true);
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  document.addEventListener("detail:updated", positionHelp);
  // Removing a top-layer popover can synthesize enter events on a control
  // under a stationary pointer. A dismissal is not a request for that preview.
  // Real movement or a new press immediately restores normal hover behavior.
  for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove"]) {
    window.addEventListener(type, event => {
      // Compatibility MouseEvents round the PointerEvent coordinates. They
      // cannot establish movement; the preceding pointer event owns that.
      if (!type.startsWith("pointer")) {
        if (dismissedPointerPosition) event.stopImmediatePropagation();
        return;
      }
      pointerPosition = [event.clientX, event.clientY];
      if (!dismissedPointerPosition) return;
      if (pointerPosition.some((value, index) => value !== dismissedPointerPosition[index])) {
        dismissedPointerPosition = null;
      } else if (type !== "pointermove") event.stopImmediatePropagation();
    }, true);
  }
}
