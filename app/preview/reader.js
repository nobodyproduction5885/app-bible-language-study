import { previewContext } from "../src/preview-navigation.js";
import { createNotebook, maxBackupBytes, normalizeSearch } from "./practice.js";

const context = previewContext(window.location);
document.querySelector("header a").href = "../index.html" + context;

const entries = {
  dawn: {
    title: "Dawn · First light",
    meaning: "The first light of day.",
    comparison: "Two words in Edition B express the same time of day as one word in Edition A.",
    greek: "αὐγή", hebrew: "שַׁחַר",
  },
  water: {
    title: "Water",
    meaning: "The liquid that Lina carries.",
    comparison: "Both editions use the same word for what Lina carries.",
    greek: "ὕδωρ", hebrew: "מַיִם",
  },
  garden: {
    title: "Garden",
    meaning: "A place where plants are grown.",
    comparison: "Both editions name the same destination. Edition B adds a description of the garden.",
    greek: "κῆπος", hebrew: "גַּן",
  },
  quiet: {
    title: "Quiet",
    comparison: "Only Edition B describes the garden as quiet. This word has no match in Edition A.",
  },
};

const words = [...document.querySelectorAll("button[data-word]")];
const reference = document.querySelector("h1").textContent;
const edition = word => word.closest("section").querySelector("h2").textContent;
const citationFor = word => reference + " · " + edition(word) + " · “" + word.textContent + "”";
const citations = new Map(words.map(word => [citationFor(word), word]));
const byId = id => document.getElementById(id);
const dialog = document.querySelector("dialog");
const definition = byId("definition-popup");
const passage = document.querySelector(".editions");
const initial = words.find(word => word.dataset.word === "water");
let notebook;
let preview = initial;
let selected = null;
let noteCitation = null;

function renderStudy() {
  const button = selected || preview;
  const key = button?.dataset.word;
  const entry = entries[key];
  document.querySelector(".study h2").textContent = button ? "Word study · " + edition(button) : "Word study";
  byId("mode").textContent = selected ? "Locked" : "Following";
  byId("clear").hidden = !selected;
  byId("cite").disabled = !selected || !notebook;
  for (const word of words) {
    const matches = word.dataset.word === key;
    word.setAttribute("aria-pressed", String(matches && Boolean(selected)));
    word.classList.toggle("preview", matches && !selected);
    word.classList.toggle("chosen", word === selected);
  }
  byId("word").textContent = entry?.title || "Unlinked wording";
  byId("comparison").textContent = entry?.comparison || "There is no vocabulary entry for this wording.";
  byId("definition").textContent = entry?.meaning || "No language data is available.";
  document.querySelector("dl").hidden = !entry?.greek;
  document.querySelector('[lang="grc"]').textContent = entry?.greek || "";
  document.querySelector('[lang="he"]').textContent = entry?.hebrew || "";
}

function selectWord(button, showDefinition = false) {
  if (dialog.open) return;
  definition.hidePopover();
  selected = button;
  renderStudy();
  if (showDefinition) {
    const entry = entries[button.dataset.word];
    byId("popup-text").textContent = entry.title + " · " + byId("definition").textContent;
    definition.showPopover();
  }
}

function follow(button) {
  if (selected || dialog.open || preview === button) return;
  preview = button;
  renderStudy();
}

function unlock() {
  if (!selected || dialog.open) return;
  definition.hidePopover();
  preview = selected;
  selected = null;
  renderStudy();
}

for (const word of passage.querySelectorAll("button, .unlinked")) {
  const button = word.matches("button") ? word : null;
  word.addEventListener("pointerenter", event => {
    if (event.pointerType !== "touch") follow(button);
  });
  word.addEventListener("focus", () => follow(button));
  if (button) button.addEventListener("click", () => selectWord(button, true));
}
byId("dismiss").addEventListener("click", () => {
  definition.hidePopover();
  selected?.focus({ preventScroll: true });
});
byId("clear").addEventListener("click", () => {
  const previous = selected;
  unlock();
  previous?.focus({ preventScroll: true });
});
passage.addEventListener("click", event => {
  if (!event.target.closest("button")) unlock();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !event.defaultPrevented && !dialog.open) unlock();
});

