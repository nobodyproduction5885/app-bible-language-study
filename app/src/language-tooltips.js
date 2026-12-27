import { loadLanguageMetadata } from "./data-service.js";
import { analyzeOriginalWord, gematriaValueForUnit, languageUnitDisplayGlyph, wordHasLanguageScript } from "./language.js";

const HEBREW_RUN = /[\u0591-\u05c7\u05d0-\u05ea]+/gu;
const GREEK_RUN = /[\u0300-\u036f\u0370-\u03ff\u1f00-\u1fff]+/gu;
const TRANSLITERATION_SYMBOLS = new Map([
  ["ā", "Long 'ah' (roughly as in father); the line marks vowel length, not stress"],
  ["ē", "Long 'ay' (roughly as in say); the line marks vowel length, not stress"],
  ["ī", "Long 'ee' (roughly as in see); the line marks vowel length, not stress"],
  ["ō", "Long 'oh' (roughly as in go); the line marks vowel length, not stress"],
  ["ū", "Long 'oo' (roughly as in moon); the line marks vowel length, not stress"],
  ["â", "A vowel marked by a circumflex; this source does not establish one exact sound"],
  ["ê", "E vowel marked by a circumflex; this source does not establish one exact sound"],
  ["î", "I vowel marked by a circumflex; this source does not establish one exact sound"],
  ["ô", "O vowel marked by a circumflex; this source does not establish one exact sound"],
  ["û", "U vowel marked by a circumflex; this source does not establish one exact sound"],
  ["ḥ", "A stronger, throaty h sound; not the ordinary English h"],
  ["ṣ", "An s-like consonant distinguished from plain s; no exact English match"],
  ["ṭ", "A t-like consonant distinguished from plain t; no exact English match"],
  ["ḏ", "A d-like consonant distinguished from plain d; source-specific sound"],
  ["ḵ", "A k-like consonant distinguished from plain k; source-specific sound"],
  ["ṯ", "A t-like consonant distinguished from plain t; source-specific sound"],
  ["š", "'Sh' as in ship"],
  ["ś", "An s sound distinguished from other s symbols in this Hebrew convention"],
  ["‘", "Ayin: a throat consonant, with no simple English equivalent"],
  ["’", "Aleph: a throat catch, approximately like the break in uh-oh"],
  ["ʿ", "Ayin: a throat consonant, with no simple English equivalent"],
  ["·", "A syllable or word-part break; do not pronounce the dot"],
]);
const HEBREW_ONLY_TRANSLITERATION = new Set(["ḥ", "ṣ", "ṭ", "ḏ", "ḵ", "ṯ", "š", "ś", "‘", "’", "ʿ"]);
let tooltipLayer = null;
let activeTooltipTarget = null;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function tooltipTarget(node) {
  return node?.closest?.(
    ".language-letter-hover[data-tooltip], .letter-unit[data-tooltip], .transliteration-symbol[data-tooltip], .definition-tooltip[data-tooltip], .strong-token[data-tooltip]:not([data-suppress-tooltip]), .strong-token[data-layer-tooltip]:not([data-suppress-tooltip])",
  ) || null;
}

function tooltipText(target) {
  return target?.dataset?.layerTooltip || target?.dataset?.tooltip || "";
}

function isReaderStrongTooltip(target) {
  return Boolean(target?.classList?.contains("strong-token"));
}

function detachReaderStrongPseudoTooltip(target) {
  if (!isReaderStrongTooltip(target) || !target.dataset.tooltip) return;
  target.dataset.layerTooltip = target.dataset.tooltip;
  delete target.dataset.tooltip;
}

function restoreReaderStrongPseudoTooltip(target) {
  if (!isReaderStrongTooltip(target) || !target.dataset.layerTooltip) return;
  target.dataset.tooltip = target.dataset.layerTooltip;
  delete target.dataset.layerTooltip;
}

