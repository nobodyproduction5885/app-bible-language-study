import { adjacentLexiconEntry, fetchLexiconEntry, loadBookInterlinear } from "../data-service.js";
import { analyzeOriginalWord, languageUnitDisplayGlyph } from "../language.js";

function node(tag, css, text) {
  const el = document.createElement(tag);
  if (css) el.className = css;
  if (text) el.textContent = text;
  return el;
}

function lookupButton(label, css, code, open) {
  const control = node("button", css, label);
  control.type = "button";
  control.setAttribute("aria-haspopup", "dialog");
  control.addEventListener("click", () => open(code, control));
  return control;
}

const limit = prefix => prefix === "G" ? 5624 : 8674;

// Strong's derivations sometimes use leading zeros, including H03091 in G2424.
export function dictionaryText(text, current, open, css = "sc-related") {
  const fragment = document.createDocumentFragment();
  for (const part of text.split(/(\b[GH]\d+\b)/g)) {
    if (!/^[GH]\d+$/.test(part)) { fragment.append(part); continue; }
    const number = Number(part.slice(1));
    const code = part[0] + number;
    if (!number || code === current || number > limit(part[0])) fragment.append(part);
    else fragment.append(lookupButton(code, css, code, open));
  }
  return fragment;
}

export async function bereanForms(book, chapter, verse, code, index) {
  const data = book && (await loadBookInterlinear(book, "bsb")).data;
  const tokens = data?.chapters?.[chapter]?.[verse] || [];
  const seen = new Set();
  return tokens.filter(token => {
    if (token[4] !== code || (index != null && token[0] !== index)) return false;
    const key = [token[1], token[3], token[9]].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function script(word, language) {
  const original = node("bdi", "", word);
  original.lang = language === "Greek" ? "grc" : language === "Aramaic" ? "arc" : "he";
  original.dir = language === "Greek" ? "ltr" : "rtl";
  return original;
}

function row(list, label, value) {
  if (!value) return;
  const dd = node("dd");
  dd.append(value);
  list.append(node("dt", "", label), dd);
}

// English letter names and common transliteration symbols are a reading aid.
// They are not a pronunciation inferred for the entire word.
const alphabet = {
  greek: ["αβγδεζηθικλμνξοπρσςτυφχψωϛ",
    "Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho Sigma Sigma Tau Upsilon Phi Chi Psi Omega Stigma",
    "a b g d e z ē th i k l m n x o p r s s t y ph ch ps ō st"],
  hebrew: ["אבגדהוזחטיךכלםמןנסעףפץצקרשת",
    "Aleph Bet Gimel Dalet He Vav Zayin Het Tet Yod Kaf Kaf Lamed Mem Mem Nun Nun Samekh Ayin Pe Pe Tsadi Tsadi Qof Resh Shin Tav",
    "ʾ b g d h w z ḥ ṭ y k k l m m n n s ʿ p p ṣ ṣ q r š t"],
};
const marks = new Map([
  [0x300,"Grave"], [0x301,"Acute"], [0x308,"Diaeresis"], [0x313,"Smooth breathing"],
  [0x314,"Rough breathing"], [0x342,"Circumflex"], [0x345,"Iota subscript"],
  [0x5b0,"Sheva"], [0x5b1,"Hataf segol"], [0x5b2,"Hataf patah"], [0x5b3,"Hataf qamats"],
  [0x5b4,"Hiriq"], [0x5b5,"Tsere"], [0x5b6,"Segol"], [0x5b7,"Patah"], [0x5b8,"Qamats"],
  [0x5b9,"Holam"], [0x5ba,"Holam haser"], [0x5bb,"Qubuts"], [0x5bc,"Dagesh or mapiq"],
  [0x5bd,"Meteg"], [0x5c1,"Shin dot"], [0x5c2,"Sin dot"], [0x5c7,"Qamats qatan"],
]);

function breakdown(item, language) {
  const section = node("section", "ws-breakdown");
  section.append(node("h4", "", language + " word breakdown"));
  const [letters, names, symbols] = alphabet[item.language];
  const grid = node("div", "ws-letters");
  grid.dir = item.language === "greek" ? "ltr" : "rtl";
  const signs = new Set();
  // Analyze the dictionary headword, not a differently inflected verse form.
  const { units } = analyzeOriginalWord(item.original_word, item.language);
  for (const unit of units) {
    const i = letters.indexOf(unit.char.toLowerCase());
    if (i < 0) continue;
    const glyph = languageUnitDisplayGlyph(unit);
    const sin = unit.char === "ש" && glyph.includes("\u05c2");
    const tile = node("div");
    tile.dir = "ltr";
    tile.append(script(glyph, language), node("span", "", sin ? "Sin" : names.split(" ")[i]),
      node("small", "", sin ? "ś" : symbols.split(" ")[i]));
    grid.append(tile);
    for (const mark of unit.marks) if (marks.has(mark.char.codePointAt(0))) signs.add(mark.char);
  }
  section.append(grid);
  if (signs.size) {
    const tags = node("div", "ws-marks");
    section.append(node("h5", "", "Marks and symbols"), tags);
    for (const char of signs) {
      const tag = node("span");
      tag.append(script("◌" + char, language), marks.get(char.codePointAt(0)));
      tags.append(tag);
    }
  }
  return section;
}

export function dictionaryNeighbors(id, open) {
  const nav = node("nav", "ws-neighbors");
  nav.setAttribute("aria-label", "Nearby Strong’s entries");
  // Some numbers in the Greek sequence have no dictionary record.
  async function add(direction) {
    const next = await adjacentLexiconEntry(id, direction);
    if (!next) return;
    const code = next.strong_code;
    const label = direction < 0 ? "‹ Previous " + code : "Next " + code + " ›";
    const button = lookupButton(label, "mini-button", code, open);
    button.title = next.original_word;
    if (direction < 0) nav.prepend(button);
    else nav.append(button);
  }
  for (const direction of [-1, 1]) void add(direction).catch(() => {});
  return nav;
}

export function renderSummary(ctx, source, panel, { language, lemma, definition, lock }) {
  const open = (code, invoker) => ctx.concordance.open(code, code === source.code ? source : null, invoker);
  const formIndex = source.translationId === "bsb" ? source.index : null;
  const forms = bereanForms(source.bookId, source.chapter, source.verse, source.code, formIndex).catch(() => []);
  // Only mutate the captured panel. Rapid previews can finish out of order.
  void Promise.all([fetchLexiconEntry(source.code).catch(() => null), forms]).then(([item, forms]) => {
    if (!item) {
      definition.textContent = "No local dictionary entry is available.";
      return;
    }
    const isAramaic = forms.length ? forms[0][8] === "aramaic" : /\bAramaic\b/i.test(item.derivation);
    const lang = item.language === "greek" ? "Greek" : isAramaic ? "Aramaic" : "Hebrew";
    language.textContent = lang + " · " + item.strong_code;
    const parsing = [...new Set(forms.map(form => form[3]).filter(Boolean))].join(" / ");
    if (parsing) language.append(node("span", "ws-parsing", (formIndex == null ? "BSB " : "") + parsing));
    lemma.append(script(item.original_word, lang), node("i", "", item.transliteration));
    definition.replaceChildren(dictionaryText(item.short_definition || item.derivation, item.strong_code, open, "ws-related"));

    const summary = node("section", "lexical-summary ws-summary");
    const fields = node("dl");
    summary.append(node("h4", "", "Lexical summary"), fields);
    row(fields, "Original word", script(item.original_word, lang));
    row(fields, "Transliteration", item.transliteration);
    row(fields, "Phonetic spelling", item.pronunciation);
    for (const [, original, roman, code, , , , , , description] of forms) {
      const text = node("span", "ws-form");
      text.append(script(original, lang), " ", node("i", "", roman));
      row(fields, "BSB form", text);
      row(fields, "Part of speech", description || code);
    }
    if (!forms.length) row(fields, "Grammar", "No matching BSB form in this verse.");
    if (item.derivation && item.derivation !== item.short_definition) {
      const origin = dictionaryText(item.derivation.replace(/;$/, ""), item.strong_code, open, "ws-related");
      if (!/[\p{Script=Hebrew}\p{Script=Greek}]/u.test(item.derivation)) {
        for (const link of origin.querySelectorAll("button")) {
          void fetchLexiconEntry(link.textContent).then(root => {
            if (root?.original_word) {
              const headword = script(root.original_word, root.language === "greek" ? "Greek" : "Hebrew");
              link.after(" ", headword);
              link.title = root.transliteration;
            }
          }).catch(() => {});
        }
      }
      row(fields, "Word origin", origin);
    }
    row(fields, "KJV renderings", item.kjv);
    const uses = node("div", "ws-uses");
    for (const tid of ctx.state.manifest.comparison || ["bsb"]) {
      const count = tid === "kjv" ? item.kjv_occurrences : item.occurrences;
      const label = tid.toUpperCase() + " · " + count.toLocaleString("en-US") + (count === 1 ? " use" : " uses");
      uses.append(lookupButton(label, "mini-button", item.strong_code,
        (code, button) => ctx.concordance.open(code, source, button, tid)));
    }
    panel.append(summary, uses);
    if (lock) panel.append(dictionaryNeighbors(item.strong_code, open));
    panel.append(breakdown(item, lang));
  });
}
