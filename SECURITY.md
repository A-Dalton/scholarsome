## Reporting a vulnerability

Reach out to the <a href="https://github.com/A-Dalton">project lead</a> directly when reporting a vulnerability. __Do not__ use public facing areas, such as GitHub issues, to report security vulnerabilities.

Additionally, you can email support@scholarsome.com to report security issues.

A public security advisory will be created once a patch for the issue is available.

## Dependency security

Dependencies are tracked with `npm audit` and Dependabot (`.github/dependabot.yml`). Run `npm audit` after changing dependencies; the goal is to keep the report free of findings other than the accepted ones below.

After the dependency update described here, a clean install followed by `npm audit` reports **1 low finding (`quill`) and no moderate, high, or critical findings**. The `braces` and `deepmerge` advisories below are still accepted and remain present in build/dev tooling, but the current `npm audit` run does not surface them in this tree.

The previous 51-finding report was mostly a set of dependency-chain findings: npm audit attributes a finding to every package that pulls in a vulnerable transitive dependency. The pins below force patched versions at the vulnerable roots (for example `css-select` via `css-what`, `cssnano` via `cssnano-preset-default`/`postcss-svgo`, and `@nx/webpack` via `css-minimizer-webpack-plugin`/`webpack-dev-server`), which removes those chains from the tree.

## Accepted vulnerabilities

### braces 3.0.3 — stack-exhaustion DoS via deeply nested glob patterns (high)

- **Advisory:** [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm) / CVE-2026-93687 (CVSS 8.7). Affects every published braces version — `3.0.3` is both the newest release and the version installed here — **no patched version exists**. The AST walkers lack depth guards, so a deeply nested `{a,b{c,d},…}` pattern can exhaust the call stack and crash the Node process with an uncaught `RangeError`.
- **Where it is used:** `braces` is the glob-expansion primitive underneath `micromatch`, used by build/dev tooling such as `@docusaurus/core` (`@docusaurus/utils` → `micromatch` → `braces`, plus `chokidar`) and `webpack-dev-server` (`chokidar`). The production API bundle does not contain `braces`.
- **Why this is accepted:**
  - Glob patterns come from repository configuration and CLI flags, never from untrusted runtime input.
  - The production API bundle does not contain `micromatch` / `braces`; the front-end and docs bundles only contain unrelated strings.
  - The exposure is a build-time availability nuisance on a developer machine, not an attack surface of the deployed application.
