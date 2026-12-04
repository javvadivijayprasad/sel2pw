import * as path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import * as fs from "fs-extra";
import { ReviewItem } from "../types";
import { logger } from "../utils/logger";

const execFileP = promisify(execFile);

/**
 * Run `tsc --noEmit` against the generated Playwright project as a final
 * sanity gate. Any compile errors get attached to the review report so the
 * user knows immediately if the conversion produced un-typecheckable code.
 *
 * If the output project has no dependencies installed yet (always true right
 * after a first conversion), the check is reported as skipped, not passed.
 */
export async function tscValidate(outputDir: string): Promise<{
  ok: boolean;
  warnings: ReviewItem[];
}> {
  const warnings: ReviewItem[] = [];
  // Ensure there's a tsconfig.json in the output project — we ship one in templates.
  const tsconfigPath = path.join(outputDir, "tsconfig.json");
  if (!(await fs.pathExists(tsconfigPath))) {
    return { ok: true, warnings };
  }
  // Straight after a first conversion the output project has no node_modules,
  // so there is nothing to check against. Say so instead of reporting success.
  // (`npx --no-install tsc` is not used: without a local TypeScript, npx looks
  // for an unrelated npm package called "tsc".)
  const localTsc = path.join(outputDir, "node_modules", "typescript", "bin", "tsc");
  const playwrightTypes = path.join(outputDir, "node_modules", "@playwright", "test");
  if (!(await fs.pathExists(localTsc)) || !(await fs.pathExists(playwrightTypes))) {
    return skipped(outputDir);
  }
  try {
    await execFileP(process.execPath, [localTsc, "-p", outputDir, "--noEmit"], {
      cwd: outputDir,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { ok: true, warnings };
  } catch (err: any) {
    const stdout = err.stdout?.toString() ?? "";
    const stderr = err.stderr?.toString() ?? "";
    const out = stdout + stderr;
    // Dependencies were checked above, so "Cannot find name/module" lines are real
    // compile errors and must be reported, not treated as "tsc missing".
    if (err.code === "ENOENT" || out.trim().length === 0) {
      return skipped(outputDir);
    }
    // Attach up to 50 errors to the review.
    const errors = out
      .split("\n")
      .filter((l: string) => l.includes("error TS"))
      .slice(0, 50);
    for (const line of errors) {
      warnings.push({
        file: outputDir,
        severity: "warning",
        message: `TypeScript compile error in generated output: ${line.trim()}`,
      });
    }
    if (errors.length === 0) {
      warnings.push({
        file: outputDir,
        severity: "warning",
        message: `tsc reported issues but no error lines parsed: ${out.slice(0, 500)}`,
      });
    }
    return { ok: false, warnings };
  }
}

function skipped(outputDir: string): { ok: boolean; warnings: ReviewItem[] } {
  logger.warn(
    "--validate skipped: dependencies are not installed in the output project yet. Run `npm install` there, then `npx tsc --noEmit`.",
  );
  return {
    ok: false,
    warnings: [
      {
        file: outputDir,
        severity: "info",
        message:
          "`--validate` was skipped: the output project has no dependencies installed yet, so `tsc --noEmit` could not run. Run `npm install` in the output folder, then `npx tsc --noEmit` to see the compile errors.",
      },
    ],
  };
}
