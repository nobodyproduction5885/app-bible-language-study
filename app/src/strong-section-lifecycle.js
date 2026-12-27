import { SOURCE_LANGUAGE_IDS, normalizeSourceLanguage, resolveSourceLanguage, sourceLanguageInfo } from "./source-language.js";

export const STRONG_SECTION_AVAILABILITY = Object.freeze({
  loading: "loading",
  present: "present",
  absent: "absent",
});

// Compatibility entry for existing callers. Inspect resolveSourceLanguage's
// evidence/status when reconciling contradictory source metadata. Do not restore
// H-prefix/testament guesses here to make a missing-data control look available.
export function resolveStrongLanguage(options = {}) {
  return resolveSourceLanguage(options).language;
}

export function strongSectionAvailabilityFor(language, state = STRONG_SECTION_AVAILABILITY.absent) {
  const availability = absentStrongSections();
  const id = normalizeSourceLanguage(language);
  if (id && Object.values(STRONG_SECTION_AVAILABILITY).includes(state)) availability[id] = state;
  return availability;
}

export function absentStrongSections() {
  return Object.fromEntries(SOURCE_LANGUAGE_IDS.map((language) => [language, STRONG_SECTION_AVAILABILITY.absent]));
}

export function createStrongSectionLifecycle(update, isCurrent = () => true) {
  const publish = (availability) => {
    if (!isCurrent()) return false;
    update(availability);
    return true;
  };
  return {
    loading: () => publish(Object.fromEntries(SOURCE_LANGUAGE_IDS.map((language) => [language, STRONG_SECTION_AVAILABILITY.loading]))),
    publish,
    absent: () => publish(absentStrongSections()),
  };
}

// Terminal paths remain injectable so absent/rejected/stale behavior is tested
// without DOM fixtures or network calls.
export async function resolveStrongSectionLifecycle({
  token = null,
  lifecycle,
  loadEntry,
  availabilityForEntry = () => absentStrongSections(),
  isCurrent = () => true,
  onAbsent = () => {},
} = {}) {
  lifecycle?.loading();
  if (!token?.strong_code) {
    if (isCurrent()) onAbsent("no-code");
    lifecycle?.absent();
    return { status: "no-code", availability: absentStrongSections() };
  }

  try {
    const entry = await loadEntry?.(token.strong_code);
    if (!isCurrent()) return { status: "stale", availability: null };
    if (!entry) {
      onAbsent("null");
      lifecycle?.absent();
      return { status: "null", availability: absentStrongSections() };
    }

    const availability = availabilityForEntry(entry) || absentStrongSections();
    lifecycle?.publish(availability);
    return {
      status: SOURCE_LANGUAGE_IDS.some((language) => Object.hasOwn(availability, language) && availability[language] === STRONG_SECTION_AVAILABILITY.present)
        ? "present"
        : "no-sections",
      availability,
      entry,
    };
  } catch (error) {
    if (isCurrent()) onAbsent("rejected", error);
    lifecycle?.absent();
    return { status: "rejected", availability: absentStrongSections(), error };
  }
}

export function strongSectionControlState(section, availability, reference) {
  const id = normalizeSourceLanguage(section);
  const label = id ? `${sourceLanguageInfo(id).label} concordance` : "Source concordance";
  const state = id && availability && Object.hasOwn(availability, id)
    ? availability[id] : STRONG_SECTION_AVAILABILITY.absent;
  if (state === STRONG_SECTION_AVAILABILITY.loading) {
    const message = `${label} is loading for ${reference}`;
    return { disabled: true, ariaDisabled: "true", controlState: "loading", unavailable: "false", title: message, ariaLabel: message };
  }
  if (state === STRONG_SECTION_AVAILABILITY.present) {
    const message = `Word scope: scroll to ${label.toLowerCase()} for ${reference}`;
    return { disabled: false, ariaDisabled: "false", controlState: "enabled", unavailable: "false", title: message, ariaLabel: message };
  }
  const message = `No ${label.toLowerCase()} section is available for the selected word in ${reference}`;
  return { disabled: true, ariaDisabled: "true", controlState: "data-unavailable", unavailable: "true", title: message, ariaLabel: message };
}
