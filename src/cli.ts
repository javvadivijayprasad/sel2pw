#!/usr/bin/env node
import { Command } from "commander";
import chalk from "chalk";
import * as path from "path";
import * as fs from "fs";

// Read version from package.json at runtime so we never have to hand-sync
// the CLI version with package.json again. Falls back to "unknown" if the
// file isn't reachable (e.g. weird bundler layouts) — better than lying.
function readVersion(): string {
  const candidates = [
    path.join(__dirname, "..", "package.json"),
    path.join(__dirname, "..", "..", "package.json"),
  ];
  for (const p of candidates) {
    try {
      const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
      if (pkg && typeof pkg.version === "string") return pkg.version;
    } catch {
      // try next candidate
    }
  }
  return "unknown";
}

const program = new Command();

program
  .name("sel2pw")
  .description(
    "Convert Java + Selenium + TestNG test suites into a Playwright TypeScript project.",
  )
  .version(readVersion());

program
  .command("convert")
  .description("Convert a Selenium/TestNG project to a Playwright TS project.")
  .argument("<inputDir>", "Path to the Java/Selenium project (root or src/test/java).")
  .requiredOption("-o, --out <outputDir>", "Output directory for the Playwright project.")
  .option("--templates <dir>", "Override templates directory.")
  .option("--dry-run", "Print what would be converted without writing files.")
  .option(
    "--emit-self-healing-shim",
    "Wrap locators in healOrThrow() for runtime self-healing.",
  )
  .option(
    "--emit-auth-setup",
    "Generate tests/auth.setup.ts when a LoginPage is detected.",
  )
  .option("--format", "Run Prettier over generated TypeScript.")
  .option(
    "--preview-format <mode>",
    "Dry-run preview format: markdown (default) | json.",
    "markdown",
  )
  .option("--validate", "Run `tsc --noEmit` over generated project as a gate.")
  .option(
    "--validate-eslint",
    "Run ESLint over generated project (requires eslint config in output).",
  )
  .option(
    "--bdd-mode <mode>",
    "BDD output mode: 'preserve' (default — keep .feature files + playwright-bdd skeleton) or 'flatten' (drop .feature files; one Playwright test() per Scenario; Scenario Outline Examples externalised as JSON).",
    "preserve",
  )
  .option(
    "--no-todo-markers",
    "Skip inserting // TODO(sel2pw): markers in generated code.",
  )
  .option(
    "--no-telemetry",
    "Do not record conversion failures in the local .sel2pw/telemetry.db (dry runs never write it).",
  )
  .option(
    "--pom-style <style>",
    "Page Object style: 'instance' (default) or 'factory' (page-bag fixture).",
    "instance",
  )
  .option(
    "--layout <layout>",
    "Output folder layout. 'v2-organized' (default, canonical Playwright structure: pages/, tests/fixtures/, types/, data/) or 'v1-flat' (legacy 1.x shape — kept for one release for migration).",
    "v2-organized",
  )
  .option(
    "--lang <lang>",
    "Force source language: 'java' or 'csharp'. Auto-detected when omitted.",
  )
  .option("--llm-provider <p>", "LLM fallback provider: anthropic | openai | gemini.")
  .option(
    "--llm-key <k>",
    "API key for the LLM provider (or set ANTHROPIC_API_KEY / OPENAI_API_KEY / GOOGLE_API_KEY env).",
  )
  .option("--llm-model <m>", "Override the default LLM model.")
  .option(
    "--llm-fallback",
    "Run the configured LLM over files the AST pipeline couldn't classify.",
  )
  .option(
    "--diff",
    "Like --dry-run but prints unified diffs against an existing output dir.",
  )
  .action(
    async (
      inputDir: string,
      opts: {
        out: string;
        templates?: string;
        dryRun?: boolean;
        emitSelfHealingShim?: boolean;
        emitAuthSetup?: boolean;
        format?: boolean;
        previewFormat?: "markdown" | "json" | string;
        validate?: boolean;
        validateEslint?: boolean;
        bddMode?: "preserve" | "flatten";
        todoMarkers?: boolean;
        telemetry?: boolean;
        pomStyle?: "instance" | "factory";
        layout?: "v1-flat" | "v2-organized";
        lang?: "java" | "csharp";
        llmProvider?: "anthropic" | "openai" | "gemini";
        llmKey?: string;
        llmModel?: string;
        llmFallback?: boolean;
        diff?: boolean;
      },
    ) => {
      try {
        if (!["markdown", "json"].includes(opts.previewFormat ?? "markdown")) {
          console.error(
            `Invalid preview format: ${opts.previewFormat}. Choose markdown or json.`,
          );
          process.exitCode = 2;
          return;
        }
        if (opts.previewFormat === "json" && (!opts.dryRun || opts.diff)) {
          console.error(
            "--format=json requires --dry-run and cannot be combined with --diff",
          );
          process.exitCode = 2;
          return;
        }

        const jsonPreview = opts.previewFormat === "json";
        // Initialise the converter after choosing the mode. Its logger is
        // configured on import; JSON stdout must contain only the report.
        if (jsonPreview) process.env.LOG_LEVEL = "silent";
        const { convert } = await import("./index");
        if (!jsonPreview)
          console.log(chalk.cyan(`sel2pw — converting ${inputDir} -> ${opts.out}`));

        // Build LLM fallback config when --llm-fallback is set.
        let llmFallback:
          | {
              provider: "anthropic" | "openai" | "gemini";
              apiKey: string;
              model?: string;
            }
          | undefined;
        if (opts.llmFallback) {
          const provider = opts.llmProvider ?? "anthropic";
          const envKey =
            provider === "anthropic"
              ? process.env.ANTHROPIC_API_KEY
              : provider === "openai"
                ? process.env.OPENAI_API_KEY
                : process.env.GOOGLE_API_KEY;
          const apiKey = opts.llmKey ?? envKey;
          if (!apiKey) {
            console.error(
              chalk.red(
                `--llm-fallback requires an API key. Pass --llm-key or set ${provider === "anthropic" ? "ANTHROPIC_API_KEY" : provider === "openai" ? "OPENAI_API_KEY" : "GOOGLE_API_KEY"} in env.`,
              ),
            );
            process.exit(2);
          }
          llmFallback = { provider, apiKey, model: opts.llmModel };
        }
        const { summary, files, dryRunPreview, dryRunResult } = await convert({
          inputDir,
          outputDir: opts.out,
          templatesDir: opts.templates ?? path.resolve(__dirname, "..", "templates"),
          dryRun: opts.dryRun || opts.diff,
          emitSelfHealingShim: opts.emitSelfHealingShim,
          emitAuthSetup: opts.emitAuthSetup,
          formatOutput: opts.format,
          telemetryDb: jsonPreview || opts.telemetry === false ? false : undefined,
          validateOutput: opts.validate,
          validateEslint: opts.validateEslint,
          bddMode: opts.bddMode,
          emitTodoMarkers: opts.todoMarkers,
          pomStyle: opts.pomStyle,
          layout: opts.layout ?? "v2-organized",
          forceStack:
            opts.lang === "csharp"
              ? "csharp-nunit"
              : opts.lang === "java"
                ? "java-testng"
                : undefined,
          llmFallback,
        });

        if (jsonPreview) {
          console.log(JSON.stringify(dryRunResult, null, 2));
          return;
        }

        if (opts.diff) {
          const fs = require("fs-extra"); // eslint-disable-line @typescript-eslint/no-require-imports
          for (const f of files) {
            const target = path.join(opts.out, f.relPath);
            let existing = "";
            if (await fs.pathExists(target)) existing = await fs.readFile(target, "utf8");
            if (existing === f.source) continue;
            console.log(chalk.bold(`\n--- ${f.relPath} ---`));
            console.log(simpleDiff(existing, f.source));
          }
        }
        printSummary(summary);
        if (opts.dryRun) {
          // v2.0.4 — print the FILE_MAPPING preview so the user can see WHAT
          // would land where without opening any file. Suppressed when --diff
          // is set because --diff already printed per-file unified diffs and
          // the mapping table would be noise.
          if (dryRunPreview && !opts.diff) {
            console.log("");
            console.log(chalk.cyan("─── Preview: would emit ───"));
            console.log(dryRunPreview);
          }
          console.log(
            chalk.yellow("Dry run — no files written. Rerun without --dry-run to apply."),
          );
        } else {
          console.log(
            chalk.green(
              `\nDone. See ${path.join(opts.out, "CONVERSION_REVIEW.md")} for items needing manual review.`,
            ),
          );
          console.log(
            `To finish the rest with your coding assistant (Copilot, Claude, ...), open ${path.join(opts.out, "AI_HANDOFF.md")} and ask it to fix the items there.`,
          );
          console.log("");
          console.log(chalk.bold("Next steps:"));
          console.log(`  cd ${opts.out}`);
          console.log("  npm install");
          console.log("  npx playwright install   # the browsers listed in README.md");
          console.log("  npx tsc --noEmit        # how much cleanup is left");
          console.log("  npx playwright test");
        }
      } catch (err: any) {
        console.error(chalk.red("Conversion failed:"), err.message);
        if (process.env.DEBUG) console.error(err.stack);
        process.exit(1);
      }
    },
  );

