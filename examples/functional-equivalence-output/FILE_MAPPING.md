# File Mapping

Source: `/sessions/blissful-stoic-mendel/mnt/Converter/examples/functional-equivalence-target`  
Output: `/sessions/blissful-stoic-mendel/mnt/Converter/examples/functional-equivalence-output`  
Generated: 2026-09-17T20:36:54.045Z  

**4 files scanned** — 4 converted, 0 stubbed, 0 skipped, 0 failed.

## Converted (4)

sel2pw generated Playwright TypeScript files for these sources. Run `npx tsc --noEmit` in the output folder to check for type errors and see `CONVERSION_REVIEW.md` for items that need manual review.

| Source (Java) | → | Output (TypeScript) | Kind |
| --- | :-: | --- | --- |
| `src/main/java/com/sel2pw/eval/pages/InventoryPage.java` | → | `pages/inventory.page.ts` | page-object |
| `src/main/java/com/sel2pw/eval/pages/LoginPage.java` | → | `pages/login.page.ts` | page-object |
| `src/test/java/com/sel2pw/eval/BaseTest.java` | → | `tests/fixtures.ts` | base |
| `src/test/java/com/sel2pw/eval/LoginTest.java` | → | `pages/login.page.ts` | test-class |

---

See `CONVERSION_REVIEW.md` for per-item warnings and manual actions, and `conversion-result.json` for the same data in machine-readable form.
