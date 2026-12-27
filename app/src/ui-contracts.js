export const CONTROL_STATES = Object.freeze({
  enabled: "enabled",
  capabilityUnavailable: "capability_unavailable",
  dataUnavailable: "data_unavailable",
});

export const PANEL_MODES = Object.freeze({
  follow: "follow",
  locked: "locked",
});

export const DETAIL_VIEW_IDS = Object.freeze({
  commentary: "commentary",
  favorites: "favorites",
  footnote: "footnote",
  languageStudy: "language-study",
  meaning: "meaning",
  myData: "my-data",
  writeups: "writeups",
  studySets: "study-sets",
  characterProfiles: "character-profiles",
  outline: "outline",
  parallel: "parallel",
  references: "references",
  search: "search",
  strongs: "strongs",
  studyMarks: "study-marks",
  tags: "tags",
  theoryProof: "theory-proof",
  theoryManager: "theory-manager",
});

const defineUiAction = (value) => Object.freeze({
  compactLabel: value.label,
  ...value,
});

export const UI_ACTION_CONTRACTS = Object.freeze({
  "character-profiles": defineUiAction({ id: "character-profiles", featureId: "character-profiles", viewId: DETAIL_VIEW_IDS.characterProfiles, label: "Character Profiles", tip: "Explore people, Scripture evidence and family relationships." }),
  "study-sets": defineUiAction({ id: "study-sets", featureId: "study-sets", viewId: DETAIL_VIEW_IDS.studySets, label: "Study Sets", tip: "Browse grouped passages and reviewed parallels in Study." }),
  "manage-theories": defineUiAction({ id: "manage-theories", featureId: "theory-collector", viewId: DETAIL_VIEW_IDS.theoryManager, label: "Manage theories", tip: "Create, organize and revise your Lab theories in Study." }),
  "review-proof": defineUiAction({ id: "review-proof", featureId: "theory-collector", viewId: DETAIL_VIEW_IDS.theoryProof, label: "Review proof", tip: "Review this exact theory version and its bounded evidence in Lab." }),
  cite: defineUiAction({ id: "cite", featureId: "theory-collector", label: "Cite", destination: "reader", tip: "Cite this scripture to a theory in this Lab session." }),
  "add-citation": defineUiAction({ id: "add-citation", featureId: "theory-collector", label: "Add citation", destination: "reader", tip: "Add this scripture to the active theory." }),
  "collect-citations": defineUiAction({ id: "collect-citations", featureId: "theory-collector", label: "Collect citations", destination: "reader", tip: "Choose a theory and collect scripture citations." }),
  definition: defineUiAction({
    id: "definition",
    featureId: "strongs",
    viewId: DETAIL_VIEW_IDS.strongs,
    label: "Definition",
    tip: "Open definition and Strong's details for this word.",
  }),
  translations: defineUiAction({
    id: "translations",
    featureId: "parallel-translations",
    viewId: DETAIL_VIEW_IDS.parallel,
    label: "Translations",
    tip: "Compare this verse across translations.",
  }),
  references: defineUiAction({
    id: "references",
    featureId: "cross-references",
    viewId: DETAIL_VIEW_IDS.references,
    label: "References",
    tip: "Open cross-references for this verse.",
  }),
  commentary: defineUiAction({
    id: "commentary",
    featureId: "commentary",
    viewId: DETAIL_VIEW_IDS.commentary,
    label: "Commentary",
    tip: "Open commentary for this verse.",
  }),
  "language-study": defineUiAction({
    id: "language-study",
    featureId: "language-study",
    viewId: DETAIL_VIEW_IDS.languageStudy,
    label: "Language Study",
    compactLabel: "Language",
    tip: "Explore original-language words, morphology, and related details.",
  }),
  outline: defineUiAction({
    id: "outline",
    featureId: "outlines",
    viewId: DETAIL_VIEW_IDS.outline,
    label: "Outline",
    tip: "Open the book outline.",
  }),
  search: defineUiAction({
    id: "search",
    featureId: "search",
    viewId: DETAIL_VIEW_IDS.search,
    label: "Search",
    tip: "Search this book.",
  }),
  "study-marks": defineUiAction({
    id: "study-marks",
    featureId: "study-marks",
    viewId: DETAIL_VIEW_IDS.studyMarks,
    label: "Tags",
    tip: "Open saved tags.",
  }),
  tags: defineUiAction({
    id: "tags",
    featureId: "study-marks",
    viewId: DETAIL_VIEW_IDS.tags,
    label: "Manage tags",
    tip: "Manage tags for this target.",
  }),
  "my-data": defineUiAction({
    id: "my-data",
    featureId: "my-data",
    viewId: DETAIL_VIEW_IDS.myData,
    label: "My Data",
    tip: "Open saved study data, backup, and recovery.",
  }),
  writeups: defineUiAction({
    id: "writeups", featureId: "writeups", viewId: DETAIL_VIEW_IDS.writeups,
    label: "Write-ups", tip: "Write, find and copy private personal passage notes.",
  }),
  interpretation: defineUiAction({
    id: "interpretation",
    featureId: "meaning",
    viewId: DETAIL_VIEW_IDS.meaning,
    label: "Interpretation",
    tip: "Review source wording or save an alternative interpretation for this word.",
  }),
  "saved-annotations": defineUiAction({
    id: "saved-annotations", featureId: "study-marks", label: "Saved annotations", destination: "dialog",
    tip: "Preview your saved annotations in other translations; choose a source to open it.",
  }),
  "open-annotation-source": defineUiAction({
    id: "open-annotation-source", featureId: "study-marks", label: "Open saved source", destination: "reader",
    tip: "Open the original translation and saved passage.",
  }),
});

