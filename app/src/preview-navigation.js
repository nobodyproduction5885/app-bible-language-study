// Both pages use fixed local links. Carry only the profile and a reader fragment,
// never a destination URL, unrelated query parameters or persistent state.
export function previewContext({ search, hash }) {
  const profile = new URLSearchParams(search).get("profile")?.trim().toLowerCase();
  const query = profile === "lab" || profile === "stable" ? "?profile=" + profile : "";
  const route = /^#\/(?:home|read\/[\w-]+\/[\w-]+\/\d+(?:\/\d+)?)$/.test(hash) ? hash : "";
  return query + route;
}
