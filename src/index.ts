import * as path from "path";
import { scanProject } from "./scanner/projectScanner";
// AST extractor is the canonical source. It transparently falls back to the
// regex extractor when java-parser isn't installed or a single file fails to
// parse — see src/parser/javaAst.ts for the recovery strategy.
import { extractPageObject, extractTestClass, resetParserStats } from "./parser/javaAst";
import { emitPageObject } from "./emitters/pageObjectEmitter";
import { emitTestClass } from "./emitters/testClassEmitter";
import { detectBrowsers, emitProject } from "./emitters/projectEmitter";
import { writeReviewReport } from "./reports/reviewReport";
import { logger } from "./utils/logger";
import { emitFixture } from "./transformers/baseTestExtractor";
import { convertTestngXml } from "./transformers/testngXmlConverter";
import { convertPropertiesFiles } from "./transformers/propertiesConverter";
import {
  detectCustomUtilities,
  emitUtilityStub,
} from "./transformers/customUtilDetector";
import { hasSeleniumApi, emitConvertibleHelper } from "./emitters/helperClassEmitter";
import { emitEnumsFile } from "./emitters/enumEmitter";
import { emitErrorsFile } from "./emitters/errorEmitter";
import { buildAutoImportIndex, detectMissingImports } from "./emitters/autoImports";
import { prettyPrint } from "./post/prettierFormat";
import { tscValidate } from "./post/tscValidate";
import { eslintValidate } from "./post/eslintValidate";
import { detectAndEmitAuthSetup } from "./post/authSetupGenerator";
import { insertTodoMarkers } from "./post/todoMarkers";
import { writeMigrationNotes } from "./reports/migrationNotes";
import { writeAiHandoff } from "./reports/aiHandoff";
import {
  buildConversionResult,
  ConversionResultJson,
  writeConversionResult,
} from "./reports/conversionResult";
import { writeFileMapping, renderFileMapping } from "./reports/fileMapping";
import { extractPageObject as extractPageObjectIR } from "./parser/javaAst";
import { emitPageBag } from "./emitters/pageBagEmitter";
import { detectSourceStack, SourceStack } from "./scanner/stackDetector";
import {
  extractCsharpPageObject,
  extractCsharpTestClass,
} from "./parser/csharpExtractor";
import { convertBdd } from "./stretch/bdd";
import { convertBddFlatten } from "./stretch/bddFlatten";
import { runLlmFallback } from "./post/llmFallback";
import { LlmProvider } from "./stretch/llmAdapter";
import {
  createFailureStore,
  patternHash,
  sourceHash as computeSourceHash,
  FailureStore,
} from "./server/telemetry";
import * as crypto from "crypto";
import * as fs from "fs-extra";
import * as fsPath from "path";
import { ConversionSummary, ConvertedFile, JavaFile, ReviewItem } from "./types";

