import { fetchLexiconEntry } from "./data-service.js";
import {
  createTransliterationSymbolHints,
  setLanguageTextWithTooltips,
  setTransliterationTextWithTooltips,
} from "./language-tooltips.js";
import { createStrongReferenceControl } from "./strong-reference-control.js";
import { INTERLINEAR_ORDER_COPY, summarizeInterlinearTransliteration } from "./interlinear-order.js";

const INTERLINEAR_DETAIL_TITLE = "Language Study";
const ENHANCED_ATTRIBUTE = "data-original-language-study";

function createSectionHeading(text, className) {
  const heading = document.createElement("div");
  heading.className = className;
  heading.textContent = text;
  return heading;
}

function languageForCard(card) {
  if (card.dataset.language) return card.dataset.language;
  return String(card.dataset.strongCode || "").toUpperCase().startsWith("H") ? "hebrew" : "greek";
}

function hasLanguageScript(text, language) {
  const value = String(text || "");
  return (language === "hebrew" || language === "aramaic") ? /[\u0590-\u05ff]/u.test(value) : /[\u0370-\u03ff\u1f00-\u1fff]/u.test(value);
}

function validStrongCode(value) {
  const code = String(value || "").trim().toUpperCase();
  return /^[HG]\d+$/u.test(code) ? code : "";
}

function createRelatedEntryControl(item, language, card) {
  const row = document.createElement("li");
  const code = validStrongCode(item?.strong_code);
  const label = String(item?.label || "Related entry").trim();
  if (!code) {
    row.textContent = [item?.strong_code, label].filter(Boolean).join(" — ");
    return row;
  }
  const button = createStrongReferenceControl({ ...item, strong_code: code, language }, {
    label: `${code} — ${label}`,
    onActivate: async () => {
    const section = card.closest(".interlinear-verse-section");
    const entry = await fetchLexiconEntry(code).catch(() => null);
    button.dispatchEvent(new CustomEvent("language-study:open-strong", {
      bubbles: true,
      detail: {
        strongCode: code,
        label,
        language,
        entry,
        verseContext: {
          verse: section?.dataset.verse,
          segmentId: section?.dataset.segmentId || undefined,
          reference: section?.querySelector(":scope > h3")?.textContent?.replace(/\s+— Superscription$/u, ""),
        },
      },
    }));
    },
  });
  button.classList.add("link-button", "compact-link", "original-language-related-link");
  row.append(button);
  return row;
}

async function appendLexicalContext(card, source, language, originalIsScript) {
  const strongCode = String(card.dataset.strongCode || "");
  if (!strongCode) return;
  const entry = await fetchLexiconEntry(strongCode);
  if (!entry || !card.isConnected) return;

  if (!originalIsScript && entry.original_word && hasLanguageScript(entry.original_word, language)) {
    const label = createSectionHeading("Dictionary form", "original-language-card-label");
    const word = document.createElement("div");
    word.className = "original-language-dictionary-word";
    word.lang = language === "hebrew" ? "he" : "grc";
    word.dir = language === "hebrew" ? "rtl" : "ltr";
    setLanguageTextWithTooltips(word, entry.original_word, language);
    source.prepend(label, word);
  }

  const originText = String(entry.word_origin || "").trim();
  const related = Array.isArray(entry.word_origin_refs) ? entry.word_origin_refs.filter((item) => item?.strong_code) : [];
  if (!originText && !related.length) return;

  const details = document.createElement("section");
  details.className = "original-language-word-origin";
  if (originText) {
    details.append(createSectionHeading("Word origin", "original-language-card-label"));
    const origin = document.createElement("p");
    origin.textContent = originText;
    details.append(origin);
  }
  if (related.length) {
    details.append(
      createSectionHeading(
        language === "hebrew" ? "Related Hebrew entries" : "Related Greek entries",
        "original-language-card-label",
      ),
    );
    const list = document.createElement("ul");
    list.className = "original-language-related-entries";
    related.forEach((item) => list.append(createRelatedEntryControl(item, language, card)));
    details.append(list);
  }
  source.after(details);
}