program
  .command("analyze")
  .description("Scan a project and report what would be converted (no writes).")
  .argument("<inputDir>", "Path to the Java/Selenium project.")
  .action(async (inputDir: string) => {
    try {
      const { analyze } = await import("./index");
      const result = await analyze(inputDir);
      console.log(chalk.cyan(`Files scanned: ${result.filesScanned}`));
      for (const [kind, n] of Object.entries(result.byKind)) {
        console.log(`  ${kind.padEnd(14)} ${n}`);
      }
      console.log("");
      for (const f of result.files) {
        const colour =
          f.kind === "test-class"
            ? chalk.green
            : f.kind === "page-object"
              ? chalk.blue
              : f.kind === "base"
                ? chalk.yellow
                : chalk.gray;
        console.log(
          `${colour(f.kind.padEnd(14))} ${f.className.padEnd(28)} ${f.relPath}`,
        );
      }
    } catch (err: any) {
      console.error(chalk.red("Analyze failed:"), err.message);
      process.exit(1);
    }
  });

function printSummary(s: {
  filesScanned: number;
  pageObjectsConverted: number;
  testClassesConverted: number;
  testMethodsConverted: number;
  warnings: { severity: string }[];
}) {
  console.log("");
  console.log(chalk.bold("Summary"));
  console.log(`  Files scanned          ${s.filesScanned}`);
  console.log(`  Page Objects converted ${s.pageObjectsConverted}`);
  console.log(`  Test classes converted ${s.testClassesConverted}`);
  console.log(`  Test methods converted ${s.testMethodsConverted}`);
  console.log(`  Review items           ${s.warnings.length}`);
  const manual = s.warnings.filter((w) => w.severity === "manual").length;
  const warn = s.warnings.filter((w) => w.severity === "warning").length;
  if (manual) console.log(chalk.red(`    manual:  ${manual} (must be hand-edited)`));
  if (warn) console.log(chalk.yellow(`    warning: ${warn} (please verify)`));
}

