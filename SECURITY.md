# Security Policy

## Supported Versions

sel2pw follows semver. Security fixes are backported to the latest patch of the current major version only. Older major versions are unsupported once a new major is released.

| Version | Supported          |
| ------- | ------------------ |
| 2.x     | :white_check_mark: |
| 1.x     | :x: (please upgrade to 2.x — the migration is documented in `CHANGELOG.md`) |
| < 1.0   | :x:                |

## Reporting a Vulnerability

**Please do not open a public issue for security vulnerabilities.**

Instead, report the issue privately by one of these two channels:

1. **GitHub Security Advisory** (preferred): open a draft advisory at
   [https://github.com/javvadivijayprasad/sel2pw/security/advisories/new](https://github.com/javvadivijayprasad/sel2pw/security/advisories/new).
   This keeps the discussion private until a fix is ready and lets us coordinate a CVE if one is warranted.

2. **Email**: send the details to **jvijayprasad@gmail.com** with the subject
   line `[sel2pw security]`.

### What to include

- A clear description of the vulnerability
- Steps to reproduce (a minimal Java input file that triggers the issue is ideal)
- The sel2pw version, Node version, and OS you tested on
- Any suggested mitigation, if you have one

### What to expect

- **Acknowledgment within 72 hours** confirming we received the report
- **Initial assessment within 7 days** with a rough severity classification and expected timeline
- **Fix + release within 30 days** for confirmed issues at High severity or above
- Public disclosure and credit (if you'd like credit) after the fix ships

### Scope

Vulnerabilities we consider in-scope for the disclosure process:

- Arbitrary code execution in the sel2pw CLI when converting untrusted input files
- Path traversal / arbitrary file write outside the specified `--out` directory
- Sensitive information leakage (secrets, absolute paths that reveal usernames) in emitted output or telemetry
- Prototype pollution or dependency-chain vulnerabilities that affect sel2pw's runtime

**Out of scope:**

- Vulnerabilities in generated Playwright test code (that's a Playwright/user-code concern, not sel2pw)
- Issues in optional dependencies (`better-sqlite3`, `@yao-pkg/pkg`) unless they're triggered by sel2pw's default usage
- Denial of service via extremely large Java inputs (please open a normal issue for perf)

## Known `npm audit` warnings

Checked on 4 Dec 2026 with `npm audit --omit=dev` in a folder where only `@vijaypjavvadi/sel2pw` is installed.

### `lodash` / `lodash-es` (High) via `java-parser`

- **Advisories:** GHSA-r5fr-rjxr-66jc (`_.template`), GHSA-xxjr-mmjv-4gpg (`_.unset`, `_.omit`, `_.pullAt`). Fixed in `lodash` / `lodash-es` 4.17.23 and later.
- **Why it is there:** `java-parser` (every published version, up to 3.0.1) pins `lodash` 4.17.21, and its `chevrotain` 11.0.3 pins `lodash-es` 4.17.21. A library cannot change the versions its dependencies pin, and npm `overrides` in sel2pw's `package.json` only apply when installing sel2pw's own repository, not for projects that install sel2pw.
- **Why the risk is low:** the affected functions are never called. `java-parser` imports only `lodash/camelCase` and `lodash/findLast`. `chevrotain`, `chevrotain-allstar` and `@chevrotain/*` import only `assign, clone, compact, defaults, difference, drop, dropRight, every, filter, find, first, flatMap, flatten, forEach, groupBy, has, identity, includes, indexOf, isArray, isEmpty, isFunction, isObject, isRegExp, isString, isUndefined, keys, last, map, noop, pickBy, reduce, reject, some, uniq, upperFirst, values`. None of them is `template`, `unset`, `omit` or `pullAt`, and sel2pw never passes user input to lodash.
- **To silence it in your own project**, add this to your root `package.json` and run `npm install`:

  ```json
  "overrides": { "lodash": "^4.18.1", "lodash-es": "^4.18.1" }
  ```

  sel2pw's own repository uses the same overrides, so its tests run against the fixed versions.
- **Tracking:** the warning goes away when `java-parser` publishes a release with an updated `lodash` and `chevrotain`.

### `glob` / `minimatch` (Moderate) via `archiver`: removed in 2.2.1

`archiver` is only used by the optional HTTP service to zip conversion output. From 2.2.1 it is an optional peer dependency, so installing sel2pw (or a tool that embeds it, such as qa-mcp) no longer installs `archiver` or its `glob` / `minimatch`. The service's Docker image installs it explicitly.

Thank you for helping keep sel2pw and its users safe.