function enhanceWordCard(card) {
  if (!(card instanceof HTMLElement) || card.hasAttribute(ENHANCED_ATTRIBUTE)) return;

  const original = card.querySelector(":scope > .token-original");
  const transliteration = card.querySelector(":scope > .token-translit");
  const meta = card.querySelector(":scope > .token-meta");
  const english = card.querySelector(":scope > .token-english");
  const gloss = card.querySelector(":scope > .token-gloss");

  if (!original || !meta || !english || !gloss) return;

  card.setAttribute(ENHANCED_ATTRIBUTE, "true");
  card.classList.add("original-language-word-card");
  card.setAttribute("role", "listitem");

  const summary = document.createElement("div");
  summary.className = "original-language-word-summary";
  summary.append(createSectionHeading(card.dataset.language ? (card.dataset.translation || "bsb").toUpperCase()+" wording" : "Word meaning", "original-language-card-label"), english, gloss, meta);

  const language = languageForCard(card);
  const originalIsScript = hasLanguageScript(original.textContent, language);
  const source = document.createElement("div");
  source.className = "original-language-word-source";
  const sourceLabel = card.dataset.language ? language[0].toUpperCase() + language.slice(1)
    : originalIsScript ? "Source word" : "Transliteration";
  source.append(createSectionHeading(sourceLabel, "original-language-card-label"), original);
  if (!originalIsScript) {
    original.classList.add("original-language-token-transliteration");
    setTransliterationTextWithTooltips(original, original.textContent, {
      sourceLabel: "Bundled interlinear transliteration",
      language,
    });
  }
  if (originalIsScript && transliteration) {
    const romanization = transliteration.textContent;
    setTransliterationTextWithTooltips(transliteration, romanization, {
      sourceLabel: "Bundled interlinear transliteration", language,
    });
    source.append(transliteration);
  }
  const displayedRomanization = originalIsScript
    ? (!transliteration?.hidden ? transliteration?.textContent : "")
    : original.textContent;
  const hints = createTransliterationSymbolHints(displayedRomanization, { language });
  if (hints) source.append(hints);

  card.prepend(source);
  card.prepend(summary);
  if (!card.dataset.dictionary) appendLexicalContext(card, source, language, originalIsScript);
}

function languageForTokenList(tokenList) {
  return tokenList.querySelector(":scope > .interlinear-token[data-strong-code^='H']") ? "hebrew" : "greek";
}

function cardOrderTransliteration(tokenList) {
  return summarizeInterlinearTransliteration(
    [...tokenList.querySelectorAll(":scope > .interlinear-token")].map((card) => ({
      transliteration: card.querySelector(":scope > .token-translit")?.textContent,
      original: card.querySelector(":scope > .token-original")?.textContent,
    })),
  );
}

function createSourceList(tokenList) {
  const language = languageForTokenList(tokenList);
  const sourceList = document.createElement("div");
  sourceList.className = "source-text-list";
  const unavailable = document.createElement("p");
  unavailable.className = "original-language-source-unavailable";
  unavailable.textContent = `Original ${language === "hebrew" ? "Hebrew" : "Greek"} source text unavailable.`;
  sourceList.append(unavailable);
  return sourceList;
}

function decorateSourceList(sourceList, tokenList) {
  const language = languageForTokenList(tokenList);
  sourceList.classList.add("original-language-source-card");
  sourceList.prepend(
    createSectionHeading(language === "hebrew" ? "Original Hebrew" : "Original Greek", "original-language-section-label"),
  );
  // Source rows retain their own witness text, including reading alternatives.
  // Interlinear tuple order is not authoritative alignment to any of these rows.
  if (sourceList.querySelector(".source-text")) sourceList.dataset.sequenceOrder = "source-witness";
}

function decorateCardOrder(tokenList) {
  const summary = cardOrderTransliteration(tokenList);
  const languages = new Set([...tokenList.querySelectorAll(":scope > .interlinear-token")].map(languageForCard));
  const language = languages.size === 1 ? languages.values().next().value : "";
  tokenList.dataset.sequenceOrder = summary.order;
  const heading = createSectionHeading(INTERLINEAR_ORDER_COPY.heading, "original-language-section-heading");
  const note = document.createElement("p");
  note.className = "original-language-order-note reference-label";
  note.textContent = INTERLINEAR_ORDER_COPY.note;
  tokenList.before(heading, note);
  if (!summary.text) return;
  const row = document.createElement("div");
  row.className = "original-language-transliteration-row";
  row.dataset.sequenceOrder = summary.order;
  row.dataset.transliterationCoverage = `${summary.available}/${summary.total}`;
  const label = document.createElement("div");
  label.className = "reference-label";
  label.textContent = summary.label;
  const text = document.createElement("div");
  text.className = "original-language-transliteration";
  text.dir = "ltr";
  setTransliterationTextWithTooltips(text, summary.text, {
    sourceLabel: INTERLINEAR_ORDER_COPY.sourceLabel,
    language,
  });
  if (!summary.complete) note.append(" […] marks a card without supplied transliteration.");
  row.append(label, text);
  // The derived sequence belongs with the cards, never inside a source-text row.
  tokenList.before(row);
}

