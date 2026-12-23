/**
 * Re-records templates/workshop-baseline.json from systems/customer-onboarding.
 * Changing the workshop baseline needs explicit approval: run this only then.
 */
import { join } from "node:path";
import { BASELINE_SYSTEM, writeManifest } from "./baseline";

const ROOT = join(import.meta.dirname, "..");
const manifest = writeManifest(join(ROOT, "systems", BASELINE_SYSTEM), join(ROOT, "templates", "workshop-baseline.json"));
console.log(`Recorded the ${BASELINE_SYSTEM} workshop baseline:`);
for (const [file, digest] of Object.entries(manifest.files)) console.log(`  ${file}  ${digest ?? "(absent)"}`);