export interface ConvertOptions {
  inputDir: string;
  outputDir: string;
  /** Path to the templates/ folder (defaults to packaged copy). */
  templatesDir?: string;
  /** Don't write files; just return what would be produced. */
  dryRun?: boolean;
  /**
   * When true, locator field initialisers are wrapped in
   *   healOrThrow(page, { preferred, context })
   * from `@platform/sdk-self-healing`, so the converted suite integrates with
   * `self-healing-stage-services` at runtime. See INTEGRATION.md flow B.
   */
  emitSelfHealingShim?: boolean;
  /** When true, generate `tests/auth.setup.ts` if a LoginPage was detected. */
  emitAuthSetup?: boolean;
  /** When true, run prettier over the generated TS files. */
  formatOutput?: boolean;
  /** When true, run `tsc --noEmit` over the generated project as a gate. */
  validateOutput?: boolean;
  validateEslint?: boolean;
  /**
   * BDD output mode — only relevant when source stack is java-bdd-cucumber
   * or csharp-bdd-specflow. Default: "preserve".
   *   - "preserve": keep .feature files; emit playwright-bdd step-def TS files.
   *     Tests still look like Cucumber, run via playwright-bdd.
   *   - "flatten":  drop .feature files; emit one Playwright test() per
   *     Scenario; externalise Scenario Outline Examples to JSON; inline
   *     step-def bodies into the test bodies. Pure Playwright Test output.
   */
  bddMode?: "preserve" | "flatten";
  /** When true, insert `// TODO(sel2pw): …` markers near manual review items. */
  emitTodoMarkers?: boolean;
  /**
   * Failure-telemetry SQLite path. When unset, defaults to `<workdir>/sel2pw-telemetry.db`.
   * Telemetry is local-only by default; opt-in upload lives in src/post/telemetryUpload.ts.
   * Set to `false` to disable telemetry entirely for this run.
   */
  telemetryDb?: string | false;
  /**
   * Page Object emission style:
   *   "instance" — default; tests call `new LoginPage(page)` themselves.
   *   "factory" — also emit `pages/index.ts` + `tests/fixtures.pages.ts`
   *               so tests use `async ({ pages }) => pages.login.x()`.
   */
  pomStyle?: "instance" | "factory";
  /**
   * v2.0 — output folder layout strategy.
   *   "v1-flat" (default for the 1.x line): the current shape — pages/, tests/,
   *     tests/_legacy-stubs/, tests/helpers/, tests/fixtures.ts.
   *   "v2-organized" (opt-in via --layout v2 during 1.x, default once 2.0 ships):
   *     adds data/, types/, tests/fixtures/, _review/ subfolders so emitters can
   *     route Java records / enums / exceptions / config interfaces to their
   *     canonical Playwright destinations instead of dumping them into _legacy-stubs.
   *   See src/types.ts > OutputLayout for the full destination map.
   */
  layout?: "v1-flat" | "v2-organized";
  /**
   * Force a particular source stack. When omitted (default), the stack is
   * auto-detected from the input directory's file extensions.
   */
  forceStack?: SourceStack;
  /**
   * LLM fallback config — when set, files the AST pipeline couldn't convert
   * are retried via the named LLM provider. Requires the matching SDK to be
   * installed in node_modules and an API key.
   */
  llmFallback?: {
    provider: LlmProvider;
    apiKey: string;
    model?: string;
    governanceSidecarUrl?: string;
  };
}

