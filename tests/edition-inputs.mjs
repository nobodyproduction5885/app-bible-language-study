import { requirements, present } from "../scripts/edition-inputs.mjs";

for (const [group, names] of Object.entries(requirements)) {
  const missing = names.filter(name => !present(name));
  if (!missing.length) continue;
  process.exitCode = 1;
  console.error(group + " — missing, empty or linked");
  for (const file of missing) console.error("  " + file);
}
if (process.exitCode) {
  console.error("Full-edition checks are blocked. Keep licensed content offline. For public code use npm run test:source.");
} else {
  console.log("Preliminary paths present. Run npm test separately to validate the edition.");
}