// ─── Telemetry report subcommands ─────────────────────────────────────────

program
  .command("report-failures")
  .description("Print recent failure rows from the local telemetry DB.")
  .option("--db <path>", "Override telemetry DB path.")
  .option("-n, --limit <n>", "How many to show.", "50")
  .action(async (opts: { db?: string; limit: string }) => {
    const { createFailureStore } = await import("./server/telemetry");
    const dbPath = opts.db ?? path.resolve(process.cwd(), ".sel2pw", "telemetry.db");
    const store = createFailureStore(dbPath);
    const rows = store.listRecentFailures(parseInt(opts.limit, 10));
    if (rows.length === 0) {
      console.log(
        chalk.yellow(
          "No failures recorded — either telemetry is disabled or you've had a clean run.",
        ),
      );
      console.log(`Looked at: ${dbPath}`);
      return;
    }
    console.log(chalk.bold(`Recent failures (${rows.length}, newest first):`));
    for (const r of rows) {
      const colour =
        r.failureKind === "parse-error"
          ? chalk.red
          : r.failureKind === "manual-review"
            ? chalk.yellow
            : chalk.gray;
      console.log("");
      console.log(`${colour(r.failureKind.padEnd(24))} ${r.sourceFile}`);
      console.log(
        `  pattern: ${r.patternSignature}   kind: ${r.fileKind}   when: ${r.createdAt}`,
      );
      if (r.errorMessage) console.log(`  msg:     ${r.errorMessage.slice(0, 200)}`);
    }
    store.close();
  });

