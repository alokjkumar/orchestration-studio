/**
 * `orchestration-studio validate [dir] [--system <name>]`: check every system, scenario
 * file and presentation file the way the interface does, without running anything.
 *
 * Exit codes: 0 everything is valid and warning-free, 1 problems or warnings, 2 usage errors.
 */
import { loadEntries, printValidation, validationReport } from "../check";
import type { Workspace } from "../workspace/resolve";

export async function runValidate(workspace: Workspace, system?: string): Promise<number> {
  const entries = await loadEntries(workspace, system);
  if (entries.length === 0) {
    console.log(`No systems in ${workspace.systemsDir}. Add a directory containing a system.json.`);
    return 1;
  }
  let failed = 0;
  for (const entry of entries) if (!printValidation(validationReport(entry), console.log)) failed += 1;
  console.log(`\n${entries.length - failed} of ${entries.length} system(s) valid.`);
  return failed === 0 ? 0 : 1;
}
