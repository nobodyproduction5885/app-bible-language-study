// App-owned offline guidance. Revisions describe wording, not study-data schema.
export const READER_HELP_REVISION = 4;
export const READER_HELP_TIPS = Object.freeze([
  Object.freeze({ id: "study-preview", title: "Word preview", text: "Following previews a word. Click to lock it; Clear unlocks. Your Reader location and saved notes remain unchanged." }),
  Object.freeze({ id: "source-words", title: "Original-language details", text: "Definition explains words. Language Study cards keep interlinear order, not verified source-text order. Symbols give sound hints, not audio." }),
  Object.freeze({ id: "word-highlights", title: "Word highlights", text: "Changes only visual cues on linked words. Word Study remains available when highlights are hidden." }),
  Object.freeze({ id: "writeups", title: "Write-ups", text: "Drafts stay in this profile after confirmation. Save updates Saved notes. Place verified Scripture above or below your own writing." }),
  Object.freeze({ id: "study-marks", title: "Tags and favorites", text: "Tap a bookmark on a word, verse or phrase to add/remove tags. Open Tags to find saved items; Scripture stays unchanged." }),
  Object.freeze({ id: "panel-navigation", title: "Reader and Study", text: "Use Study's direct buttons for tools and Study Sets. Hide collapses Study; vertical icons restore tools without moving the Reader." }),
]);

export function readerHelpTopicForView(viewId) {
  if (viewId === "language-study" || viewId === "strongs") return "source-words";
  if (viewId === "writeups") return "writeups";
  if (viewId === "tags" || viewId === "study-marks" || viewId === "favorites") return "study-marks";
  if (viewId === "my-data") return "panel-navigation";
  return "study-preview";
}
