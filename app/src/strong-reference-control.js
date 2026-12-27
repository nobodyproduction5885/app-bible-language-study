import { fetchLexiconEntry } from "./data-service.js";

const SEE_REFERENCE_PATTERN = /see (GREEK|HEBREW) ([^\n]+)/gu;
const COMPARE_REFERENCE_PATTERN = /\bcompare(?:[ \t]+with)?[ \t]+/giu;
const COMPARE_LABEL_PATTERN = /[\p{L}\p{M}\p{N}'’\-]+/uy;
const COMPARE_SEPARATOR_PATTERN = /(?:[ \t]*,[ \t]*(?:and[ \t]+)?|[ \t]+and[ \t]+)/iuy;

export function compactStrongDefinition(entry) {
  return (
    entry?.short_definition ||
    entry?.meaning ||
    entry?.concordance_definition ||
    String(entry?.strongs_concordance || "").split("\n").map((line) => line.trim()).find(Boolean) ||
    ""
  );
}

export function strongReferencePreview(entry, ref, label) {
  if (!entry) return `${label}${ref?.strong_code ? ` (${ref.strong_code})` : ""}`;
  const original = entry.original_word || label;
  const transliteration = entry.transliteration && entry.transliteration !== original ? entry.transliteration : "";
  const language = entry.language === "hebrew" ? "Hebrew" : entry.language === "greek" ? "Greek" : "";
  return [original, transliteration, ref?.strong_code, language, compactStrongDefinition(entry)].filter(Boolean).join(" · ");
}

function refreshVisibleTooltip(button) {
  if (!button.isConnected) return;
  if (!button.matches(":hover") && document.activeElement !== button) return;
  button.dispatchEvent(new Event("pointerover", { bubbles: true }));
}

function normalizedReferenceLabel(value) {
  return String(value || "")
    .trim()
    .replace(/[).,;:]+$/g, "")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/’/gu, "'")
    .toLowerCase();
}

function referenceLabels(ref) {
  return [
    ref?.label,
    ref?.original_word,
    ref?.transliteration,
    ref?.xlit,
    ref?.lemma,
    ref?.strong_code,
  ]
    .map(normalizedReferenceLabel)
    .filter(Boolean);
}

function findStrongReference(refs, label, language = "") {
  const key = normalizedReferenceLabel(label);
  if (!key || !Array.isArray(refs)) return null;
  const candidates = refs.filter((item) => {
    if (!/^[HG]\d+$/u.test(String(item?.strong_code || "").toUpperCase())) return false;
    if (language && item?.language !== language) return false;
    return referenceLabels(item).includes(key);
  });
  // Normalized aliases may collide. Never select the first of different destinations.
  const destinations = new Set(candidates.map((item) => item.strong_code.toUpperCase()));
  return destinations.size === 1 ? candidates[0] : null;
}

export function strongReferenceDisplayLabel(ref, label = ref?.label || ref?.strong_code || "Strong's", entry = null) {
  const transliteration = typeof entry?.transliteration === "string" ? entry.transliteration.trim() : "";
  if (/\p{L}/u.test(transliteration)) return transliteration;
  return String(label || "").trim();
}

export function createStrongReferenceControl(ref, { label = ref?.label || ref?.strong_code || "Strong's", onActivate, resolveOriginLabel = false } = {}) {
  const code = /^[HG]\d+$/u.test(String(ref?.strong_code || "").toUpperCase())
    ? String(ref.strong_code).toUpperCase()
    : "";
  if (!code) return null;
  const item = { ...ref, strong_code: code };
  let displayLabel = strongReferenceDisplayLabel(item, label);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "strong-inline-link definition-tooltip";
  // Keep a dedicated text node so origin code annotations and focus survive hydration.
  const labelNode = document.createTextNode(displayLabel);
  button.append(labelNode);
  button.dataset.tooltip = `${displayLabel} (${code}) — Loading definition…`;
  button.setAttribute("aria-label", `Open Strong's ${displayLabel}, ${code}`);
  let hydration;
  const hydrate = () => {
    if (!hydration) {
      hydration = fetchLexiconEntry(code).catch(() => null).then((entry) => {
        if (resolveOriginLabel) {
          displayLabel = strongReferenceDisplayLabel(item, label, entry);
          labelNode.textContent = displayLabel;
          button.setAttribute("aria-label", `Open Strong's ${displayLabel}, ${code}`);
        }
        button.dataset.tooltip = strongReferencePreview(entry, item, displayLabel);
        button.dataset.previewReady = "true";
        refreshVisibleTooltip(button);
        return entry;
      });
    }
    return hydration;
  };
  button.addEventListener("pointerenter", hydrate);
  button.addEventListener("focus", hydrate);
  button.addEventListener("pointerdown", hydrate);
  button.addEventListener("click", () => onActivate?.(item));
  if (resolveOriginLabel) hydrate();
  return button;
}