function enhanceVerseSection(section) {
  if (!(section instanceof HTMLElement) || section.hasAttribute(ENHANCED_ATTRIBUTE)) return;

  const reference = section.querySelector(":scope > h3");
  let sourceList = section.querySelector(":scope > .source-text-list");
  const tokenList = section.querySelector(":scope > .interlinear-token-list");
  if (!reference || !tokenList) return;

  const berean = document.documentElement.dataset.edition === "berean";
  if (!sourceList && !berean) {
    sourceList = createSourceList(tokenList);
    tokenList.before(sourceList);
  }

  section.setAttribute(ENHANCED_ATTRIBUTE, "true");
  section.classList.add("original-language-verse-card");
  reference.classList.add("original-language-verse-reference");

  if (sourceList) decorateSourceList(sourceList, tokenList);

  tokenList.classList.add("original-language-word-grid");
  tokenList.setAttribute("role", "list");
  tokenList.setAttribute("aria-label", `${reference.textContent.trim()} word-by-word study in bundled interlinear order`);
  if (!berean) decorateCardOrder(tokenList);
  tokenList.querySelectorAll(":scope > .interlinear-token").forEach(enhanceWordCard);
}

function ensureStudyIntroduction(root) {
  if (!(root instanceof HTMLElement) || root.querySelector(":scope > .original-language-study-intro")) return;

  const intro = document.createElement("section");
  intro.className = "original-language-study-intro";
  const eyebrow = document.createElement("div");
  eyebrow.className = "original-language-study-eyebrow";
  eyebrow.textContent = "Original Language Study";
  const summary = document.createElement("p");
  summary.textContent =
    "Read the source texts in their own order, then inspect the interlinear word cards with English senses, Strong's references, morphology, transliteration, and study tools. Card order is not a verified source-text alignment.";
  if (document.documentElement.dataset.edition === "berean") {
    summary.textContent = document.documentElement.dataset.primary === "kjv"
      ? "KJV cards follow the tagged English wording. The Hebrew and Greek words are Strong’s dictionary forms."
      : "Cards follow the Berean tables. English wording can span several source words. Strong’s numbers are shown where supplied.";
    intro.append(summary);
  } else intro.append(eyebrow, summary);

  const contextTabs = root.querySelector(":scope > .verse-context-tabs");
  if (contextTabs) contextTabs.after(intro);
  else root.prepend(intro);
}

function enhanceInterlinearPicker(picker) {
  if (!(picker instanceof HTMLElement) || picker.hasAttribute(ENHANCED_ATTRIBUTE)) return;
  picker.setAttribute(ENHANCED_ATTRIBUTE, "true");
  picker.classList.add("original-language-study-picker");
  const intro = picker.querySelector(":scope > p");
  if (intro) {
    if (document.documentElement.dataset.edition === "berean") {
      intro.textContent = document.documentElement.dataset.primary === "kjv"
        ? "Choose Language to see KJV phrases and their Strong’s dictionary forms."
        : "Choose Language beside a verse to study individual words, grammar and transliteration.";
      return;
    }
    intro.textContent =
      "Choose a verse to read the source texts and inspect interlinear word cards with Strong's, morphology, glosses, transliteration, and personal study controls. Cards retain the bundled interlinear order, not verified source-text order.";
  }
}

function enhanceOriginalLanguageStudy() {
  const detailTitle = document.getElementById("detailTitle");
  const detailContent = document.getElementById("detailContent");
  if (!detailTitle || !detailContent || detailTitle.textContent.trim() !== INTERLINEAR_DETAIL_TITLE) return;

  detailContent.querySelectorAll(".interlinear-lazy-reader").forEach(ensureStudyIntroduction);
  detailContent.querySelectorAll(".interlinear-verse-section").forEach(enhanceVerseSection);
  detailContent.querySelectorAll(".interlinear-picker").forEach(enhanceInterlinearPicker);
}

let enhancementQueued = false;
function queueStudyEnhancement() {
  if (enhancementQueued) return;
  enhancementQueued = true;
  window.requestAnimationFrame(() => {
    enhancementQueued = false;
    enhanceOriginalLanguageStudy();
  });
}

const detailTitle = document.getElementById("detailTitle");
const detailContent = document.getElementById("detailContent");
const observer = new MutationObserver(queueStudyEnhancement);
if (detailTitle) observer.observe(detailTitle, { childList: true, characterData: true, subtree: true });
if (detailContent) observer.observe(detailContent, { childList: true, subtree: true });

document.getElementById("showInterlinear")?.addEventListener("click", queueStudyEnhancement);
document.addEventListener("click", (event) => {
  const target = event.target;
  if (target instanceof Element && target.closest(".verse-context-tabs")) queueStudyEnhancement();
});

queueStudyEnhancement();
