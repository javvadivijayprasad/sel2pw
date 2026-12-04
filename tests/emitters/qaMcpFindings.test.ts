import { describe, it, expect, beforeAll } from "vitest";
import * as path from "path";
import * as fs from "fs-extra";
import * as os from "os";
import { convert } from "../../src/index";
import { detectBrowsers, selectBrowserProjects } from "../../src/emitters/projectEmitter";
import {
  needsFirst,
  renderLocatorFieldAssignment,
} from "../../src/transformers/locatorMapper";
import { tscValidate } from "../../src/post/tscValidate";

// Findings from the qa-mcp end-to-end run (handoff of 3 Dec 2026) on
// examples/functional-equivalence-target.

describe("single @FindBy WebElement fields get .first()", () => {
  it("adds .first() for css/xpath/className fields and not for ids", () => {
    const css = {
      name: "item",
      by: "css" as const,
      value: ".item",
      rawLine: "",
      single: true,
    };
    const id = {
      name: "user",
      by: "id" as const,
      value: "user",
      rawLine: "",
      single: true,
    };
    const byField = { name: "row", by: "css" as const, value: ".row", rawLine: "" };
    expect(needsFirst(css)).toBe(true);
    expect(needsFirst(id)).toBe(false);
    expect(needsFirst(byField)).toBe(false); // a `By` field may be used with findElements
    expect(renderLocatorFieldAssignment(css)).toBe(
      '    this.item = page.locator(".item").first();',
    );
    expect(renderLocatorFieldAssignment(id)).toBe(
      '    this.user = page.locator("#user");',
    );
  });
});

describe("browsers in playwright.config.ts follow the Selenium suite", () => {
  const tpl = [
    "  projects: [",
    "    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },",
    "    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },",
    "    { name: 'webkit', use: { ...devices['Desktop Safari'] } },",
    "  ],",
  ].join("\n");

  it("detects the drivers the suite creates", () => {
    expect(detectBrowsers(["driver = new ChromeDriver();"])).toEqual(["chromium"]);
    expect(detectBrowsers(["new FirefoxDriver(opts)", "new EdgeDriver()"])).toEqual([
      "chromium",
      "firefox",
    ]);
    expect(detectBrowsers(["SafariOptions o;"])).toEqual(["webkit"]);
    expect(detectBrowsers(["driver = new RemoteWebDriver(url, caps);"])).toEqual([
      "chromium",
    ]);
  });

  it("comments out the browsers that are not used", () => {
    const out = selectBrowserProjects(tpl, ["chromium"]);
    expect(out).toContain("    { name: 'chromium'");
    expect(out).toContain("// { name: 'firefox'");
    expect(out).toContain("// { name: 'webkit'");
    expect(out).toContain("npx playwright install firefox");
  });
});

describe("converting examples/functional-equivalence-target", () => {
  let outputDir: string;

  beforeAll(async () => {
    outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "sel2pw-qamcp-"));
    await convert({
      inputDir: path.resolve(__dirname, "../../examples/functional-equivalence-target"),
      outputDir,
      telemetryDb: false,
    });
  });

  it("gives the multi-match inventory locator .first()", async () => {
    const src = await fs.readFile(
      path.join(outputDir, "pages/inventory.page.ts"),
      "utf8",
    );
    expect(src).toContain('page.locator(".inventory_item").first()');
    expect(src).toContain('page.locator("#shopping_cart_container");');
  });

  it("lists the .first() locators in CONVERSION_REVIEW.md and conversion-result.json", async () => {
    const review = await fs.readFile(
      path.join(outputDir, "CONVERSION_REVIEW.md"),
      "utf8",
    );
    expect(review).toContain("`firstInventoryItem`");
    const result = await fs.readJson(path.join(outputDir, "conversion-result.json"));
    expect(result.stats.warningItems).toBeGreaterThan(0);
  });

  it("mentions strict mode in MIGRATION_NOTES.md", async () => {
    const notes = await fs.readFile(path.join(outputDir, "MIGRATION_NOTES.md"), "utf8");
    expect(notes).toContain("Strict mode");
  });

  it("enables only chromium, the browser the suite used", async () => {
    const cfg = await fs.readFile(path.join(outputDir, "playwright.config.ts"), "utf8");
    expect(cfg).toMatch(/^\s*\{ name: 'chromium'/m);
    expect(cfg).toMatch(/^\s*\/\/ \{ name: 'firefox'/m);
    const readme = await fs.readFile(path.join(outputDir, "README.md"), "utf8");
    expect(readme).toContain("npx playwright install chromium");
  });

  it("writes AI_HANDOFF.md and Copilot instructions for the remaining work", async () => {
    const handoff = await fs.readFile(path.join(outputDir, "AI_HANDOFF.md"), "utf8");
    expect(handoff).toContain("Keep every assertion");
    expect(handoff).toContain("pages/inventory.page.ts");
    const copilot = await fs.readFile(
      path.join(outputDir, ".github", "copilot-instructions.md"),
      "utf8",
    );
    expect(copilot).toContain("AI_HANDOFF.md");
  });

  it("does not import expect into page objects that do not use it", async () => {
    const src = await fs.readFile(path.join(outputDir, "pages/login.page.ts"), "utf8");
    expect(src.split("\n")[0]).toBe("import { Page, Locator } from '@playwright/test';");
  });
});

describe("dry runs and --validate", () => {
  it("a dry run does not create the telemetry database", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "sel2pw-dry-"));
    const db = path.join(tmp, ".sel2pw", "telemetry.db");
    await convert({
      inputDir: path.resolve(__dirname, "../../examples/selenium-testng-sample"),
      outputDir: path.join(tmp, "out"),
      dryRun: true,
      telemetryDb: db,
    });
    expect(await fs.pathExists(db)).toBe(false);
    expect(await fs.pathExists(path.join(tmp, "out"))).toBe(false);
  });

  it("--validate reports 'skipped' when the output has no dependencies installed", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "sel2pw-val-"));
    await fs.writeJson(path.join(tmp, "tsconfig.json"), { compilerOptions: {} });
    const r = await tscValidate(tmp);
    expect(r.ok).toBe(false);
    expect(r.warnings[0].message).toContain("was skipped");
  });
});
