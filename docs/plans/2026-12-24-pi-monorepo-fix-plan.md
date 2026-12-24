# Implementation Plan

**Goal:** Remove duplicate Web Tools and SuperGrok behavior and make each CLI and Roam plugin installable outside the monorepo.

**Inputs:** Julian's acceptance review of `33d9d77`, the standalone Chord failure, and `docs/plans/2026-12-24-pi-monorepo-plan.md`. The behavioral reference is the original `pi-myroam` commit `83c335b9375d6eb0bd17b9d187e990fab93c5549` in this Git history.

**Assumptions:**

- Continue on `refactor/pi-monorepo` in `F:/workspace/my/pi-myagent`. Check for concurrent changes before starting. Do not reset the branch or edit `../pi-myroam`.
- Preserve root source loading without a build. A portable install uses one generated folder, not a raw source subfolder. The host supplies its normal APIs. Do not publish packages or change live sources.
- Exclude pre-existing Usage Bar styling, plugin naming warnings, SDK upgrades and changes to the CLI enabled list. Include Usage Bar in portability tests.

**Architecture:** Keep one source for each domain rule in `packages/`. Host adapters map schemas, settings, credential access, storage, errors and presentation. A build copies each plugin and its required source dependencies into an isolated folder under `dist/`; neither host needs the checkout at runtime.

**Tech Stack:** Bun, TypeScript, Node 26.15.1, Oxfmt, Oxlint, Pi CLI resource loader and Pi Roam test server.

---

## File Map

- Modify `AGENTS.md`, `README.md`, `roam/README.md`, `cli/web-tools/README.md` and `package.json`: baseline, behavior, build and installation commands.
- Modify `cli/web-tools/src/index.ts`, `roam/web-tools/{tools,server}.ts` and `packages/web-tools/src/deepseek.ts`. Move shared logic from `roam/web-tools/{output,call}.ts` to `packages/web-tools/src/{output,call}.ts`. Put common batch execution in `packages/web-tools/src/search.ts`.
- Modify `cli/xai-supergrok/src/{index,models-cache}.ts`, `roam/xai-supergrok/{server,models-cache}.ts` and `packages/xai-supergrok/src/{catalog,grok-auth}.ts`.
- Create `scripts/build.ts`, `test/standalone.test.ts`, `test/standalone-roam.test.ts` and `tsconfig.build.json`. Keep build output ignored. Use existing package and host test folders for domain cases.

## Seams

- **Search and fetch:** CLI `web_search` and `web_fetch` and Roam `search` and `fetch` must produce equivalent domain results for equivalent inputs.
- **SuperGrok:** cache import, device-code display and polling must use consistent model and timing rules.
- **Portable artifact:** each generated package resolves all its internal files without any other package folder. The actual host must accept it.

## Tasks

Run the TDD skill one case at a time. For every task below, run the specified command before and after the minimal change. Record the failing assertion and the green result. For behavior-preserving extractions, test the new shared public API first and retain passing host characterization tests. Do not manufacture a failure by breaking working code.

### 1. Align Web Tools input and outputs with Roam

**Seam:** Search and fetch. **Outcome:** The CLI accepts Roam options without breaking existing calls.

- [ ] Inspect `git show 83c335b:web-tools/tools.ts` and `git show 83c335b:web-tools/server.ts`. In `cli/web-tools/tests/tools.test.ts`, send `queries` with `count`, `need_content`, `ori_question` and `localization` through the registered tool. Check the upstream request and actual result fields. Red: the CLI rejects additional fields. Run `bun test ./cli/web-tools/tests/`.
- [ ] In `cli/web-tools/src/index.ts`, extend the declared input and output schemas. Use `parseSearchQueries`, `parseSearchOptions` and `parseFetchUrl` from the shared client. Retain rejection of unrelated keys and CLI-specific tool names. Check omitted options, counts 1 and 50, invalid 0 and 51, Unicode lengths and prohibited URL credentials. Preserve defaults of 10 results and no content request.
- [ ] Add matching tests to `roam/web-tools/test/harness.test.ts` as needed. Compare content, rerank score, site name, icon and authority when returned. Keep documented host envelopes distinct. Run `bun run test:roam` and the CLI command above. Do not loosen existing error or privacy assertions.