program
  .command("report-patterns")
  .description("Print failure patterns grouped by signature (most-common first).")
  .option("--db <path>", "Override telemetry DB path.")
  .option("-n, --limit <n>", "How many patterns to show.", "20")
  .action(async (opts: { db?: string; limit: string }) => {
    const { createFailureStore } = await import("./server/telemetry");
    const dbPath = opts.db ?? path.resolve(process.cwd(), ".sel2pw", "telemetry.db");
    const store = createFailureStore(dbPath);
    const patterns = store.listFailurePatterns(parseInt(opts.limit, 10));
    if (patterns.length === 0) {
      console.log(chalk.yellow("No patterns yet."));
      console.log(`Looked at: ${dbPath}`);
      return;
    }
    console.log(chalk.bold(`Top failure patterns:`));
    for (const p of patterns) {
      console.log("");
      console.log(
        `${chalk.cyan(p.count.toString().padStart(5))}× ${p.signature}   (${p.sample.failureKind})`,
      );
      console.log(`       ${p.sample.sourceFile}`);
      if (p.sample.errorMessage)
        console.log(`       ${p.sample.errorMessage.slice(0, 180)}`);
    }
    store.close();
  });

program
  .command("telemetry-share")
  .description("Opt-in: upload aggregate (no source) telemetry to a central endpoint.")
  .option("--db <path>", "Override telemetry DB path.")
  .option(
    "--endpoint <url>",
    "Upload URL.",
    process.env.SEL2PW_TELEMETRY_UPLOAD_URL ?? "",
  )
  .option("--api-key <key>", "Optional bearer token.")
  .action(async (opts: { db?: string; endpoint: string; apiKey?: string }) => {
    if (!opts.endpoint) {
      console.error(
        chalk.red("--endpoint <url> is required (or set SEL2PW_TELEMETRY_UPLOAD_URL)."),
      );
      process.exit(2);
    }
    const { uploadAggregateTelemetry } = await import("./post/telemetryUpload");
    const dbPath = opts.db ?? path.resolve(process.cwd(), ".sel2pw", "telemetry.db");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const PKG = require("../package.json");
    const result = await uploadAggregateTelemetry(
      { endpoint: opts.endpoint, dbPath, apiKey: opts.apiKey },
      PKG.version,
    );
    if (result.ok) {
      console.log(chalk.green("Aggregate telemetry uploaded successfully."));
    } else {
      console.error(chalk.red(`Upload failed: ${result.reason}`));
      process.exit(1);
    }
  });

program
  .command("report-stats")
  .description("Print aggregate stats from the local telemetry DB.")
  .option("--db <path>", "Override telemetry DB path.")
  .action(async (opts: { db?: string }) => {
    const { createFailureStore } = await import("./server/telemetry");
    const dbPath = opts.db ?? path.resolve(process.cwd(), ".sel2pw", "telemetry.db");
    const store = createFailureStore(dbPath);
    const s = store.getStats();
    console.log(chalk.bold("sel2pw telemetry stats"));
    console.log(`  total jobs        ${s.totalJobs}`);
    console.log(`  total failures    ${s.totalFailures}`);
    console.log(`  success rate      ${(s.successRate * 100).toFixed(1)}%`);
    console.log("");
    console.log("  by failure kind:");
    for (const [k, n] of Object.entries(s.byFailureKind).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${k.padEnd(24)} ${n}`);
    }
    console.log("");
    console.log("  by file kind:");
    for (const [k, n] of Object.entries(s.byFileKind).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${k.padEnd(24)} ${n}`);
    }
    store.close();
  });

/**
 * Tiny dependency-free unified-ish diff for the CLI's --diff mode. For real
 * diffs we recommend piping the output through `git diff --no-index` or
 * using a proper diff library; this is just enough to eyeball changes.
 */
function simpleDiff(before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  const max = Math.max(a.length, b.length);
  const lines: string[] = [];
  for (let i = 0; i < max; i++) {
    const al = a[i] ?? "";
    const bl = b[i] ?? "";
    if (al === bl) continue;
    if (al) lines.push(chalk.red(`- ${al}`));
    if (bl) lines.push(chalk.green(`+ ${bl}`));
  }
  return lines.length ? lines.join("\n") : "(no textual diff)";
}

// Keep the original boolean --format flag unambiguous in every argument
// position. Map only explicit --format=<mode> aliases to the preview option.
const cliArgs = process.argv.map((arg) =>
  arg.startsWith("--format=") ? `--preview-format=${arg.slice("--format=".length)}` : arg,
);
program.parseAsync(cliArgs);
