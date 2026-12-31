import { loadManifest } from "./data-service.js";
import { validateDistributionManifest } from "./physical-pack-contract.js";

// Only a missing browser manifest offers the demo. Keep server, parsing and
// desktop failures visible, even if another manifest is missing as well.
export async function loadReaderEdition(platform) {
  const browser = platform.kind === "browser";
  let manifest;
  try {
    manifest = await loadManifest();
  } catch (error) {
    if (browser && error?.status === 404) return null;
    throw error;
  }
  const results = await Promise.allSettled([
    platform.data.fetchJson("./data/package-manifest.json"),
    platform.data.fetchJson("./data/distribution-manifest.json").then(validateDistributionManifest),
  ]);
  const failures = results.filter(result => result.status === "rejected");
  for (const { reason } of failures) {
    if (!browser || reason?.detail?.status !== 404) throw reason;
  }
  if (failures.length) return null;
  return { manifest, packageManifest: results[0].value, distributionManifest: results[1].value };
}