export function annotationDiscoveryLabel(translations, count) {
  return translations.length === 1 ? `Saved in ${translations[0]} · ${count}` : `Saved in ${translations.length} other translations`;
}

export function annotationSourceLabel(translation) { return `Open in ${translation}`; }

export function uiActionContract(actionId) {
  const normalized = String(actionId || "").trim().toLowerCase();
  return UI_ACTION_CONTRACTS[normalized] || null;
}

export function uiActionLabel(actionId, { compact = false } = {}) {
  const action = uiActionContract(actionId);
  if (!action) return "";
  return compact ? action.compactLabel : action.label;
}

const DETAIL_VIEW_ID_SET = new Set(Object.values(DETAIL_VIEW_IDS));

export function normalizeDetailViewId(viewId) {
  const normalized = String(viewId || "").trim().toLowerCase();
  return DETAIL_VIEW_ID_SET.has(normalized) ? normalized : "";
}

export const DETAIL_SCROLL_POLICIES = Object.freeze({
  preserve: "preserve",
  reset: "reset",
  restore: "restore",
  revealSection: "reveal-section",
});

const DETAIL_SCROLL_POLICY_SET = new Set(Object.values(DETAIL_SCROLL_POLICIES));

export function normalizeDetailScrollPolicy(policy, fallback = DETAIL_SCROLL_POLICIES.reset) {
  const normalized = String(policy || "").trim().toLowerCase();
  return DETAIL_SCROLL_POLICY_SET.has(normalized) ? normalized : fallback;
}

export const PANEL_EVENTS = Object.freeze({
  activate: "activate",
  disengage: "disengage",
  reset: "reset",
  hover: "hover",
});

export const STUDY_CONTROL_SCHEMA = Object.freeze({
  toolbarSearch: {
    capabilityId: "search",
    dataScope: "book",
    action: "showSearch",
    uiActionId: "search",
    lockOnActivate: true,
  },
  sidePanelOutline: {
    capabilityId: "outlines",
    dataScope: "book",
    action: "showOutline",
    uiActionId: "outline",
    lockOnActivate: true,
  },
  sidePanelInterlinear: {
    capabilityId: "interlinear",
    dataScope: "chapter",
    action: "showInterlinearChapter",
    uiActionId: "language-study",
    lockOnActivate: true,
  },
  verseParallel: {
    capabilityId: null,
    dataScope: "verse",
    action: "showParallelVerse",
    uiActionId: "translations",
    lockOnActivate: true,
  },
  verseReferences: {
    capabilityId: "crossrefs",
    dataScope: "verse",
    action: "showCrossrefs",
    uiActionId: "references",
    lockOnActivate: true,
  },
  verseCommentary: {
    capabilityId: "commentary",
    dataScope: "verse",
    action: "showCommentary",
    uiActionId: "commentary",
    lockOnActivate: true,
  },
  verseInterlinear: {
    capabilityId: "interlinear",
    dataScope: "verse",
    action: "showInterlinearVerse",
    uiActionId: "language-study",
    lockOnActivate: true,
  },
  verseTags: {
    capabilityId: null,
    dataScope: "verse",
    action: "showTagEditor",
    uiActionId: "tags",
    lockOnActivate: true,
  },
});

export function resolveControlState({ capabilityAvailable = true, dataAvailable = true } = {}) {
  if (!capabilityAvailable) {
    return {
      state: CONTROL_STATES.capabilityUnavailable,
      disabled: true,
      available: false,
    };
  }
  if (!dataAvailable) {
    return {
      state: CONTROL_STATES.dataUnavailable,
      disabled: true,
      available: false,
    };
  }
  return {
    state: CONTROL_STATES.enabled,
    disabled: false,
    available: true,
  };
}

export function transitionPanelMode(mode, event) {
  if (event === PANEL_EVENTS.activate) return PANEL_MODES.locked;
  if (event === PANEL_EVENTS.disengage || event === PANEL_EVENTS.reset) return PANEL_MODES.follow;
  return mode === PANEL_MODES.locked ? PANEL_MODES.locked : PANEL_MODES.follow;
}

export function chapterSwipeDirection({ deltaX = 0, deltaY = 0, threshold = 72 } = {}) {
  if (Math.abs(deltaX) < threshold || Math.abs(deltaX) < Math.abs(deltaY) * 1.35) return 0;
  return deltaX < 0 ? 1 : -1;
}

export function interlinearTokenIdentity({ verse, segmentId, tokenIndex, strongCode } = {}) {
  const normalizedVerse = String(verse || "");
  const normalizedIndex = String(tokenIndex ?? "");
  if (segmentId && normalizedIndex) return `segment:${String(segmentId)}:token:${normalizedIndex}`;
  if (normalizedVerse && normalizedIndex) return `verse:${normalizedVerse}:token:${normalizedIndex}`;
  return strongCode ? `strong:${String(strongCode)}` : "";
}