export async function convert(opts: ConvertOptions): Promise<{
  summary: ConversionSummary;
  files: ConvertedFile[];
  /**
   * v2.0.4 — populated only when `opts.dryRun` is true. Markdown-formatted
   * preview identical to what `FILE_MAPPING.md` would contain if this were a
   * real run. Undefined for non-dry-run calls so downstream code doesn't
   * accidentally print the preview on write mode.
   */
  dryRunPreview?: string;
  /** Structured version of the dry-run preview, identical to conversion-result.json. */
  dryRunResult?: ConversionResultJson;
}> {
  const inputDir = path.resolve(opts.inputDir);
  const outputDir = path.resolve(opts.outputDir);
  const templatesDir = opts.templatesDir ?? path.resolve(__dirname, "..", "templates");

  // Detect source stack (java-testng / java-bdd-cucumber / csharp-nunit /
  // csharp-bdd-specflow). The user can override via opts.forceStack.
  const stackDetection = await detectSourceStack(inputDir);
  const stack = opts.forceStack ?? stackDetection.stack;
  logger.info({ stack, evidence: stackDetection.evidence }, "source stack");

  // v2.0.10 — reset the AST-vs-regex fallback counters so each convert()
  // call reports its own hybrid-parser rate in conversion-result.json.
  resetParserStats();
  const javaFiles: JavaFile[] = await scanProject(inputDir);
  const converted: ConvertedFile[] = [];
  const warnings: ReviewItem[] = [];

  // -------- Telemetry: open the failure store --------
  // Local-only by default. Set telemetryDb: false to disable for this run.
  // A dry run never opens it: --dry-run promises to write no files, and the
  // store creates .sel2pw/telemetry.db in the working directory.
  const telemetryJobId = "cnv_local_" + crypto.randomBytes(6).toString("base64url");
  const telemetryDbPath =
    opts.telemetryDb === false || opts.dryRun
      ? null
      : (opts.telemetryDb ?? path.resolve(process.cwd(), ".sel2pw", "telemetry.db"));
  const telemetry: FailureStore | null = telemetryDbPath
    ? createFailureStore(telemetryDbPath)
    : null;
  const telemetryStartedAt = new Date().toISOString();
  if (telemetry) {
    telemetry.recordJob({
      jobId: telemetryJobId,
      sourceStack: stack,
      filesScanned: javaFiles.length,
      filesSucceeded: 0,
      filesFailed: 0,
      manualCount: 0,
      warningCount: 0,
      infoCount: 0,
      startedAt: telemetryStartedAt,
      status: "running",
    });
  }

  warnings.push({
    file: inputDir,
    severity: "info",
    message: `Source stack: ${stack}. ${stackDetection.reason}`,
  });

  let pageObjectsConverted = 0;
  let testClassesConverted = 0;
  let testMethodsConverted = 0;
  let _infrastructureSkipped = 0;

  for (const file of javaFiles) {
    // Per-file try/catch: a single problematic source file is logged + flagged
    // for review but does NOT abort the conversion. This keeps the tool
    // resilient against unfamiliar Java shapes (nested classes, lambdas,
    // exotic generics) that the parser may choke on.
    try {
      const isCsharp = file.path.toLowerCase().endsWith(".cs");
      if (file.kind === "page-object") {
        const ir = isCsharp ? extractCsharpPageObject(file) : extractPageObject(file);
        const out = emitPageObject(ir, file.path, {
          selfHealingShim: !!opts.emitSelfHealingShim,
        });
        converted.push(out);
        warnings.push(...out.warnings);
        pageObjectsConverted++;
      } else if (file.kind === "test-class") {
        const ir = isCsharp ? extractCsharpTestClass(file) : extractTestClass(file);
        const out = emitTestClass(ir, file.path);
        converted.push(out);
        warnings.push(...out.warnings);
        testClassesConverted++;
        testMethodsConverted += ir.testMethods.length;
      } else if (file.kind === "base") {
        const fixture = emitFixture(file);
        converted.push(fixture.converted);
        warnings.push(...fixture.converted.warnings);
        warnings.push({
          file: file.path,
          severity: "info",
          message: `Generated tests/fixtures.ts from \`${file.className}\`. Update converted spec files to \`import { test, expect } from '../fixtures'\` instead of '@playwright/test' to inherit shared setup.`,
        });
      } else if (
        (file.kind === "java-enum" || file.kind === "java-exception") &&
        opts.layout === "v2-organized"
      ) {
        // v2.0 — handled by the post-loop aggregator that emits
        // types/enums.ts + types/errors.ts. No per-file output here.
        // (Per-file review notes get added by the emitters themselves.)
      } else if (file.kind === "infrastructure") {
        // v1.0.8: Selenium driver-lifecycle infrastructure (DriverManager,
        // BrowserFactory, ThreadLocal<WebDriver> wrappers, ChromeOptions
        // builders). Playwright handles all of this via the page fixture —
        // there is no Playwright equivalent to translate to. Skip emission
        // and surface guidance in CONVERSION_REVIEW.md.
        _infrastructureSkipped++;
        warnings.push({
          file: file.path,
          severity: "info",
          message:
            "Skipped " +
            file.className +
            " — Selenium driver-lifecycle infrastructure has no Playwright equivalent. " +
            "Playwright provides browser lifecycle through the page fixture; " +
            "in your converted tests use async ({ page }) => { ... } and delete this file. " +
            "See generated tests/fixtures.ts for the canonical pattern.",
        });
      } else if (file.kind === "unknown") {
        // Phase 6: try the custom-utility detector before giving up.
        const util = detectCustomUtilities(file);
        if (util) {
          // 0.11.1: split — utilities that contain Selenium API calls
          // (`driver.findElement`, `By.*`, `WebElement`, `WebDriverWait`,
          // `Actions`, etc.) get CONVERTED through bodyTransformer instead
          // of stubbed. Pure-data utilities (Excel/JSON/DB readers) still
          // get the stub-with-recipe treatment.
          if (hasSeleniumApi(file.source)) {
            const helper = emitConvertibleHelper(file);
            converted.push(helper.converted);
            warnings.push(...helper.warnings);
            warnings.push({
              file: file.path,
              severity: "info",
              message: `Detected Selenium API in \`${file.className}\` (${util.kind}) — converted to TS helper class at \`${helper.converted.relPath}\` instead of stubbing. Verify method bodies; complex constructs may still need manual review.`,
            });
          } else {
            const stub = emitUtilityStub(util, file.source);
            converted.push(stub.converted);
            warnings.push(stub.warning);
          }
        } else {
          warnings.push({
            file: file.path,
            severity: "info",
            message: `\`${file.className}\` was not classified as test or page object. Skipped.`,
          });
          // Telemetry: unknown that even the customUtilDetector couldn't
          // promote. These are the highest-priority shapes to investigate
          // for future detector widening.
          if (telemetry) {
            const sig = patternHash(
              "unknown-classification",
              file.className
                .replace(/[A-Z]/g, "X")
                .replace(/[a-z]/g, "x")
                .replace(/\d/g, "N"),
            );
            telemetry.recordFailure({
              jobId: telemetryJobId,
              sourceFile: file.relPath,
              fileKind: file.kind,
              failureKind: "unknown-classification",
              sourceHash: computeSourceHash(file.source),
              sourcePreview: file.source.slice(0, 400),
              patternSignature: sig,
              createdAt: new Date().toISOString(),
            });
          }
        }
      }
    } catch (err: any) {
      logger.error(
        { file: file.path, err: err.message, stack: err.stack },
        "conversion failed for file — skipping",
      );
      warnings.push({
        file: file.path,
        severity: "manual",
        message: `Conversion failed for this file (${err.message}). Skipped — please port manually or report a bug with the source.`,
      });
      // Telemetry: record the parse/transformer error so maintainers can
      // see common failure shapes across users.
      if (telemetry) {
        const sig = patternHash(
          "parse-error",
          file.kind,
          err.message?.replace(/['"][^'"]+['"]/g, '"…"').replace(/\d+/g, "N") ?? "",
        );
        telemetry.recordFailure({
          jobId: telemetryJobId,
          sourceFile: file.relPath,
          fileKind: file.kind,
          failureKind: "parse-error",
          errorMessage: err.message,
          sourceHash: computeSourceHash(file.source),
          sourcePreview: file.source.slice(0, 400),
          patternSignature: sig,
          createdAt: new Date().toISOString(),
        });
      }
    }
  }

  // v2.0 Phase 2 — aggregate Java enums + exceptions into types/enums.ts
  // + types/errors.ts when --layout v2-organized. The per-file loop above
  // SKIPS these kinds when v2-organized is in effect (no per-file output);
  // emission happens here so all enums land in one file, all errors in one
  // file. v1-flat leaves these to fall through to the legacy stub path.
  if (opts.layout === "v2-organized") {
    const enumsOut = emitEnumsFile(javaFiles);
    if (enumsOut.source) {
      converted.push({
        relPath: "types/enums.ts",
        source: enumsOut.source,
        warnings: enumsOut.warnings,
        kind: "config",
      });
      warnings.push(...enumsOut.warnings);
    }
    const errorsOut = emitErrorsFile(javaFiles);
    if (errorsOut.source) {
      converted.push({
        relPath: "types/errors.ts",
        source: errorsOut.source,
        warnings: errorsOut.warnings,
        kind: "config",
      });
      warnings.push(...errorsOut.warnings);
    }
  }

  // Convert testng.xml -> playwright.config.ts (overrides the template).
  // Look for testng.xml at the project root or in any common location.
  const testngXmlCandidates = [
    fsPath.join(inputDir, "testng.xml"),
    fsPath.join(inputDir, "src/test/resources/testng.xml"),
    fsPath.join(inputDir, "test-suites/testng.xml"),
  ];
  for (const candidate of testngXmlCandidates) {
    if (await fs.pathExists(candidate)) {
      try {
        const xml = await fs.readFile(candidate, "utf8");
        const result = convertTestngXml(xml);
        converted.push(result.converted);
        warnings.push(...result.warnings);
        warnings.push({
          file: candidate,
          severity: "info",
          message: `Converted testng.xml to playwright.config.ts (${result.suiteCount} suite(s)). The template config has been overridden.`,
        });
        break;
      } catch (err: any) {
        logger.warn({ candidate, err: err.message }, "testng.xml parse failed");
      }
    }
  }

  // Convert .properties → .env + tests/config.ts
  try {
    const propsConverted = await convertPropertiesFiles(inputDir);
    converted.push(...propsConverted);
    if (propsConverted.length) {
      warnings.push({
        file: inputDir,
        severity: "info",
        message: `Converted ${propsConverted.length} properties file(s) to .env shape with tests/config.ts loader.`,
      });
    }
  } catch (err: any) {
    logger.warn({ err: err.message }, ".properties conversion failed");
  }

  // -------- Telemetry: record one row per manual-severity ReviewItem --------
  if (telemetry) {
    for (const w of warnings) {
      if (w.severity !== "manual") continue;
      const sig = patternHash(
        "manual-review",
        w.message
          .replace(/['"][^'"]+['"]/g, '"…"')
          .replace(/\d+/g, "N")
          .slice(0, 200),
      );
      telemetry.recordFailure({
        jobId: telemetryJobId,
        sourceFile: relativisePath(w.file, inputDir),
        fileKind: "review",
        failureKind: "manual-review",
        errorMessage: w.message,
        sourceHash: "n/a",
        sourcePreview: w.snippet?.slice(0, 400),
        patternSignature: sig,
        createdAt: new Date().toISOString(),
      });
    }
    // Update the job summary now that we know the counts.
    telemetry.recordJob({
      jobId: telemetryJobId,
      sourceStack: stack,
      filesScanned: javaFiles.length,
      filesSucceeded: pageObjectsConverted + testClassesConverted,
      filesFailed: warnings.filter((w) => w.severity === "manual").length,
      manualCount: warnings.filter((w) => w.severity === "manual").length,
      warningCount: warnings.filter((w) => w.severity === "warning").length,
      infoCount: warnings.filter((w) => w.severity === "info").length,
      startedAt: telemetryStartedAt,
      endedAt: new Date().toISOString(),
      status: "succeeded",
    });
    telemetry.close();
  }

  const summary: ConversionSummary = {
    inputDir,
    outputDir,
    filesScanned: javaFiles.length,
    pageObjectsConverted,
    testClassesConverted,
    testMethodsConverted,
    warnings,
  };

  // -------- Phase 8: BDD path (Cucumber/Java OR SpecFlow/C#) --------
  if (stack === "java-bdd-cucumber" || stack === "csharp-bdd-specflow") {
    try {
      // Phase 11 (v0.11.0): two BDD output modes. Default `preserve` keeps
      // the original behaviour (playwright-bdd skeleton + .feature files).
      // `flatten` produces pure Playwright Test specs with each Scenario
      // as a test() call and Scenario Outline Examples externalised as JSON.
      const bddOut =
        opts.bddMode === "flatten"
          ? await convertBddFlatten(inputDir, javaFiles)
          : await convertBdd(inputDir, javaFiles);
      converted.push(...bddOut.files);
      warnings.push(...bddOut.warnings);
    } catch (err: any) {
      logger.warn({ err: err.message }, "BDD conversion failed");
      warnings.push({
        file: inputDir,
        severity: "warning",
        message: `BDD conversion encountered an error (${err.message}). Continuing with the rest of the pipeline.`,
      });
    }
  }

  // -------- Phase 8: LLM fallback for unknowns --------
  if (opts.llmFallback) {
    const unknowns = javaFiles.filter((f) => f.kind === "unknown");
    if (unknowns.length > 0) {
      logger.info(
        { count: unknowns.length, provider: opts.llmFallback.provider },
        "running LLM fallback over unknown files",
      );
      const fallback = await runLlmFallback(unknowns, {
        config: {
          provider: opts.llmFallback.provider,
          apiKey: opts.llmFallback.apiKey,
          model: opts.llmFallback.model,
          governanceSidecarUrl: opts.llmFallback.governanceSidecarUrl,
        },
        contextFiles: converted.filter((c) => c.kind === "page-object"),
      });
      converted.push(...fallback.files);
      warnings.push(...fallback.warnings);
    }
  }

  // -------- Phase 3 post-processing pass --------

  // Auth setup file generation (requires the page-object IR list which we
  // didn't keep around above; re-extract just the IRs cheaply for the few
  // page-object files).
  // Page-bag (factory) style: emit pages/index.ts + tests/fixtures.pages.ts.
  if (opts.pomStyle === "factory") {
    const pageClassNames = javaFiles
      .filter((f) => f.kind === "page-object")
      .map((f) => f.className);
    converted.push(...emitPageBag(pageClassNames));
    if (pageClassNames.length) {
      warnings.push({
        file: inputDir,
        severity: "info",
        message:
          "Emitted page-bag style (`pages/index.ts` + `tests/fixtures.pages.ts`). Tests can use `async ({ pages }) => pages.login.x()` after switching their import to `'../fixtures.pages'`.",
      });
    }
  }

  if (opts.emitAuthSetup) {
    const pageObjectIRs = javaFiles
      .filter((f) => f.kind === "page-object")
      .map((f) => extractPageObjectIR(f));
    const authFile = detectAndEmitAuthSetup(pageObjectIRs);
    if (authFile) {
      converted.push(authFile);
      warnings.push({
        file: inputDir,
        severity: "info",
        message:
          "Generated tests/auth.setup.ts — set BASE_URL, TEST_USER, TEST_PASSWORD env vars; add a `setup` project to playwright.config.ts to wire it in.",
      });
    }
  }

  let postFiles = converted;

  // v0.11.3 Patch DD: scan every emitted .ts file for cross-references
  // (Page Object → Page Object, helper → Page Object, spec → helper) and
  // prepend missing `import { X } from 'y'` lines. Without this, Page
  // Object inheritance (`LoginPage extends BasePage`) and helper-class
  // usage in tests left missing-import gaps the user had to fix by hand.
  {
    const importIndex = buildAutoImportIndex(postFiles);
    postFiles = postFiles.map((cf) => {
      if (!cf.relPath.endsWith(".ts")) return cf;
      // Identify the class defined inside this file so we don't self-import.
      const ownClass = (cf.source.match(/^export\s+(?:abstract\s+)?class\s+(\w+)/m) ??
        [])[1];
      const exclude = new Set<string>();
      if (ownClass) exclude.add(ownClass);
      const missing = detectMissingImports(cf.source, cf.relPath, importIndex, exclude);
      if (missing.length === 0) return cf;
      // Insert AFTER existing `import` lines (or at top if none).
      const lines = cf.source.split("\n");
      let insertAt = 0;
      for (let i = 0; i < lines.length; i += 1) {
        if (/^\s*import\s+/.test(lines[i])) insertAt = i + 1;
        else if (insertAt > 0 && lines[i].trim() === "") break;
        else if (insertAt === 0 && lines[i].trim() !== "" && !/^\s*\/\//.test(lines[i]))
          break;
      }
      const newLines = [
        ...lines.slice(0, insertAt),
        ...missing,
        ...lines.slice(insertAt),
      ];
      return { ...cf, source: newLines.join("\n") };
    });
  }

  if (opts.emitTodoMarkers !== false) {
    postFiles = insertTodoMarkers(postFiles, warnings);
  }
  if (opts.formatOutput) {
    postFiles = await prettyPrint(postFiles);
  }

  // v2.0.4 — always build the conversion-result args (used for both dry-run
  // preview generation and real writes). Cheap to build; the write is what
  // costs I/O and that's what gets gated.
  const conversionResultArgs = {
    inputDir,
    outputDir,
    sourceStack: stack,
    scannedFiles: javaFiles,
    convertedFiles: postFiles,
    warnings,
    summary,
  };

  if (!opts.dryRun) {
    await emitProject(
      outputDir,
      postFiles,
      summary,
      templatesDir,
      detectBrowsers(javaFiles.map((f) => f.source)),
    );
    await writeReviewReport(outputDir, summary);
    await writeMigrationNotes(outputDir, inputDir, summary);
    // Phase 10: structured per-file outcome JSON for downstream tooling.
    await writeConversionResult(conversionResultArgs);
    // v2.0.1: human-readable Java -> TS mapping table next to the JSON.
    await writeFileMapping(conversionResultArgs);

    if (opts.validateOutput) {
      const tsc = await tscValidate(outputDir);
      if (!tsc.ok) {
        // Re-write the review report with the new tsc warnings appended.
        summary.warnings.push(...tsc.warnings);
        await writeReviewReport(outputDir, summary);
      }
    }

    // ESLint validation pass — sister to tscValidate. Catches style and
    // best-practice issues (unused vars, missing await on a promise, ===
    // vs ==, etc.) that compile but indicate bugs in the emitted output.
    // Best-effort by design: surfaces info notes when eslint isn't
    // installed / no config in output, doesn't fail the conversion.
    if (opts.validateEslint) {
      const lint = await eslintValidate(outputDir);
      if (lint.warnings.length > 0) {
        summary.warnings.push(...lint.warnings);
        await writeReviewReport(outputDir, summary);
      }
    }

    // v2.2.0 — AI_HANDOFF.md: what is left, written for the user's own coding
    // assistant. Last, so it includes any --validate / --validate-eslint items.
    await writeAiHandoff(
      outputDir,
      buildConversionResult(conversionResultArgs),
      postFiles,
      summary.warnings,
      readOwnVersion(),
    );
  }

  // v2.0.4 — when dry-run, render the mapping preview so the CLI can print
  // it to stdout without needing to touch the filesystem. Same content the
  // user would see if they opened FILE_MAPPING.md after a real run.
  const dryRunResult = opts.dryRun
    ? buildConversionResult(conversionResultArgs)
    : undefined;
  const dryRunPreview = opts.dryRun ? renderFileMapping(conversionResultArgs) : undefined;

  return { summary, files: postFiles, dryRunPreview, dryRunResult };
}

export async function analyze(inputDir: string): Promise<{
  filesScanned: number;
  byKind: Record<string, number>;
  files: { relPath: string; kind: string; className: string }[];
}> {
  const javaFiles = await scanProject(inputDir);
  const byKind: Record<string, number> = {};
  for (const f of javaFiles) byKind[f.kind] = (byKind[f.kind] ?? 0) + 1;
  return {
    filesScanned: javaFiles.length,
    byKind,
    files: javaFiles.map((f) => ({
      relPath: f.relPath,
      kind: f.kind,
      className: f.className,
    })),
  };
}

/**
 * Convert an absolute file path to one relative to inputDir, for telemetry
 * privacy (we never send absolute paths off-machine — they may leak
 * usernames / project structure).
 */
function relativisePath(file: string, inputDir: string): string {
  if (!file) return "";
  try {
    return path.relative(inputDir, file).replace(/\\/g, "/");
  } catch {
    return path.basename(file);
  }
}

export * from "./types";

/** sel2pw's own version, for reports. */
function readOwnVersion(): string {
  try {
    return (
      fs.readJsonSync(path.resolve(__dirname, "..", "package.json")) as {
        version: string;
      }
    ).version;
  } catch {
    return "unknown";
  }
}
