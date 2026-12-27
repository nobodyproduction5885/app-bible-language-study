import { READER_HELP_TIPS } from "./reader-help.js";

// A display projection supplied by the one Settings/Help preference owner.
// Renderers create their own affordances; no document-wide observer is needed.
let showCue = () => true;
export function configureReaderHelpButtons(resolver) { showCue = resolver; }

export function refreshReaderHelpButtons(documentObject = globalThis.document) {
  documentObject?.querySelectorAll("button[data-reader-help-topic]").forEach(decorateReaderHelpButton);
}
function decorateReaderHelpButton(button) {
  const tip = READER_HELP_TIPS.find(item => item.id === button.dataset.readerHelpTopic);
  if (!tip) return;
  button.classList.add("reader-help-button");
  button.type = "button";
  button.setAttribute("aria-label", `Help: ${tip.title}`);
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-controls", "readerContextHelp");
  if (!button.hasAttribute("aria-expanded")) button.setAttribute("aria-expanded", "false");
  // A compact ? icon retains its topic-specific accessible name and optional hint.
  // The hint preference never hides the manual Help action.
  if (button.textContent !== "?") button.textContent = "?";
  button.title = showCue(tip.id) ? tip.title : "Help";
}
export function createReaderHelpButton(topicId, documentObject = globalThis.document) {
  if (!documentObject || !READER_HELP_TIPS.some(tip => tip.id === topicId)) return null;
  const button = documentObject.createElement("button");
  button.dataset.readerHelpTopic = topicId;
  decorateReaderHelpButton(button);
  return button;
}