document.querySelector('[role="search"]').addEventListener("submit", event => {
  event.preventDefault();
  const query = normalizeSearch(event.target.querySelector("input").value);
  const result = byId("search-result");
  if ([normalizeSearch(reference), "garden 1:1", "1:1"].includes(query)) {
    result.textContent = "Found " + reference + " in both editions.";
    document.querySelector("h1").focus();
    return;
  }
  const match = words.find(button => {
    const { greek, hebrew } = entries[button.dataset.word];
    return [button.textContent, greek, hebrew].some(text => text && normalizeSearch(text) === query);
  });
  if (match) {
    selectWord(match);
    match.focus();
    result.textContent = "Found “" + match.textContent + "” in " + reference + ".";
  } else {
    result.textContent = "No match. Try Garden 1:1, water or first light.";
  }
});

const status = byId("note-status");
const note = byId("note");
function renderNotes(notes) {
  byId("export").disabled = !notes.length;
  byId("notes").replaceChildren(...notes.map(({ citation, text }) => {
    const row = document.createElement("li");
    const source = document.createElement("button");
    source.textContent = citation;
    source.addEventListener("click", () => {
      const word = citations.get(citation);
      selectWord(word);
      word.focus();
    });
    const observation = document.createElement("p");
    observation.dir = "auto";
    observation.textContent = text;
    row.append(source, observation);
    return row;
  }));
}

const profile = new URLSearchParams(context.split("#")[0]).get("profile") || "stable";
byId("profile").textContent = profile === "lab" ? "Lab" : "Stable";
try {
  notebook = createNotebook(window.sessionStorage, profile, citations);
  renderNotes(notebook.read());
} catch {
  notebook = null;
  byId("restore").disabled = true;
  status.textContent = "Practice storage is unavailable. You can still compare the passage.";
}

renderStudy();
dialog.addEventListener("close", () => { if (!dialog.open) noteCitation = null; });
byId("cite").addEventListener("click", () => {
  if (!selected || !notebook || dialog.open) return;
  definition.hidePopover();
  noteCitation = citationFor(selected);
  byId("citation").textContent = noteCitation;
  byId("save-error").textContent = "";
  note.value = "";
  dialog.showModal();
});
byId("cancel").addEventListener("click", () => dialog.close());
byId("editor").addEventListener("submit", event => {
  event.preventDefault();
  if (!note.value.trim()) {
    byId("save-error").textContent = "Write an observation before saving.";
    note.focus();
    return;
  }
  try {
    const result = notebook.save({ citation: noteCitation, text: note.value });
    renderNotes(result.notes);
    dialog.close();
    status.textContent = result.added ? "Note saved in this tab." : "This note is already saved.";
  } catch {
    byId("save-error").textContent = "Could not save. Copy your draft before closing. This demo holds up to 32 notes.";
  }
});

byId("export").addEventListener("click", () => {
  try {
    const file = new Blob([notebook.exportBackup()], { type: "application/json" });
    const link = document.createElement("a");
    link.download = "garden-practice-notes.json";
    link.href = URL.createObjectURL(file);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    status.textContent = "Practice backup download requested.";
  } catch {
    status.textContent = "Could not export practice notes.";
  }
});
byId("restore").addEventListener("click", () => byId("backup").click());
byId("backup").addEventListener("change", async event => {
  const [file] = event.target.files;
  if (!file) return;
  event.target.value = "";
  byId("restore").disabled = true;
  try {
    if (file.size > maxBackupBytes) throw new Error("Oversized backup.");
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    const result = notebook.restore(raw);
    renderNotes(result.notes);
    status.textContent = result.added ? "Practice notes restored." : "No new practice notes.";
  } catch {
    status.textContent = "Could not restore. Choose a Garden practice backup that fits the 32-note limit.";
  } finally {
    byId("restore").disabled = false;
  }
});