function ensureTooltipLayer() {
  if (typeof document === "undefined") return null;
  if (tooltipLayer) return tooltipLayer;

  tooltipLayer = document.createElement("div");
  tooltipLayer.className = "language-tooltip-layer";
  // Placement below is synchronous. The global reduced-motion duration must
  // not turn its default transition-property:all into a move from (0, 0).
  // Keep this with the inline geometry owned by this positioning controller.
  tooltipLayer.style.transitionProperty = "none";
  tooltipLayer.setAttribute("role", "tooltip");
  tooltipLayer.hidden = true;
  document.body.append(tooltipLayer);

  function hideTooltip() {
    const previousTarget = activeTooltipTarget;
    activeTooltipTarget = null;
    tooltipLayer.hidden = true;
    tooltipLayer.textContent = "";
    restoreReaderStrongPseudoTooltip(previousTarget);
  }

  function positionTooltip(target) {
    if (!target || !target.isConnected || tooltipLayer.hidden) return;
    const rect = target.getBoundingClientRect();
    const margin = 10;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const panelRect = target.closest?.(".detail-pane")?.getBoundingClientRect();
    const bounds = panelRect
      ? {
          left: Math.max(margin, panelRect.left + margin),
          right: Math.min(viewportWidth - margin, panelRect.right - margin),
          top: Math.max(margin, panelRect.top + margin),
          bottom: Math.min(viewportHeight - margin, panelRect.bottom - margin),
        }
      : { left: margin, right: viewportWidth - margin, top: margin, bottom: viewportHeight - margin };
    tooltipLayer.style.maxWidth = `${Math.max(120, Math.min(320, bounds.right - bounds.left))}px`;
    const tooltipRect = tooltipLayer.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const above = rect.top - tooltipRect.height - margin;
    const below = rect.bottom + margin;
    const left = clamp(centerX - tooltipRect.width / 2, bounds.left, bounds.right - tooltipRect.width);
    let top = clamp(above >= bounds.top ? above : below, bounds.top, bounds.bottom - tooltipRect.height);
    const chapter = isReaderStrongTooltip(target) && target.closest("#chapterContent");
    if (chapter) {
      const headings = [document.querySelector("#chapterTitle"), ...chapter.querySelectorAll(".presentation-block.section_heading, .presentation-block.psalm_superscription")]
        .filter(node => node?.getClientRects().length).map(node => node.getBoundingClientRect());
      const overlapsHeading = y => headings.some(heading => left < heading.right && left + tooltipRect.width > heading.left && y < heading.bottom && y + tooltipRect.height > heading.top);
      // Keep normal placement unless this Reader definition would cover a
      // heading and the complete alternative fits without covering one.
      if (overlapsHeading(top) && below >= bounds.top && below + tooltipRect.height <= bounds.bottom && !overlapsHeading(below)) top = below;
    }
    tooltipLayer.style.left = `${left}px`;
    tooltipLayer.style.top = `${top}px`;
  }

  function showTooltip(target) {
    const text = tooltipText(target);
    if (!text) {
      hideTooltip();
      return;
    }
    if (activeTooltipTarget && activeTooltipTarget !== target) {
      restoreReaderStrongPseudoTooltip(activeTooltipTarget);
    }
    activeTooltipTarget = target;
    detachReaderStrongPseudoTooltip(target);
    tooltipLayer.textContent = text;
    tooltipLayer.hidden = false;
    tooltipLayer.style.left = "0px";
    tooltipLayer.style.top = "0px";
    positionTooltip(target);
  }

  document.addEventListener("pointerover", (event) => {
    const target = tooltipTarget(event.target);
    if (target) showTooltip(target);
  });
  document.addEventListener("mouseover", (event) => {
    const target = tooltipTarget(event.target);
    if (target) showTooltip(target);
  });
  document.addEventListener("pointermove", (event) => {
    const target = tooltipTarget(event.target) || activeTooltipTarget;
    if (target === activeTooltipTarget) positionTooltip(target);
  });
  document.addEventListener("mousemove", (event) => {
    const target = tooltipTarget(event.target) || activeTooltipTarget;
    if (target === activeTooltipTarget) positionTooltip(target);
  });
  document.addEventListener("pointerout", (event) => {
    if (!activeTooltipTarget) return;
    const next = event.relatedTarget;
    if (!next || !activeTooltipTarget.contains(next)) hideTooltip();
  });
  document.addEventListener("mouseout", (event) => {
    if (!activeTooltipTarget) return;
    const next = event.relatedTarget;
    if (!next || !activeTooltipTarget.contains(next)) hideTooltip();
  });
  document.addEventListener("focusin", (event) => {
    const target = tooltipTarget(event.target);
    if (target) showTooltip(target);
  });
  document.addEventListener("focusout", (event) => {
    if (activeTooltipTarget && event.target === activeTooltipTarget) hideTooltip();
  });
  document.addEventListener("click", (event) => {
    const target = tooltipTarget(event.target);
    if (target?.classList.contains("transliteration-symbol")) {
      event.stopPropagation();
      showTooltip(target);
      return;
    }
    if (isReaderStrongTooltip(activeTooltipTarget)) {
      hideTooltip();
      return;
    }
    if (activeTooltipTarget?.classList.contains("transliteration-symbol")) hideTooltip();
  });
  // A live symbol explanation owns its own Escape. Consume before the
  // Reader's general document-keydown Escape reset (and the mobile Study
  // drawer) so dismissing one hint never clears the selected word.
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !activeTooltipTarget?.classList.contains("transliteration-symbol")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    hideTooltip();
  }, true);
  window.addEventListener("scroll", () => positionTooltip(activeTooltipTarget), true);
  window.addEventListener("resize", () => positionTooltip(activeTooltipTarget));

  return tooltipLayer;
}

