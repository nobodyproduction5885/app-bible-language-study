import { previewContext } from "../src/preview-navigation.js";

document.querySelector("header a").href = "../index.html" + previewContext(window.location);

const entries = {
  dawn: {
    title: "Dawn · First light",
    comparison: "Two words in Edition B express the same time of day as one word in Edition A.",
    greek: "αὐγή", hebrew: "שַׁחַר",
  },
  water: {
    title: "Water",
    comparison: "Both editions use the same word for what Lina carries.",
    greek: "ὕδωρ", hebrew: "מַיִם",
  },
  garden: {
    title: "Garden",
    comparison: "Both editions name the same destination. Edition B adds a description of the garden.",
    greek: "κῆπος", hebrew: "גַּן",
  },
  quiet: {
    title: "Quiet",
    comparison: "Only Edition B describes the garden as quiet. This word has no match in Edition A.",
  },
};

const words = document.querySelectorAll("button[data-word]");
function selectWord(key) {
  const entry = entries[key];
  for (const word of words) word.setAttribute("aria-pressed", String(word.dataset.word === key));
  document.getElementById("word").textContent = entry.title;
  document.getElementById("comparison").textContent = entry.comparison;
  document.querySelector("dl").hidden = !entry.greek;
  document.querySelector('[lang="grc"]').textContent = entry.greek || "";
  document.querySelector('[lang="he"]').textContent = entry.hebrew || "";
}

for (const word of words) word.addEventListener("click", () => selectWord(word.dataset.word));
selectWord("water");
