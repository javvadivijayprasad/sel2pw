# sel2pw v2.2.1

A small patch that cuts the `npm audit` warnings projects inherit when they install sel2pw.

## Install

```bash
npx @vijaypjavvadi/sel2pw@2.2.1 convert ./my-selenium-project --out ./my-playwright-project
```

VS Code: install **sel2pw — Selenium to Playwright Converter** from the Marketplace (publisher `vijaypjavvadi`), or the `.vsix` attached to this release.

## Changed

- **`archiver` is now an optional peer dependency.** Only the HTTP service uses it, so installing sel2pw no longer brings in `archiver` and its vulnerable `glob` / `minimatch` (3 moderate `npm audit` warnings gone).
- **`lodash` warning explained.** `java-parser` pins `lodash` 4.17.21; none of the affected functions is used. `SECURITY.md` shows the one-line `overrides` entry that removes the warning in your project.

No change to conversion output. Everything in 2.2.0 (AI_HANDOFF.md, lambdas, strict-mode locators) is included.