function displayMarkChar(record) {
  const char = record.mark?.char || record.char || "";
  return char.match(/\p{Mark}/u) ? `\u25CC${char}` : char;
}

export function languageUnitText(unit) {
  return languageUnitDisplayGlyph(unit);
}

function descriptionForTransliterationSymbol(character, language = "") {
  const meaning = TRANSLITERATION_SYMBOLS.get(character) || "";
  if (language === "greek" && HEBREW_ONLY_TRANSLITERATION.has(character)) {
    return "This symbol is defined for Hebrew in the bundled convention; its meaning or sound is not verified for this Greek form";
  }
  return meaning;
}

// One shared catalog for inline symbols and their concise explanations.
// Preserve displayed spelling and do not guess unattested phonetic readings.
export function transliterationGuideSymbols(text, language = "") {
  const seen = new Set();
  const entries = [];
  for (const character of String(text || "")) {
    const description = descriptionForTransliterationSymbol(character, language);
    if (description && !seen.has(character)) {
      seen.add(character);
      entries.push({ character, description });
    }
  }
  return entries;
}

export function transliterationSymbolDescription(character, sourceLabel = "Bundled Strong's/interlinear transliteration", language = "") {
  const description = descriptionForTransliterationSymbol(character, language);
  return description ? character + ": " + description + "." : "";
}

// Small tappable symbols reuse the same Hebrew-letter tooltip layer.
// No whole-word pronunciation is invented from transliteration notation.
export function createTransliterationSymbolHints(text, options = {}) {
  if (typeof document === "undefined") return null;
  const symbols = transliterationGuideSymbols(text, options.language || "");
  if (!symbols.length) return null;
  const wrap = document.createElement("span");
  wrap.className = "transliteration-symbol-hints";
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "Symbols in " + String(text));
  const label = document.createElement("span");
  label.className = "transliteration-symbol-hints-label";
  label.textContent = "Symbols";
  wrap.append(label);
  ensureTooltipLayer();
  for (const { character, description } of symbols) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "transliteration-symbol transliteration-symbol-chip";
    button.textContent = character;
    button.dataset.tooltip = character + ": " + description + ".";
    button.setAttribute("aria-label", button.dataset.tooltip);
    wrap.append(button);
  }
  return wrap;
}

export function setTransliterationTextWithTooltips(node, text, options = {}) {
  const source = String(text || "");
  const sourceLabel = options.sourceLabel || "Bundled Strong's/interlinear transliteration";
  node.dataset.transliterationConvention = "bundled-strongs-interlinear";
  node.setAttribute("aria-description", `${sourceLabel}. Tap underlined symbols for short, approximate sound hints. This is not audio.`);
  node.title = "Tap underlined symbols for a brief sound or meaning hint.";
  node.replaceChildren();
  ensureTooltipLayer();
  for (const character of source) {
    const description = transliterationSymbolDescription(character, sourceLabel, options.language || "");
    if (!description) {
      node.append(document.createTextNode(character));
      continue;
    }
    const symbol = document.createElement("button");
    symbol.type = "button";
    symbol.className = "transliteration-symbol";
    symbol.textContent = character;
    symbol.dataset.tooltip = description;
    symbol.setAttribute("aria-label", description);
    node.append(symbol);
  }
  return Boolean(source);
}