### 2. Share result processing and request lifetime

**Seam:** Search and fetch. **Outcome:** Both hosts use the same validation, query scheduling, ranking, truncation and cancellation rules.

- [ ] Port one case at a time from `roam/web-tools/test/{output,call}.test.ts` to `packages/web-tools/tests/{output,call,search}.test.ts`. Red: the corresponding shared function is unavailable. Run `bun test ./packages/web-tools/tests/` for each case.
- [ ] Extract Roam's `mergeSources`, output bounds, render helpers and `startCall`. Remove duplicate algorithms and limits in CLI. Preserve the original Roam treatment of repeated queries, rank interleaving, duplicate URLs, requested result count, truncation notices, UTF-8 boundaries, line limits and untrusted-content notices. Keep `node:buffer` and server-only helpers out of web facets.
- [ ] Extract the common request batch from `roam/web-tools/server.ts` after host authorization. Reuse it in CLI. Test cancellation, deadline, sibling request failure and sanitized errors with the existing test harnesses. Never forward a saved provider key to an untrusted endpoint. Run `bun test ./cli/web-tools/tests/`, `bun run test:roam` and `bun run test:roam:page`. Keep adapter coverage even when moving pure tests.

### 3. Share SuperGrok cache decoding and device timing

**Seam:** SuperGrok. **Outcome:** One decoder and one set of timing defaults serve both adapters.

- [ ] In `packages/xai-supergrok/tests/catalog.test.ts`, test `catalogFromCacheModelsMap` with bare and wrapped entries, duplicate IDs and malformed input. Red: missing shared decoder. Run `bun test ./packages/xai-supergrok/tests/`. Move the function from `83c335b:xai-supergrok/models-cache.ts` to shared `catalog.ts`. Keep CLI disk writes and Roam store behavior separate.
- [ ] In `packages/xai-supergrok/tests/grok-auth.test.ts`, test the new shared device timing resolver for missing, positive and invalid seconds. Use `83c335b:xai-supergrok/server.ts` as the reference. Default interval is 5 seconds and expiry is 5 minutes. Keep the 1-second polling minimum, slow-down increment and safety margin in polling, not in display text. Red: missing resolver. Run the same shared command, implement in `grok-auth.ts`, then use it for both prompts and polling.
- [ ] Run `bun test ./cli/xai-supergrok/tests/` and `bun run test:roam`. Verify unchanged sign-in, refresh, fallback pricing and catalog behavior. Do not use real accounts. Document Roam precedence for both features in `AGENTS.md` without making the old checkout a build dependency.

### 4. Build one self-contained source folder per plugin

**Seam:** Portable artifact. **Outcome:** `bun run build:cli`, `bun run build:roam` and `bun run build` generate `dist/cli/<folder>` and `dist/roam/<folder>`.

