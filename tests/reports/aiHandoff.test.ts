import { describe, expect, it } from "vitest";
import { buildAiHandoff, renderAiHandoff } from "../../src/reports/aiHandoff";
import { ConversionResultJson } from "../../src/reports/conversionResult";
import { ConvertedFile, ReviewItem } from "../../src/types";

const result: ConversionResultJson = {
  schema: "sel2pw.conversion-result.v1",
  inputDir: "/in",
  outputDir: "/out",
  sourceStack: "java-testng",
  generatedAt: "2026-12-03T00:00:00Z",
  stats: {
    filesScanned: 3,
    converted: 2,
    stubbed: 1,
    skipped: 0,
    failed: 0,
    manualReviewItems: 1,
    warningItems: 1,
    infoItems: 1,
  },
  files: [
    {
      source: "src/pages/LoginPage.java",
      output: "pages/login.page.ts",
      sourceKind: "page-object",
      status: "converted",
      reason: "",
      action: "",
      severity: "warning",
    },
    {
      source: "src/util/ExcelUtils.java",
      output: "tests/_legacy-stubs/excel-utils.ts",
      sourceKind: "unknown",
      status: "stubbed",
      reason: "",
      action: "",
      severity: "manual",
    },
    {
      source: "src/tests/LoginTest.java",
      output: "tests/login.spec.ts",
      sourceKind: "test-class",
      status: "converted",
      reason: "",
      action: "",
      severity: "ok",
    },
  ],
  projectNotes: [],
  reviewReportPath: "/out/CONVERSION_REVIEW.md",
  migrationNotesPath: "/out/MIGRATION_NOTES.md",
};

const files: ConvertedFile[] = [
  {
    relPath: "pages/login.page.ts",
    kind: "page-object",
    warnings: [],
    source: [
      "export class LoginPage {",
      '  readonly error = page.locator(".error").first();',
      "  names() { return this.items.stream().map((e) => e.name); }",
      "}",
    ].join("\n"),
  },
  {
    relPath: "tests/_legacy-stubs/excel-utils.ts",
    kind: "config",
    warnings: [],
    source: [
      "export class ExcelUtils {",
      "  static getCellData(): any {",
      "    return ExcelUtils.notImplemented(`getCellData`);",
      "  }",
      "}",
    ].join("\n"),
  },
  {
    relPath: "tests/login.spec.ts",
    kind: "test",
    warnings: [],
    source: [
      "test('login', async ({ page }) => {",
      "  const user = ExcelUtils.getCellData();",
      "  // TODO(sel2pw): convert this data provider to a for loop",
      "  return (/* WebDriverWait removed */).until(x);",
      '  log("a::b and x -> y in a string");',
      "});",
    ].join("\n"),
  },
];

const warnings: ReviewItem[] = [
  {
    file: "/in/src/pages/LoginPage.java",
    severity: "warning",
    message:
      "Locator given `.first()`: `error`. Selenium's @FindBy WebElement uses the first matching element.",
  },
  {
    file: "ExcelUtils",
    severity: "manual",
    message:
      "Detected legacy utility `ExcelUtils`. Generated a stub at `tests/_legacy-stubs/excel-utils.ts`.",
  },
  { file: "/in", severity: "info", message: "Source stack: java-testng." },
  {
    file: "/in/src/tests/LoginTest.java",
    severity: "warning",
    message: "executeScript was partially auto-converted.",
  },
  {
    file: "/in/src/tests/LoginTest.java",
    severity: "warning",
    message: "executeScript was partially auto-converted.",
  },
];

describe("AI_HANDOFF.md", () => {
  const items = buildAiHandoff(result, files, warnings);
  const md = renderAiHandoff(result, items, "2.2.0");

  it("lists review items with their output file and original Java", () => {
    const first = items.find((i) => i.problem.includes(".first()"));
    expect(first?.file).toBe("pages/login.page.ts");
    expect(first?.source).toBe("src/pages/LoginPage.java");
    expect(first?.expected).toContain("tighten the selector");
  });

  it("skips plain info items", () => {
    expect(items.some((i) => i.problem.includes("Source stack"))).toBe(false);
  });

  it("gives each stub one item with its callers, not a second review item", () => {
    const stubItems = items.filter(
      (i) => i.file === "tests/_legacy-stubs/excel-utils.ts",
    );
    expect(stubItems).toHaveLength(1);
    expect(stubItems[0].problem).toContain("`getCellData`");
    expect(stubItems[0].expected).toContain("`tests/login.spec.ts:2`");
    expect(items.some((i) => i.problem.startsWith("Detected legacy utility"))).toBe(
      false,
    );
  });

  it("finds Java left in the output, but not inside strings", () => {
    const stream = items.find((i) => i.title.startsWith("Java stream"));
    expect(stream?.file).toBe("pages/login.page.ts");
    expect(stream?.line).toBe(3);
    expect(items.find((i) => i.title.includes("WebDriverWait"))?.line).toBe(4);
    expect(items.some((i) => i.line === 5)).toBe(false); // "a::b ... ->" is inside a string
  });

  it("includes TODO(sel2pw) markers with their line", () => {
    const todo = items.find((i) => i.problem.includes("data provider"));
    expect(todo?.file).toBe("tests/login.spec.ts");
    expect(todo?.line).toBe(3);
  });

  it("merges identical items in the same file", () => {
    const exec = items.filter((i) => i.problem.includes("executeScript"));
    expect(exec).toHaveLength(1);
    expect(exec[0].title).toContain("2 places in this file");
  });

  it("states the rules an assistant must follow", () => {
    expect(md).toContain("Keep every assertion");
    expect(md).toContain("npx tsc --noEmit");
    expect(md).toContain("sel2pw 2.2.0");
    expect(md).toContain(`## Items (${items.length})`);
  });
});