function wordInfoLines(wordInfo) {
  if (!wordInfo) return [];
  if (typeof wordInfo === "string") return [wordInfo];
  const lines = [];
  if (wordInfo.original) lines.push(String(wordInfo.original));
  if (wordInfo.meaning) lines.push(String(wordInfo.meaning));
  const metadata = [wordInfo.strongCode, wordInfo.transliteration].filter(Boolean).join(" · ");
  if (metadata) lines.push(metadata);
  return lines;
}

export function languageUnitTooltip(unit, language, options = {}) {
  ensureTooltipLayer();
  const letter = unit.letter;
  const letterName = letter?.name || unit.marks?.[0]?.mark?.name || unit.code_point;
  const sound = letter?.transliteration || letter?.sound || "";
  const value = language === "hebrew" ? gematriaValueForUnit(unit) : 0;
  const glyph = languageUnitText(unit);
  const wordLines = wordInfoLines(options.wordInfo);
  const parts = [];
  if (wordLines.length) parts.push(...wordLines, "");
  parts.push(`${glyph}  ${letterName}`);
  if (sound) parts.push(`sound: ${sound}`);
  if (value) parts.push(`gematria: ${value}`);

  const markText = (unit.marks || [])
    .map((record) => {
      const mark = record.mark;
      return [displayMarkChar(record), mark?.short_label || mark?.name || record.code_point].filter(Boolean).join(" ");
    })
    .filter(Boolean)
    .join(", ");
  if (markText) parts.push(`marks: ${markText}`);
  return parts.join("\n");
}

function normalizeLookupKey(text, language) {
  const normalized = String(text || "").normalize("NFD");
  const letterPattern = language === "greek" ? /[\u0370-\u03ff\u1f00-\u1fff]/gu : /[\u05d0-\u05ea]/gu;
  return Array.from(normalized.matchAll(letterPattern), (match) => match[0]).join("");
}

function lookupWordInfo(text, language, options) {
  if (options.wordInfo) return options.wordInfo;
  const lookup = options.wordInfoLookup;
  if (!lookup) return null;
  const exact = String(text || "").normalize("NFD");
  return lookup.get(exact) || lookup.get(normalizeLookupKey(text, language)) || null;
}

function renderAnalyzedRun(text, language, metadata, options = {}) {
  const word = document.createElement("span");
  word.className = `language-word-hover ${language}`;
  ensureTooltipLayer();
  const analysis = analyzeOriginalWord(text, language, metadata);
  const wordInfo = lookupWordInfo(text, language, options);
  analysis.units.forEach((unit) => {
    const span = document.createElement("span");
    span.className = unit.standalone ? "language-letter-hover mark-hover" : "language-letter-hover";
    span.textContent = languageUnitText(unit);
    span.dataset.tooltip = languageUnitTooltip(unit, language, { wordInfo });
    span.setAttribute("aria-label", span.dataset.tooltip);
    span.tabIndex = 0;
    word.append(span);
  });
  return word;
}

export function initializeLanguageTooltips() {
  ensureTooltipLayer();
}

export function renderLanguageTextWithTooltips(text, language, metadata, options = {}) {
  const source = String(text || "");
  const pattern = language === "greek" ? GREEK_RUN : HEBREW_RUN;
  const fragment = document.createDocumentFragment();
  let cursor = 0;

  for (const match of source.matchAll(pattern)) {
    const index = match.index || 0;
    if (index > cursor) fragment.append(document.createTextNode(source.slice(cursor, index)));
    fragment.append(renderAnalyzedRun(match[0], language, metadata, options));
    cursor = index + match[0].length;
  }

  if (cursor < source.length) fragment.append(document.createTextNode(source.slice(cursor)));
  return fragment;
}

export function setLanguageTextWithTooltips(node, text, language, options = {}) {
  const source = String(text || "");
  node.textContent = source;
  if ((language !== "hebrew" && language !== "greek") || !wordHasLanguageScript(source, language)) return false;

  loadLanguageMetadata(language)
    .then((metadata) => {
      if (!metadata) return;
      node.replaceChildren(renderLanguageTextWithTooltips(source, language, metadata, options));
    })
    .catch(() => {
      node.textContent = source;
    });
  return true;
}

// This module is part of the statically imported Study surface. Install the
// shared fixed layer once so Reader Strong tokens get viewport-safe previews
// before any language-specific detail happens to initialize it.
if (typeof document !== "undefined") ensureTooltipLayer();
