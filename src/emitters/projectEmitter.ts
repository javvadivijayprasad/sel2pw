import * as path from "path";
import * as fs from "fs-extra";
import { ConvertedFile, ConversionSummary } from "../types";

/**
 * Write a complete Playwright project to `outDir`:
 *   - package.json, playwright.config.ts, tsconfig.json (from templates/)
 *   - .gitignore
 *   - pages/*.page.ts and tests/*.spec.ts (from converted files)
 *   - CONVERSION_REVIEW.md (written separately by the report module)
 */
export type PlaywrightBrowser = "chromium" | "firefox" | "webkit";

const BROWSER_PROJECTS: Record<PlaywrightBrowser, string> = {
  chromium: "{ name: 'chromium', use: { ...devices['Desktop Chrome'] } },",
  firefox: "{ name: 'firefox', use: { ...devices['Desktop Firefox'] } },",
  webkit: "{ name: 'webkit', use: { ...devices['Desktop Safari'] } },",
};

/**
 * Which Playwright browsers the Selenium suite used, from the WebDriver classes
 * it creates (`new ChromeDriver()`, `FirefoxOptions`, `WebDriverManager.edgedriver()`).
 * Chrome and Edge map to chromium, Safari to webkit. Defaults to chromium when
 * nothing is found (for example when the driver comes from a remote grid).
 */
export function detectBrowsers(sources: string[]): PlaywrightBrowser[] {
  const all = sources.join("\n");
  const found = new Set<PlaywrightBrowser>();
  if (
    /\b(?:Chrome|Edge|Chromium)(?:Driver|Options)\b|\b(?:chrome|edge)driver\s*\(/.test(
      all,
    )
  ) {
    found.add("chromium");
  }
  if (/\bFirefox(?:Driver|Options)\b|\bfirefoxdriver\s*\(/.test(all))
    found.add("firefox");
  if (/\bSafari(?:Driver|Options)\b|\bsafaridriver\s*\(/.test(all)) found.add("webkit");
  if (found.size === 0) found.add("chromium");
  return (["chromium", "firefox", "webkit"] as PlaywrightBrowser[]).filter((b) =>
    found.has(b),
  );
}

/** Enable only the given browsers in the template config; comment the others out. */
export function selectBrowserProjects(
  config: string,
  browsers: PlaywrightBrowser[],
): string {
  let out = config;
  for (const b of Object.keys(BROWSER_PROJECTS) as PlaywrightBrowser[]) {
    if (browsers.includes(b)) continue;
    out = out.replace(
      BROWSER_PROJECTS[b],
      `// ${BROWSER_PROJECTS[b]} // not used by the Selenium suite; to enable, uncomment and run: npx playwright install ${b}`,
    );
  }
  return out;
}

export async function emitProject(
  outDir: string,
  files: ConvertedFile[],
  summary: ConversionSummary,
  templatesDir: string,
  browsers: PlaywrightBrowser[] = ["chromium", "firefox", "webkit"],
): Promise<void> {
  await fs.ensureDir(outDir);

  // Scaffolding files from templates.
  const tplFiles = [
    { tpl: "package.json.tmpl", out: "package.json" },
    { tpl: "playwright.config.ts.tmpl", out: "playwright.config.ts" },
    { tpl: "tsconfig.json.tmpl", out: "tsconfig.json" },
    { tpl: "gitignore.tmpl", out: ".gitignore" },
    // Read automatically by GitHub Copilot in VS Code; points at AI_HANDOFF.md.
    { tpl: "copilot-instructions.md.tmpl", out: ".github/copilot-instructions.md" },
  ];

  for (const { tpl, out } of tplFiles) {
    const tplPath = path.join(templatesDir, tpl);
    if (!(await fs.pathExists(tplPath))) continue;
    const target = path.join(outDir, out);
    if (!(await fs.pathExists(target))) {
      if (out === "playwright.config.ts") {
        const tpl = await fs.readFile(tplPath, "utf8");
        await fs.writeFile(target, selectBrowserProjects(tpl, browsers), "utf8");
      } else {
        await fs.copy(tplPath, target);
      }
    }
  }

  // Converted source files.
  for (const f of files) {
    const target = path.join(outDir, f.relPath);
    await fs.ensureDir(path.dirname(target));
    await fs.writeFile(target, f.source, "utf8");
  }

  // Helpful README inside the generated project.
  const readme = `# Generated Playwright Project

This project was generated from \`${summary.inputDir}\` by **sel2pw**.

## Setup

\`\`\`bash
npm install
npx playwright install ${browsers.join(" ")}
npx playwright test
\`\`\`

\`playwright.config.ts\` enables ${browsers.join(", ")}, the browser${browsers.length === 1 ? "" : "s"} the Selenium suite used. The other browsers are commented out there; to add one, uncomment it and run \`npx playwright install <browser>\`.

See \`CONVERSION_REVIEW.md\` for items that need manual cleanup before tests will run green.

## Stats

- Files scanned: ${summary.filesScanned}
- Page Objects converted: ${summary.pageObjectsConverted}
- Test classes converted: ${summary.testClassesConverted}
- Test methods converted: ${summary.testMethodsConverted}
- Review items: ${summary.warnings.length}
`;
  await fs.writeFile(path.join(outDir, "README.md"), readme, "utf8");
}
