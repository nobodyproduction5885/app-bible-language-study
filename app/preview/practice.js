const kind = "bibleapp:fictional-garden-notes";
const limit = 32;
export const maxBackupBytes = 160 * 1024;

export function normalizeSearch(value) {
  return value.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ");
}

// Only accept citations that can be reconstructed from this fictional passage.
// A study backup, an unknown revision or a partial import must leave notes intact.
export function createNotebook(storage, profile, citations) {
  if (profile !== "stable" && profile !== "lab") throw new Error("Unknown demo profile.");
  const key = kind + ":" + profile;
  const encode = notes => JSON.stringify({ kind, version: 1, notes });
  function validate({ citation, text }) {
    if (!citations.has(citation) || typeof text !== "string" || !text.trim() || text.length > 600) {
      throw new Error("Invalid practice note.");
    }
    return { citation, text: text.trim() };
  }

  function decode(raw) {
    const data = JSON.parse(raw);
    if (data?.kind !== kind || data.version !== 1 || !Array.isArray(data.notes) || data.notes.length > limit) {
      throw new Error("Expected a Garden practice backup.");
    }
    return data.notes.map(validate);
  }

  function read() {
    const raw = storage.getItem(key);
    return raw === null ? [] : decode(raw);
  }

  function add(incoming) {
    const notes = read();
    const before = notes.length;
    for (const note of incoming) {
      if (!notes.some(item => item.citation === note.citation && item.text === note.text)) notes.push(note);
    }
    if (notes.length > limit) throw new Error("Practice notebook full.");
    // One write after validation. The UI receives the new list only on success.
    if (notes.length > before) storage.setItem(key, encode(notes));
    return { notes, added: notes.length - before };
  }

  return {
    read,
    save: note => add([validate(note)]),
    exportBackup: () => encode(read()),
    restore: raw => add(decode(raw)),
  };
}
