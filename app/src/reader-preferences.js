import { READER_HELP_TIPS } from "./reader-help.js";

export const READER_DECORATION_STORAGE_KEY = "bibleAppReaderWordDecoration";
export const READER_DECORATION_MODES = Object.freeze(["always", "off", "verse", "word"]);
export function normalizeReaderDecorationMode(value) {
  return READER_DECORATION_MODES.includes(value) ? value : "always";
}

const TIP_IDS = new Set(READER_HELP_TIPS.map(tip => tip.id));
const defaults = () => ({ version: 1, showTips: true, dismissedTipIds: [] });
const copy = value => ({ ...value, dismissedTipIds: [...value.dismissedTipIds] });

export function readerHelpStorageKey(profileId) {
  if (profileId !== "stable" && profileId !== "lab") throw new TypeError("Help requires a resolved Stable or Lab profile.");
  return `bibleapp:${profileId}:reader-help:v1`;
}

function parsePreferences(raw) {
  if (raw === null) return defaults();
  const value = JSON.parse(raw);
  if (!value || Array.isArray(value) || value.version !== 1 || typeof value.showTips !== "boolean" ||
      Object.keys(value).some(key => !["version", "showTips", "dismissedTipIds"].includes(key)) ||
      !Array.isArray(value.dismissedTipIds) || value.dismissedTipIds.length > TIP_IDS.size ||
      value.dismissedTipIds.some(id => !TIP_IDS.has(id)) || new Set(value.dismissedTipIds).size !== value.dismissedTipIds.length) {
    throw new TypeError("Unrecognized Help preferences are preserved.");
  }
  return copy(value);
}

// No startup write or probe. Invalid/future bytes and denied storage are left
// untouched; changes then remain in this controller's bounded session memory.
export function createReaderHelpPreferences({ profileId, getStorage = () => globalThis.localStorage } = {}) {
  const key = readerHelpStorageKey(profileId);
  let value = defaults();
  let storage = null;
  let persistence = "available";
  try {
    storage = getStorage();
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") throw new TypeError("Storage unavailable");
    value = parsePreferences(storage.getItem(key));
  } catch {
    storage = null;
    persistence = "session";
  }
  const snapshot = () => ({ key, value: copy(value), persistence });
  function save() {
    if (storage) {
      try { storage.setItem(key, JSON.stringify(value)); persistence = "saved"; }
      catch { storage = null; persistence = "session"; }
    }
    return snapshot();
  }
  return Object.freeze({
    snapshot,
    setShowTips(showTips) {
      if (typeof showTips !== "boolean") throw new TypeError("Show tips must be a boolean.");
      value = { ...value, showTips };
      return save();
    },
    dismissTip(id) {
      if (!TIP_IDS.has(id)) throw new TypeError("Unknown Help tip.");
      if (!value.dismissedTipIds.includes(id)) value = { ...value, dismissedTipIds: [...value.dismissedTipIds, id] };
      return save();
    },
    resetTips() { value = defaults(); return save(); },
  });
}
