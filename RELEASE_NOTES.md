# sel2pw v2.2.0

This release makes the converted output easier to finish and more honest about what is left. Every output folder now has an **`AI_HANDOFF.md`** you can give to the coding assistant you already use, and the saucedemo sample converts and passes with no hand edits.

## Install

```bash
npx @vijaypjavvadi/sel2pw@2.2.0 convert ./my-selenium-project --out ./my-playwright-project
```

VS Code: install **sel2pw — Selenium to Playwright Converter** from the Marketplace (publisher `vijaypjavvadi`), or the `.vsix` attached to this release. Extension 2.2.0 bundles engine 2.2.0.

## New

- **`AI_HANDOFF.md`**: everything sel2pw could not finish, item by item (file and line, the original Java, the problem, what is expected), with rules for the assistant: keep every assertion, never make a test pass by weakening it, use Playwright idioms. In VS Code, open the output folder and ask *"Fix the items in AI_HANDOFF.md, one at a time, following its rules."* sel2pw itself sends nothing to any AI.
- **`.github/copilot-instructions.md`**: GitHub Copilot reads it automatically, so the same rules apply in any chat about the project.
- **Java lambdas become arrow functions** (`x -> x.click()` becomes `(x) => x.click()`), with strings and comments left alone (#20).

## Fixed

- **Multi-match locators no longer fail in strict mode.** `@FindBy` fields that are not ids get `.first()`, which is what Selenium did, and are listed for review.
- **`await` goes at the start of chained calls** (`getDriver().findElement(x).click()` no longer becomes `getDriver()await .findElement(...)`), and `wait.until(visibilityOf(el)).getText()` becomes `await el.innerText()`.
- **`--dry-run` writes nothing**; new `--no-telemetry` flag.
- **`--validate` says when it was skipped** instead of reporting success, and no longer hides real compile errors.
- **Only the browsers your Selenium suite used are enabled** in `playwright.config.ts`.
- **`convert` prints the next commands**, and page objects only import `expect` when they use it.

Benchmark (12 real projects): TypeScript errors 387 → 347.

Thanks to the qa-mcp build session for the end-to-end findings behind most of these fixes.
