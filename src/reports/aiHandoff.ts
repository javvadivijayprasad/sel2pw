import * as path from "path";
import * as fs from "fs-extra";
import { ConvertedFile, ReviewItem } from "../types";
import { ConversionResultJson, FileOutcome } from "./conversionResult";
import { maskNonCode } from "../transformers/lambdaMap";

/**
 * AI_HANDOFF.md — the part of the migration sel2pw did not finish, written so
 * the user can give it to the coding assistant they already use (Copilot,
 * Claude, ...) and say "fix the items in AI_HANDOFF.md".
 *
 * sel2pw itself never calls an AI here. The file is a deterministic list of
 * what is left, with the rules the assistant must follow (keep every
 * assertion, never make a test pass by weakening it).
 *
 * Items come from four places:
 *   1. review items (manual / warning) from the conversion,
 *   2. generated stubs whose methods still throw notImplemented(),
 *   3. Java syntax that is still in the TypeScript output,
 *   4. `// TODO(sel2pw):` markers not already covered by 1.
 */

export interface HandoffItem {
  title: string;
  /** Output file relative to the output folder, if known. */
  file: string | null;
  line?: number;
  /** Source Java file relative to the input folder, if known. */
  source?: string | null;
  problem: string;
  expected: string;
  code?: string;
}

const MAX_ITEMS = 200;

/** Java constructs that should not survive into TypeScript, with what to do about them. */
const LEFTOVER_JAVA: Array<{ test: RegExp; what: string; fix: string; raw?: boolean }> = [
  {
    test: /^\s*(?:case\b[^:]*|default)\s*->/,
    what: "Java switch arrow (`case X -> ...`)",
    fix: "Rewrite as a TypeScript `switch` with `case X:` and `return`/`break`, or as an object lookup.",
  },
  {
    test: /\b\w+::\w+/,
    what: "Java method reference (`Type::method`)",
    fix: "Replace with an arrow function, e.g. `String::length` → `(s) => s.length`, `this::onStart` → `(e) => this.onStart(e)`.",
  },
  {
    test: /\.stream\(\)|\bCollectors\./,
    what: "Java stream (`.stream()` / `Collectors`)",
    fix: "Use array methods instead: drop `.stream()`, `.collect(Collectors.toList())` → nothing, `.map/.filter/.forEach` stay. For locators use `await locator.all()` or `await locator.allInnerTexts()`.",
  },
  {
    test: /\(\s*\/\*\s*WebDriverWait removed\s*\*\/\s*\)/,
    what: "A removed `WebDriverWait` left an empty expression",
    fix: "Playwright waits on its own. Remove the call, or replace it with `await expect(locator).toBeVisible()` / `toBeHidden()` if the wait was checking state.",
    raw: true,
  },
];