// Show Greek source components only when the actual bundled origin phrase
// and unambiguous, same-language Strong's references independently agree.
// Never infer lexical relationships from ordinary prose or substring matches.
const ORIGIN_COMPONENT_CHAR = /[\p{L}\p{M}\p{N}'’\-]/u;
function explicitGreekOriginMatches(text, refs, originText) {
  if (!Array.isArray(refs) || typeof originText !== "string") return [];
  const origin = originText.trim();
  if (!origin.startsWith("From ")) return [];
  const start = text.indexOf(origin);
  if (start < 0) return [];
  const folded = origin.toLocaleLowerCase("en-US");
  const matches = [];
  for (const item of refs) {
    if (item?.language !== "greek" || typeof item.label !== "string") continue;
    const label = item.label.trim();
    if (!label || label.length > 80) continue;
    const ref = findStrongReference(refs, label, "greek");
    if (!ref || ref.strong_code !== item.strong_code) continue;
    const search = label.toLocaleLowerCase("en-US");
    let offset = 0;
    while ((offset = folded.indexOf(search, offset)) >= 0) {
      const before = origin[offset - 1] || "";
      const after = origin[offset + search.length] || "";
      if (!ORIGIN_COMPONENT_CHAR.test(before) && !ORIGIN_COMPONENT_CHAR.test(after)) {
        matches.push({
          start: start + offset, end: start + offset + search.length,
          label: origin.slice(offset, offset + search.length),
          language: "greek", ref, sourceOrigin: true,
        });
      }
      offset += Math.max(1, search.length);
    }
  }
  return matches;
}

export function resolveStrongSeeSegments(text, refs = [], { originText = "" } = {}) {
  const value = String(text || "");
  const matches = [];

  SEE_REFERENCE_PATTERN.lastIndex = 0;
  for (const match of value.matchAll(SEE_REFERENCE_PATTERN)) {
    const language = match[1].toLowerCase();
    const rawLabel = match[2].trim();
    const label = rawLabel.replace(/[).,;:]+$/g, "");
    const leadingSpace = match[2].length - match[2].trimStart().length;
    const start = match.index + match[0].lastIndexOf(match[2]) + leadingSpace;
    matches.push({ start, end: start + label.length, label, language, ref: findStrongReference(refs, label, language) });
  }
  SEE_REFERENCE_PATTERN.lastIndex = 0;

  COMPARE_REFERENCE_PATTERN.lastIndex = 0;
  for (const match of value.matchAll(COMPARE_REFERENCE_PATTERN)) {
    let offset = match.index + match[0].length;
    // Only explicit list separators extend a comparison. Ordinary following prose
    // is not auto-linked merely because it contains a known transliteration.
    while (offset < value.length) {
      COMPARE_LABEL_PATTERN.lastIndex = offset;
      const labelMatch = COMPARE_LABEL_PATTERN.exec(value);
      if (!labelMatch) break;
      const label = labelMatch[0];
      const end = offset + label.length;
      matches.push({ start: offset, end, label, language: "", ref: findStrongReference(refs, label) });
      COMPARE_SEPARATOR_PATTERN.lastIndex = end;
      const separator = COMPARE_SEPARATOR_PATTERN.exec(value);
      if (!separator) break;
      offset = end + separator[0].length;
    }
  }
  COMPARE_REFERENCE_PATTERN.lastIndex = 0;
  COMPARE_LABEL_PATTERN.lastIndex = 0;
  COMPARE_SEPARATOR_PATTERN.lastIndex = 0;

  matches.push(...explicitGreekOriginMatches(value, refs, originText));
  matches.sort((a, b) => a.start - b.start || a.end - b.end);
  const segments = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start < cursor) continue;
    if (match.start > cursor) segments.push({ text: value.slice(cursor, match.start) });
    segments.push({
      text: "",
      label: match.label,
      language: match.language || match.ref?.language || "",
      ref: match.ref,
      ...(match.sourceOrigin ? { sourceOrigin: true } : {}),
    });
    cursor = match.end;
  }
  if (cursor < value.length) segments.push({ text: value.slice(cursor) });
  return segments;
}