- **Revisit when:** a braces release with depth guards ships. Upstream tracking: [micromatch/braces#70](https://github.com/micromatch/braces/issues/70). The current `npm audit` report does not include this advisory, so it contributes no finding here; if Dependabot or `npm audit` surfaces it later, it remains accepted for the reasons above.

### deepmerge 4.3.1 — prototype poisoning of returned objects (low)

- **Advisory:** [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4) (CVSS 5.3, npm severity low). Affects `deepmerge` `>= 4.2.0 <= 4.3.1`; `4.3.1` is the latest release, so **no patched version exists**.
- **Where it is used:** `jest-config` (and therefore `jest` / `@jest/*` / `@nx/jest`), `fork-ts-checker-webpack-plugin` (and therefore `@nx/webpack`), and `@svgr/plugin-svgo` (and therefore `@svgr/webpack` / `@docusaurus/plugin-svgr` / `@docusaurus/preset-classic`).
- **Why this is accepted:**
  - The merge inputs are build/test configuration derived from repository files, not untrusted runtime data.
  - None of this code is part of the shipped application bundle.
  - The advisory is low severity (integrity-only impact).
- **Revisit when:** a `deepmerge` release fixes the prototype-poisoning behavior; npm's suggested "fixes" are downgrades of `@docusaurus/preset-classic` / `jest-preset-angular`, not security fixes, and are not used. The current `npm audit` run does not surface this advisory.

### quill 2.0.3 — XSS via the HTML export feature (low)

- **Advisory:** [GHSA-v3m3-f69x-jf25](https://github.com/advisories/GHSA-v3m3-f69x-jf25) / CVE-2025-15056 (CVSS 6.1, npm severity low). Affects exactly `2.0.3` — which is both the newest published release and the version pinned here — **no patched version exists**.
- **Where it is used:** the front-end rich-text editor (`ngx-quill@31` with `quill-resize-module`). `ngx-quill@31` requires `quill ^2.0.3`, so the only version-based "fix" would be a downgrade.
- **Why this is accepted:**
  - The flaw is in quill's client-side HTML export path. Content reaching the server is sanitized by `sanitize-html` via class-transformer `@Transform` handlers in every user-content DTO (cards, sets, folders, Quizlet/file imports), so stored XSS is not reachable through the editor.
- **Revisit when:** a quill release > 2.0.3 ships. This is the only finding the current `npm audit` run reports.

## Deprecation warnings

These are deprecation notices, not vulnerability findings, and remain because their parent packages still use them.

- `lodash.isequal@4.5.0`: used by `quill-delta@5.1.0` (under `quill@2.0.3`) and `@redocly/openapi-core@1.16.0` (under the docs/Redoc tooling). The package is deprecated in favour of `node:util.isDeepStrictEqual`, but no non-deprecated replacement exists in those parent packages without a major upgrade that would change their APIs.
- `whatwg-encoding@3.1.1`: used by `jsdom@30.1.3` (the project's `jsdom` dev dependency and the `jest-environment-jsdom` stack). The deprecation recommends `@exodus/bytes`. Upgrading `jsdom` to 31.x removes the dependency, but 31.x changes CSS serialization and breaks the front-end `CardReviewInfoContentComponent` test, so the upgrade was rejected.

## Dependency overrides

`package.json` cannot contain comments, so the intent of each override is documented here. An override forces a dependency version across the whole tree, even where it conflicts with a parent package's declared range. Overrides can also be scoped to a single parent (`"parent": { "dependency": "spec" }`).

`joi` is a direct dependency of the root; its direct spec is kept equal to the global override, because npm rejects an override that conflicts with a direct dependency (`EOVERRIDE`).

**Do not remove an override without re-running `npm audit`.** Most exist specifically to keep vulnerable transitive versions out of the lockfile; each can be dropped only once the parent package's own dependency range resolves to a patched version.

### Security-driven pins

| Override | Reason |
| --- | --- |
| `@prisma/config → effect: 3.22.5` | Clears [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) (high, ReDoS in `Schema.TemplateLiteral` compiled regex) affecting `<= 3.22.0`. `@prisma/config@7.10.1` pins `effect 3.20.0` exactly; `3.22.5` is the newest patched 3.x release. Verified by `npm run generate`. |
| `argparse: ^2.0.1` | Clears the `sprintf-js` chain: [GHSA-hp3w-g68c-fv3c](https://github.com/advisories/GHSA-hp3w-g68c-fv3c) (moderate, DoS via unbounded precision specifiers, `<= 1.1.3`) reached via `argparse@1.0.10` → `js-yaml@3` → `@istanbuljs/load-nyc-config` → `babel-plugin-istanbul` → Jest, and the `@nx/*` packages. `argparse@2` has no `sprintf-js` dependency. Removing this override reintroduces nested `argparse@1.0.10` copies. |
| `body-parser: ^2.4.0` | Clears [GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828) (high, DoS via trailing bytes after a compressed request body), affecting `< 1.20.9` and `>= 2.0.0 < 2.4.0`. Remaining `webpack-dev-server` nested `express@4` only accepts `~1.20.5`; without the override it installs a nested `body-parser@1.20.9`. Both are patched now, so this is no longer strictly security-required, but removing it introduces a downgraded duplicate copy, so it is retained. |
| `cross-spawn: ^7.1.2` | Clears [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) (critical, command injection on Windows when spawning batch files, `>=7.0.0 <7.1.0`), [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) (high, argument injection on Windows, `>=7.0.4 <7.1.0`), and [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) (high, command injection when the command is not a plain program name/path, `>=7.0.0 <7.1.1`). Reached via `execa` (Cypress/Jest tooling), `eslint`, and `foreground-child`. `7.1.2` is the newest 7.x release; verified by `npm run build` and `npm run test`. |
| `css-select: ^7.0.0` | Clears the `css-select` npm audit finding (moderate, range `2.1.0–6.0.0`), which is the dependency-chain finding sourced from vulnerable `css-what`. Reached via `cheerio-select`, `renderkid`, `svgo`, and `@nx/webpack`'s nested `svgo`. `7.0.0` has both ESM and CommonJS exports, so the existing `require('css-select')` consumers continue to work. Verified by the docs build. |
| `css-what: ^8.1.0` | Clears [GHSA-4x64-245j-54h4](https://github.com/advisories/GHSA-4x64-245j-54h4), [GHSA-2xp8-p559-r942](https://github.com/advisories/GHSA-2xp8-p559-r942), and [GHSA-9j36-46c5-8qff](https://github.com/advisories/GHSA-9j36-46c5-8qff) (all moderate, CSS injection / call-stack exhaustion, `>=2.0.0 <8.1.0`). Reached via `svgo`, `cheerio-select`, `renderkid`, and `css-select`. `8.1.0` keeps a CommonJS `require` export, so the CJS consumers work. Verified by the docs build. |
| `cssnano: ^9.8.0` | Clears the `cssnano` npm audit finding (moderate, range `6.0.2–8.0.10`). It deliberately stays on the 9.x line: `cssnano@10` rejects the string preset that Docusaurus passes (`preset: require.resolve('@docusaurus/cssnano-preset')`), and the docs build fails with `Option "preset" must be a preset imported from cssnano`. `^9.8.0` resolves to `9.9.0`, which accepts the preset path. Verified by `npm run build`. |
| `cssnano-preset-advanced: ^9.7.0` | Clears the `cssnano-preset-advanced` npm audit finding (moderate, range `6.0.2–8.0.10`). Kept in the 9.x line for compatibility with `cssnano@9` and the Docusaurus preset. Verified by `npm run build`. |
| `cssnano-preset-default: ^9.8.0` | Clears the `cssnano-preset-default` npm audit finding (moderate, range `6.0.2–9.7.0`). The 9.8 preset no longer pulls in the vulnerable `postcss-svgo`/`svgo` chain, so this also clears the dependent `postcss-svgo` and `svgo` findings. Verified by `npm run build`. |
| `dompurify: ^3.5.1` | Clears [GHSA-qm7q-q8h9-jg8q](https://github.com/advisories/GHSA-qm7q-q8h9-jg8q) (moderate, `SAFE_FOR_TEMPLATES` bypass, `<3.4.18`) and [GHSA-hrxw-jjj6-2g2j](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j) (high, nested `<form>` template-expression reassembly, `<3.5.0`). Reached via `redoc` in the docs build. Verified by `npm run build`. |
| `fast-uri: ^4.2.3` | Clears four advisories affecting `3.0.0–3.1.8`: [GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg) and [GHSA-wjr9-j795-jxcr](https://github.com/advisories/GHSA-wjr9-j795-jxcr) (moderate), [GHSA-xhq7-xmqj-769h](https://github.com/advisories/GHSA-xhq7-xmqj-769h) and [GHSA-333x-w4r6-6crp](https://github.com/advisories/GHSA-333x-w4r6-6crp) (low). `ajv` / `@redocly/ajv` declare `^3.0.1`. Without the override they resolve to the patched `3.1.9`, so it is no longer security-required, but removing it downgrades `fast-uri` from 4.x to 3.x, so it is retained. |
| `fast-xml-parser: ^5.12.1` | Clears [GHSA-474x-hrwr-fgx4](https://github.com/advisories/GHSA-474x-hrwr-fgx4) (low, quadratic CPU use scanning unterminated stop-node tags) affecting `<= 5.11.2`. Reached via `redoc@2.4.0` → `openapi-sampler@1.7.5` and used by the docs build. `5.12.1` is the patched release; its transitive peers were updated with it and verified. |
| `glob: ^14.0.9` | Clears [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) (moderate, `AbortSignal` cancellation bypass / post-timeout filesystem traversal, `9.0.0–14.0.1`), plus the newly surfaced [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) (moderate, brace-expansion limit missing for `ignore` patterns, `>=13.0.5 <=14.0.5`) and [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) (moderate, absolute `ignore` pattern bypass when paths contain braces, `<=14.0.5`). Reached via `test-exclude`, `@jest/reporters`, `jest-config`, `jest-runtime`, `@nestjs-modules/mailer`, and `@ngx-env/builder`. `14.0.9` is patched; verified by `npm run build` and `npm run test`. |
| `joi: ^18.3.1` | Clears [GHSA-4528-x5fx-h6hg](https://github.com/advisories/GHSA-4528-x5fx-h6hg) (high, quadratic-time `string().email({ multiple: true })` DoS) affecting `17.1.1–17.13.8` and `18.0.0–18.3.0`. The direct `joi` spec is `^18.3.1`. `@docusaurus/types` / `@docusaurus/utils-validation` now declare `^17.9.2` and resolve to the patched `17.13.9` on their own, so this is no longer security-required, but removing it downgrades those consumers to a nested 17.x copy, so it is retained. Verified by the docs build. |
| `minimatch: ^11.0.13` | Clears [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) (moderate, globparts-amplification DoS, `<11.0.1`), plus the newly surfaced [GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw) (high, quadratic compile time for long wildcard patterns, `>=11.0.0 <=11.0.6`), [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) (moderate, `minimatch.escape()` mismatch, `>=7.4.0 <=11.0.7`), and [GHSA-hqmv-qgp3-jx75](https://github.com/advisories/GHSA-hqmv-qgp3-jx75) (moderate, global pattern cache memory exhaustion, `>=11.0.3 <=11.0.7`). `11.0.13` is patched. Compatibility note: minimatch 11 exposes its ESM entry with named exports only, while `@eslint/eslintrc`'s ESM entry does `import minimatch from "minimatch"`. `eslint.config.mjs` therefore loads `@eslint/eslintrc` through `createRequire` (its CommonJS entry), which keeps `FlatCompat` working with minimatch 11. Verified by build, lint tooling, and tests. |
| `postcss-selector-parser: ^7.1.6` | Clears [GHSA-rj75-hqrm-r3gf](https://github.com/advisories/GHSA-rj75-hqrm-r3gf) (moderate, quadratic-complexity flat selector parsing, `< 7.1.6`). Reached via the `cssnano@6.1.2` chain under `@docusaurus/bundler` and `@nx/webpack`. Removing it introduces downgraded nested `6.1.6` copies, so it is retained. Verified by the docs production build. |
| `qs: ^6.17.1` | Clears [GHSA-6pq8-jhm2-2vcw](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw) (moderate, `qs.stringify` with `arrayFormat: 'comma'` and a non-callable `toString` → uncaught TypeError / DoS, `6.7.0–6.16.0`). Reached via `body-parser`, `express`, `union`, and `@cypress/request`. Without the override, `webpack-dev-server`'s nested `express` resolves `qs 6.16.2` (patched), so this is no longer security-required, but removing it downgrades that nested copy, so it is retained. |
| `serialize-javascript: ^7.1.4` | Clears [GHSA-m5mm-p8h7-m29v](https://github.com/advisories/GHSA-m5mm-p8h7-m29v) (low, XSS via unescaped `</script>` at the end of a serialized function body, `< 7.1.3`), and keeps the two earlier high advisories cleared ([GHSA-5c6j-r48x-rmvq](https://github.com/advisories/GHSA-5c6j-r48x-rmvq), [GHSA-qj8w-gfj5-8c6v](https://github.com/advisories/GHSA-qj8w-gfj5-8c6v)). Reached via Docusaurus `copy-webpack-plugin@11` / `css-minimizer-webpack-plugin@5` and `@nx/webpack`, which still resolve to `6.0.2` without the override. |
| `terser: ^5.51.4` | Clears [GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44) (moderate, input sourcemap `sourcesContent` leaks, `>=5.0.0 <5.51.3`). Reached via `terser-webpack-plugin`, `html-minifier-terser` (both root and nested under `html-webpack-plugin`), and `minimizer-webpack-plugin`. `5.51.4` is patched; verified by the docs build. |
| `tinypool: ^2.1.2` | Clears [GHSA-5gmw-xhrv-c9v3](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3) (critical, prototype-pollution gadget in worker options → RCE, `<= 2.1.0`) and [GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr) (critical, prototype-pollution gadget in `run()` options → RCE, `< 2.1.2`). Fixed in 2.1.2; the tree resolves 2.2.0. `@docusaurus/core@3.10.2` pins `tinypool ^1.0.2`, but Docusaurus loads tinypool through a dynamic `import()`, so the ESM-only v2 works; without the override it downgrades to `tinypool@1.1.1` (vulnerable). Verified by the docs SSG build. |
| `uuid: ^11.1.1` | Clears [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) (moderate, `<= 11.1.1`), reached via `sockjs` → `webpack-dev-server`. `sockjs` still declares `uuid ^8.3.2`, whose line has no fix; without the override it downgrades to `uuid@8.3.2` (vulnerable). After `webpack-dev-server` is upgraded to 6.x, `sockjs` is no longer installed, but the pin is retained as a guard if it is reintroduced. |
| `webpack-dev-server: ^6.2.1` | Clears the `webpack-dev-server` npm audit finding (high, range `3.11.0–5.2.7`). Reached via `@docusaurus/core` and `@nx/webpack`. `6.2.1` uses patched `http-proxy-middleware ^4.2.2` and `ws ^8.23.1` and no longer pulls `sockjs`, so it also removes the nested `sockjs`/`websocket-driver` and `http-proxy-middleware@2.0.10` chains. Verified by `npm run build`. |
| `websocket-driver: ^0.8.3` | Clears the eight `websocket-driver` advisories affecting `<0.8.0`, `<0.8.1`, `<0.8.2`, and `<0.8.3` (one critical and the rest high): [GHSA-c4gv-fww2-jp3r](https://github.com/advisories/GHSA-c4gv-fww2-jp3r), [GHSA-v36f-rjg3-3v46](https://github.com/advisories/GHSA-v36f-rjg3-3v46), [GHSA-9g4r-f5gq-qjrr](https://github.com/advisories/GHSA-9g4r-f5gq-qjrr), [GHSA-7487-9gcw-9w8w](https://github.com/advisories/GHSA-7487-9gcw-9w8w), [GHSA-v674-7268-hvqh](https://github.com/advisories/GHSA-v674-7268-hvqh), [GHSA-j7r2-xppq-m353](https://github.com/advisories/GHSA-j7r2-xppq-m353), [GHSA-mxfr-rg9v-vp3c](https://github.com/advisories/GHSA-mxfr-rg9v-vp3c), and [GHSA-pgmr-8h6h-x8vv](https://github.com/advisories/GHSA-pgmr-8h6h-x8vv). Reached via `sockjs` (`^0.7.4`) and `faye-websocket` (`>=0.5.1`). After the `webpack-dev-server` upgrade, `sockjs` is absent, so the pin is retained as a guard rather than an active install. |
| `ws: ^8.23.2` | Clears [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) (high, memory-exhaustion DoS via unbounded automatic pong responses) affecting `7.0.0–7.5.13` and `8.0.0–8.22.2`. Reached via `jest-environment-jsdom` / `jsdom`, `webpack-dev-server`, `webpack-bundle-analyzer`, and `chrome-remote-interface`. `8.23.2` is patched and satisfies `webpack-dev-server@6.2.1`'s `ws ^8.23.1` requirement; verified by `npm run build` and `npm run test`. |

### Compatibility-driven overrides

These reconcile peer-dependency ranges of third-party packages that have not caught up with the NestJS 12 / Angular 22 versions used here. Removing any of them makes `npm install` fail to resolve (or silently installs duplicate older NestJS/Angular copies), not because of a vulnerability.

| Override | Reason |
| --- | --- |
| `@nx/nest → @nestjs/common`/`@nestjs/core >=10.0.0 <13.0.0` | `@nx/nest@24.0.6` still declares peers `>=10.0.0 <12.0.0`; widened to accept NestJS 12. Remove when `@nx/nest` accepts NestJS 12. |
| `ng-recaptcha → @angular/core $@angular/core` | `ng-recaptcha@13.2.1` declares only `^17.0.0`; `$@angular/core` references the root's Angular version. Remove when ng-recaptcha supports Angular 22. |
| `@oxc-parser/binding-wasm32-wasi → @emnapi/core`/`@emnapi/runtime 2.0.0-beta.3` | `@oxc-parser/binding-wasm32-wasi@0.158.0` (optional dependency of `@angular/build@22.3.1`) pins `@emnapi/core` and `@emnapi/runtime` to `2.0.0-alpha.6`, while its nested `@napi-rs/wasm-runtime@1.2.7` only accepts `^1.7.1 || 2.0.0-beta.2 || 2.0.0-beta.3`. This override selects the newest accepted release (`2.0.0-beta.3`), eliminating the ERESOLVE warnings. Verified by `npm install` and a `parseSync` smoke test of the binding. |

### Overrides removed in this update

These overrides were dropped because the parent package now resolves to a patched version on its own **and** removing the override caused no version change (no downgrade). Verified with `npm audit`.

| Removed override | Why it was safe to drop |
| --- | --- |
| `@prisma/config → deepmerge-ts: 8.0.2` | `@prisma/config@7.10.1` now pins the patched `deepmerge-ts 8.0.2` itself. |
| `@prisma/adapter-mariadb → mariadb: 3.5.4` | `@prisma/adapter-mariadb@7.10.1` now pins the patched `mariadb 3.5.4` itself. |
| `axios: ^1.21.0` | Root `axios` remains a direct devDependency `^1.22.0`, and `@nestjs/axios` declares a compatible range; both resolve to the patched `1.22.0` without the override. |
| `follow-redirects: ^1.16.2` | `axios` (`^1.16.2`) and `http-proxy` (`^1.0.0`) resolve to the patched `1.16.3` on their own. |
| `systeminformation: ^5.33.19` | `cypress` declares `^5.33.16` and resolves to the patched `5.33.34` on its own. |
| `vite: ^8.3.5` | `@angular/build@22.3.1` pins `vite 8.3.8` exactly, which is patched. |

Note: the `effect`, `fast-xml-parser`, `glob`, and `minimatch` pins were updated or added in this revision. The resulting `npm audit` run reports only the accepted `quill` advisory.