export function buildAiHandoff(
  result: ConversionResultJson,
  files: ConvertedFile[],
  warnings: ReviewItem[],
): HandoffItem[] {
  const items: HandoffItem[] = [];
  const outputs = new Map<string, ConvertedFile>();
  for (const f of files) outputs.set(f.relPath.replace(/\\/g, "/"), f);

  // Review items carry either the absolute Java path or just the class name.
  const outcomeFor = (w: ReviewItem): FileOutcome | undefined => {
    const rel = path.relative(result.inputDir, w.file).replace(/\\/g, "/");
    return (
      result.files.find((f) => f.source === rel) ??
      result.files.find((f) => f.source.split("/").pop() === `${w.file}.java`)
    );
  };

  // 1) Review items.
  const coveredMessages = new Set<string>();
  for (const w of warnings) {
    const isValidateSkip = w.severity === "info" && /--validate/.test(w.message);
    if (w.severity === "info" && !isValidateSkip) continue;
    const outcome = outcomeFor(w);
    // Stubbed files get their own item below, with the method list.
    if (outcome?.status === "stubbed" && /stub/i.test(w.message)) {
      coveredMessages.add(oneLine(w.message));
      continue;
    }
    const out = outcome?.output ?? null;
    const file = out ? outputs.get(out) : undefined;
    const line = file && w.snippet ? findLine(file.source, w.snippet) : undefined;
    coveredMessages.add(oneLine(w.message));
    items.push({
      title: firstSentence(w.message),
      file: out,
      line,
      source: outcome?.source ?? null,
      problem: oneLine(w.message),
      expected: expectedFor(w),
      code: w.snippet ? w.snippet.trim() : undefined,
    });
  }

  // 2) Stubs.
  for (const o of result.files.filter((f) => f.status === "stubbed")) {
    const stub = o.output ? outputs.get(o.output) : undefined;
    const methods = stub
      ? [...stub.source.matchAll(/notImplemented\(`(\w+)`\)/g)].map((m) => m[1])
      : [];
    const className = stub?.source.match(/export class (\w+)/)?.[1];
    const callers = className ? findCallers(files, className, o.output) : [];
    items.push({
      title: `Fill in or replace the stub for \`${o.source.split("/").pop()}\``,
      file: o.output,
      source: o.source,
      problem:
        `sel2pw could not translate this helper class, so it wrote a typed stub whose methods throw when called` +
        (methods.length ? `: ${methods.map((m) => `\`${m}\``).join(", ")}.` : "."),
      expected:
        callers.length > 0
          ? `It is used at ${callers.slice(0, 8).join(", ")}${callers.length > 8 ? ` and ${callers.length - 8} more places` : ""}. ` +
            "Read the original Java and the stub's header comment. Implement what those call sites need with Playwright or a small npm library, or replace the calls with the Playwright feature named in the header. Delete the stub when nothing uses it."
          : "Nothing in the converted code calls it. Check the original Java to confirm it is not needed, then delete the stub.",
    });
  }

  // 3) Java syntax left in the output, and 4) TODO markers.
  for (const f of files) {
    if (!f.relPath.endsWith(".ts")) continue;
    const lines = f.source.split("\n");
    const mask = maskNonCode(f.source).split("\n");
    lines.forEach((text, i) => {
      for (const p of LEFTOVER_JAVA) {
        const target = p.raw ? text : (mask[i] ?? "");
        if (p.test.test(target)) {
          items.push({
            title: p.what,
            file: f.relPath,
            line: i + 1,
            problem: `${p.what} is still in the TypeScript output.`,
            expected: p.fix,
            code: text.trim(),
          });
          break;
        }
      }
      const todo = text.match(/\/\/\s*TODO\(sel2pw\):\s*(.*)$/);
      if (todo && !coveredMessages.has(oneLine(todo[1]))) {
        items.push({
          title: firstSentence(todo[1]),
          file: f.relPath,
          line: i + 1,
          problem: oneLine(todo[1]),
          expected:
            "Do what the TODO says, then delete the TODO comment. Keep the test's intent unchanged.",
          code: (lines[i + 1] ?? "").trim() || undefined,
        });
      }
    });
  }

  return mergeRepeats(items);
}

/** Identical items for the same file without a line number become one item with a count. */
function mergeRepeats(items: HandoffItem[]): HandoffItem[] {
  const out: HandoffItem[] = [];
  const seen = new Map<string, { item: HandoffItem; count: number }>();
  for (const it of items) {
    if (it.line !== undefined) {
      out.push(it);
      continue;
    }
    const key = `${it.file ?? ""}|${it.problem}`;
    const hit = seen.get(key);
    if (hit) {
      hit.count++;
      continue;
    }
    const entry = { item: { ...it }, count: 1 };
    seen.set(key, entry);
    out.push(entry.item);
  }
  for (const { item, count } of seen.values()) {
    if (count > 1) item.title = `${item.title} (${count} places in this file)`;
  }
  return out;
}

export function renderAiHandoff(
  result: ConversionResultJson,
  items: HandoffItem[],
  version: string,
): string {
  const shown = items.slice(0, MAX_ITEMS);
  const out: string[] = [];
  out.push("# AI handoff: finish this Selenium → Playwright migration");
  out.push("");
  out.push(
    "sel2pw converted what it could with fixed rules. This file lists what is left, with the rules for finishing it. " +
      'Open the output folder in VS Code and ask your coding assistant: **"Fix the items in AI_HANDOFF.md, one at a time, following its rules."**',
  );
  out.push("");
  out.push("## Context");
  out.push("");
  out.push(`- Converted by: sel2pw ${version}`);
  out.push(`- Original Selenium project: \`${result.inputDir}\``);
  out.push(`- Source stack: ${result.sourceStack}`);
  out.push(
    `- Files: ${result.stats.filesScanned} scanned, ${result.stats.converted} converted, ${result.stats.stubbed} stubbed, ${result.stats.skipped} skipped`,
  );
  out.push(
    "- Other reports here: `CONVERSION_REVIEW.md` (full review list), `FILE_MAPPING.md` (which Java file became which TypeScript file), `MIGRATION_NOTES.md` (project-wide notes).",
  );
  out.push("");
  out.push("## Rules for the assistant");
  out.push("");
  out.push(
    "1. **Keep every assertion.** Never delete an `expect(...)`, loosen a matcher, or turn a check into one that always passes to make a test green.",
  );
  out.push(
    "2. **Keep the test's intent.** If the original Java checked something, the TypeScript must check the same thing. Open the original Java file when unsure.",
  );
  out.push(
    "3. **Use Playwright, not Selenium habits:** locators and web-first assertions (`await expect(locator).toBeVisible()`), no `waitForTimeout` or sleeps, no new wait helpers. Page objects take `page: Page` and expose `Locator` fields.",
  );
  out.push(
    "4. **Small changes, one item at a time.** Do not reformat or rewrite files beyond the item. Do not change `playwright.config.ts` unless an item asks for it.",
  );
  out.push(
    "5. **If an item cannot be done faithfully** (for example the original depends on a database or an external service), leave a `// TODO:` comment explaining why instead of inventing behaviour.",
  );
  out.push(
    "6. **Check your work:** run `npx tsc --noEmit` after each change, and `npx playwright test` at the end.",
  );
  out.push("");
  out.push(`## Items (${items.length})`);
  out.push("");
  if (items.length === 0) {
    out.push(
      "Nothing is left for an assistant. Run `npx tsc --noEmit` and `npx playwright test` to confirm.",
    );
    out.push("");
  }
  shown.forEach((it, n) => {
    const where = it.file
      ? `\`${it.file}${it.line ? `:${it.line}` : ""}\``
      : "project-wide";
    out.push(`### ${n + 1}. ${it.title}`);
    out.push("");
    out.push(`- **Where:** ${where}`);
    if (it.source) out.push(`- **Original Java:** \`${it.source}\``);
    out.push(`- **Problem:** ${it.problem}`);
    out.push(`- **Expected:** ${it.expected}`);
    if (it.code) {
      out.push("");
      out.push("```");
      out.push(it.code);
      out.push("```");
    }
    out.push("");
  });
  if (items.length > shown.length) {
    out.push(
      `_${items.length - shown.length} more items are not shown here; see \`CONVERSION_REVIEW.md\`._`,
    );
    out.push("");
  }
  out.push("## Done when");
  out.push("");
  out.push(
    "- [ ] Every item above is fixed, or has a `// TODO:` explaining why it cannot be.",
  );
  out.push("- [ ] `npx tsc --noEmit` reports no errors.");
  out.push("- [ ] `npx playwright test` passes, with no assertion removed or weakened.");
  out.push('- [ ] No `TODO(sel2pw)` markers are left (`grep -r "TODO(sel2pw)" .`).');
  out.push("");
  return out.join("\n");
}

export async function writeAiHandoff(
  outputDir: string,
  result: ConversionResultJson,
  files: ConvertedFile[],
  warnings: ReviewItem[],
  version: string,
): Promise<string> {
  const items = buildAiHandoff(result, files, warnings);
  const target = path.join(outputDir, "AI_HANDOFF.md");
  await fs.writeFile(target, renderAiHandoff(result, items, version), "utf8");
  return target;
}

function expectedFor(w: ReviewItem): string {
  const m = w.message;
  if (/\.first\(\)/.test(m)) {
    return "Check how many elements each selector should match on the real page. If exactly one, tighten the selector and remove `.first()`; if several are expected, keep `.first()` or use `.nth(i)` as the original intended.";
  }
  if (/--validate/.test(m)) {
    return "Run `npm install`, then `npx tsc --noEmit`, and fix the compile errors it reports.";
  }
  if (/TypeScript compile error/.test(m)) {
    return "Fix the compile error without changing what the test checks.";
  }
  if (w.severity === "manual") {
    return "Port this by hand, following the message above and the original Java.";
  }
  return "Review it against the original Java and change the TypeScript only if the behaviour differs.";
}

function findLine(source: string, snippet: string): number | undefined {
  const needle = snippet.trim().split("\n")[0].slice(0, 30).trim();
  if (!needle) return undefined;
  const idx = source.split("\n").findIndex((l) => l.includes(needle));
  return idx >= 0 ? idx + 1 : undefined;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function firstSentence(s: string): string {
  const t = oneLine(s).replace(/`/g, "");
  const m = t.match(/^(.{1,90}?[.:;])(\s|$)/);
  const head = m ? m[1].replace(/[.:;]$/, "") : t.slice(0, 90);
  return head.length < t.length && !m ? `${head}…` : head;
}

/** `file:line` of every use of `ClassName.` outside the stub itself. */
function findCallers(
  files: ConvertedFile[],
  className: string,
  stubPath: string | null,
): string[] {
  const re = new RegExp(`\\b${className}\\.\\w+`);
  const out: string[] = [];
  for (const f of files) {
    if (f.relPath === stubPath || !f.relPath.endsWith(".ts")) continue;
    f.source.split("\n").forEach((l, i) => {
      if (re.test(l) && !/^\s*(\/\/|\*)/.test(l)) out.push(`\`${f.relPath}:${i + 1}\``);
    });
  }
  return out;
}