- [ ] In `test/standalone.test.ts`, build Web Tools and copy only its output into a fresh OS temporary folder outside the checkout. Red: missing build entry or unresolved shared source. Run `bun test ./test/standalone.test.ts`. Add cases for SuperGrok and Usage Bar on both hosts, then cover all nine CLI and seven Roam directories.
- [ ] Implement `scripts/build.ts` with host selection and deterministic output. Discover CLI folders by their `package.json` and Roam folders by `plugin.json`, not by the CLI enabled list. Preserve the root manifest and the original eight enabled CLI entries. Never treat `roam/docs` as a plugin.
- [ ] Copy only runtime source, CSS, assets, metadata, themes, prompt rules and package documentation. Exclude dependencies, tests, local settings, caches, secrets and Git files. Preserve CLI `pi` fields and include emitted shared files in the CLI package file list. Generate a private ESM `package.json` for each Roam artifact using its manifest version, Roam peer and development SDK declarations and only its own contract exports. Keep original `plugin.json`, facet names and plugin identities. Do not bundle host packages.
- [ ] Resolve relative imports and re-exports, including type-only edges, from the original file. Use installed TypeScript syntax and resolution APIs rather than global text replacements. Copy the required transitive shared files under the artifact's `shared/` preserving package-relative structure. Rewrite affected references relative to the emitted files. Preserve local asset paths. Reject unresolved internal edges, out-of-scope sources, escaping links and path traversal. Do not rely on workspace symlinks or relax Chord restrictions.
- [ ] Stage output before replacing only previously generated files. Fail clearly on unknown user files. Test rebuilding twice, a stale generated file and invalid references. Do not remove unrelated output. Add `scripts/` and new root tests to type checks via `tsconfig.build.json`; keep generated trees out of lint and format scans.

### 5. Prove isolated loading with real hosts

**Seam:** Portable artifact. **Outcome:** A source-tree test cannot substitute for a standalone test.

- [ ] In `cli/web-tools/tests/package.test.ts` remove the duplicate path case at lines 86-87. Keep root and source-folder tests. In `test/standalone.test.ts` reuse the real `DefaultResourceLoader` pattern to load each isolated CLI output. Verify actual registrations for shared consumers, including `web_search`, `web_fetch` and SuperGrok, and theme resources. Red: a raw copied Web Tools folder cannot resolve `../../../packages/`. Green: the built copy loads without errors. Run `bun test ./test/standalone.test.ts`.
- [ ] In `test/standalone-roam.test.ts`, use the `testServer` pattern from `roam/web-tools/test/harness.test.ts` with one isolated artifact as the plugin repository. Do not copy the root manifest, siblings or a separate `packages/` tree. Check that the expected identity is chosen and exercise shared-code consumers through the harness. Test each of the seven outputs separately. Run `node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 test/standalone-roam.test.ts` first against a raw detached shared consumer to reproduce the failure, then against built output. Preserve the existing full-root test.
- [ ] Run `node_modules/.bin/pi-roam plugin check <isolated-folder>` for every Roam artifact from the test runner. Require no errors or new warnings. Run the tests from the checkout but resolve plugin files only inside the isolated folder. No copied `node_modules`, parent workspace or manual source symlinks. Verify all relative imports stay inside that folder.
- [ ] Add `test:standalone` to build and run both suites. Include it in `bun run test`. Document full-root development and single-folder installation, e.g. `pi-roam plugin install ./dist/roam/web-tools` and `pi install ./dist/cli/web-tools`. These are instructions for users, not commands to run on the live Pi.

## Final Validation

- Run `bun install --frozen-lockfile`, `bun run build:cli`, `bun run build:roam`, `bun run build`, `bun run check`, `bun run test`, `git diff --check` and `git status -sb`. Repeat the frozen install, build, checks and tests in a fresh local clone of the committed branch. Require zero failures. Verify no `dist/` files are tracked.
- Baseline: 212 CLI, 21 shared, 137 Roam and 19 page tests. Account for moved or consolidated cases rather than enforcing a raw count. Report each isolated package result, command failures and warnings. Keep the existing six Roam warnings distinct from regressions.
- Make focused local commits. Report commit IDs, verification evidence, outstanding decisions and paths to artifacts. No push, merge to main or live installation.

## Failure Behavior and Risks

- If a loader requires an external path, fail the portability gate. Do not substitute an in-tree load or a test-only alias. If the installed SDK cannot support the planned output, report the exact error before changing the distribution design.
- Continue independent tasks if one is blocked. Do not discard concurrent work. Leave previously working artifacts intact on build failure.

## Privacy and Rollout

- Use isolated temporary test directories. Never log tokens, import production secrets, change registered sources, apply plugins or restart Pi. Do not register two copies of the same plugin identity.

**Open Questions:** None for local fixes. Deployment remains a separate approval.
