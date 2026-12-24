# Implementation Plan

**Goal:** Maintain one implementation of common Pi CLI and Pi Roam behavior in `pi-myagent`, with one Bun lockfile, Oxfmt and Oxlint.

**Inputs:** Julian's migration request, `F:/workspace/my/pi-myagent` at `9266342`, `F:/workspace/my/pi-myroam` at `83c335b`, and Pi Roam 1.11.0 `docs/plugins.md` §1.

**Assumptions:**

- Keep the existing Git URL, CLI package names, enabled extension list and `myroam.*` identities. Do not enable `system-prompts` by moving it.
- Work locally. Keep the original Roam checkout and the running Pi unchanged. Exclude `pi-x-ide`, `pi-toolset` and the separate CLI NewAPI repository.

**Architecture:** The root manifest directs Pi to `cli/` and Chord to `roam/`. Both adapters import host-independent TypeScript from `packages/` inside the repository. Keep registrations, credentials, storage, UI and lifecycle in each host.

**Tech Stack:** Bun workspaces, Node 26.15.1, TypeScript, Oxfmt, Oxlint, Bun Test and Node Test.

---

## File Map

- Modify `package.json`, `bun.lock`, `mise.toml`, `AGENTS.md`, `README.md` and `.mise/tasks/`: root commands, installation and development rules.
- Replace `.prettierrc.json`, `.prettierignore` and `eslint.config.mjs` with `.oxfmtrc.json` and `.oxlintrc.json`.
- Move the nine current `packages/*` folders to `cli/*`. Keep their manifests, resources and `tests/`.
- Import `../pi-myroam` at `roam/`. Keep seven plugin directories with `plugin.json`, facets and `test/`. Preserve UI guidance in `roam/AGENTS.md` and plans in `roam/docs/`.
- Create `tsconfig.cli.json`, `tsconfig.roam.json` and `tsconfig.packages.json`. Use `tsconfig.json` for compatible common options only.
- Create `packages/{xai-supergrok,web-tools,usage-bar}/{package.json,src/,tests/}` as each shared API gets a consumer.

## Seams

- **Tool commands:** clean install, formatting, lint and type checks from the root.
- **CLI loader:** the root and individual extension folders load the same tools as before.
- **Roam loader:** all seven manifests and their facets load without production settings.
- **Catalog, Web and Usage:** shared functions return consistent domain data. Each host keeps its public output and error handling.

## Tasks

### 1. Establish the baseline and switch tools

**Seam:** Tool commands. **Outcome:** One formatter and one linter cover all tracked source.

- [ ] Read both `AGENTS.md` files and the TDD skill. Run `git status -sb`, `git -C ../pi-myroam status -sb` and `git -C ../pi-myroam rev-parse HEAD`. Check for other work. Use `git switch -c refactor/pi-monorepo` from the plan commit. Do not reset anyone's branch.
- [ ] Record results for `bun run check`, `bun test ./packages/` and `(cd ../pi-myroam && mise run check && mise run test && mise run test:page)`. Record pre-existing failures separately. Use the same Node version for both suites.
- [ ] Red: run `bun run lint:ox` before adding the script. Expect a missing command. Green: install current stable Oxfmt and Oxlint with Bun. Use `lint:ox` as the migration check, then make `lint` the only final name. Use `oxlint .` and `oxlint --fix .`. Compare active ESLint rules before removing direct ESLint and Prettier dependencies and configs.
- [ ] Start from `../pi-myroam/.oxfmtrc.json` (tabs, width 3, line width 120). Exclude `.worktrees`, dependencies, build output, coverage and lockfiles. Map `format` to `oxfmt --write .` and `format:check` to `oxfmt --check .`. Run `bun run lint:ox` before renaming. Run `bun run format:check` before and after `bun run format`. Require `bun run check` to pass. Isolate mechanical formatting from logic in Git.

### 2. Move the CLI without changing discovery

**Seam:** CLI loader. **Outcome:** All nine folders move; only the original eight root extensions load.

- [ ] Red: extend `packages/web-tools/tests/package.test.ts` to load the intended `cli/web-tools` path via the real loader. Run `bun test ./packages/web-tools/tests/package.test.ts`; expect missing discovery. Repeat with `bun test ./cli/web-tools/tests/package.test.ts` after the move. Keep the existing root and package checks.
- [ ] Green: `git mv packages cli`. Update root `pi.extensions`, `pi.themes`, `pi.prompts`, workspace globs (`cli/*`, `packages/*`), tracked path references and `tsconfig.cli.json`. Preserve the existing NodeNext semantics of the CLI packages. Check `git grep -n 'packages/' -- cli` for stale references.
- [ ] Add `test:cli` (`bun test ./cli/`) and `check:cli` (`tsc -p tsconfig.cli.json --noEmit`). Run `bun install`, `bun run check:cli` and `bun run test:cli`. Expect the same enabled tools and no new failures.

### 3. Import Roam history and verify discovery

**Seam:** Roam loader. **Outcome:** The root is the only Roam source needed in the new checkout.

- [ ] Red: run `../pi-myroam/node_modules/.bin/pi-roam plugin check .` from the target. Expect missing Roam metadata. Record the source warnings as the comparison set. After import and before wiring the manifest, add the root discovery test specified in Final Validation. Run it using the source Node test command from the target with the new test path and installed SDK. Expect the root not to serve the plugins.
- [ ] From a clean committed tree, inspect the source history for sensitive material before import. Run `git subtree add --prefix=roam ../pi-myroam 83c335b9375d6eb0bd17b9d187e990fab93c5549` without squash if the source is unchanged. If subtree is unavailable, fetch that local main without tags, verify the SHA, then use `git merge -s ours --no-commit --allow-unrelated-histories FETCH_HEAD` followed by `git read-tree --prefix=roam/ -u FETCH_HEAD` and commit. Verify `git merge-base --is-ancestor 83c335b HEAD`. Do not import untracked files.
- [ ] Green: merge `roam/package.json` into the root. Set `type: module`, `chord.plugins: ["roam/*"]`, and the Roam SDK as peer and dev dependency, not runtime dependency. Keep the four public export keys and prefix their target paths with `./roam/`. Keep the existing SDK versions unless validation proves an incompatibility. Pin Node in `mise.toml`. Use Bun for installation. Consolidate the imported lockfile, duplicate tooling, tasks and manifest into the root; do not keep a nested installation.
- [ ] Extend `@earendil-works/pi-roam/tsconfig.plugin.json` in `tsconfig.roam.json`. Include `roam/**/*.ts` and `roam/**/*.tsx`, including `ext-theme`. In `roam/ext-prompts/test/harness.test.ts`, replace the old relative `node_modules` path with resolution from the installed SDK. Preserve sibling imports in `roam/usage-bar/test/access.test.ts`.
- [ ] Add `check:roam` (`tsc -p tsconfig.roam.json && pi-roam plugin check .`). Port the exact Node commands from `../pi-myroam/.mise/tasks/test` and `test-page` to `test:roam` and `test:roam:page`. Use quoted `roam/*/test/*.test.ts` and `roam/*/test/*.test.tsx` respectively. Retain the separate register and page imports and timeouts.
- [ ] Run `bun install`, `bun run check:roam`, `bun run test:roam`, `bun run test:roam:page` and `bun run test:cli`. Expect seven identities, no new warnings or failures. Do not treat a zero exit with no discovered plugins or tests as success.

### 4. Share SuperGrok catalog and pricing first

**Seam:** Catalog. **Outcome:** Both hosts resolve the same model metadata from one source.

- [ ] Red: move one known-model case from `cli/xai-supergrok/tests/catalog.test.ts` to `packages/xai-supergrok/tests/catalog.test.ts`. Import `../src/catalog.ts`. Run `bun test ./packages/xai-supergrok/tests/`; expect missing shared module. Repeat the same command after implementation.
- [ ] Green: move the common parser and price table to `packages/xai-supergrok/src/catalog.ts` and `pricing.ts`. Use explicit `.ts` paths, `allowImportingTsExtensions` and `noEmit`. Use private ESM manifests named `@myagent/core-<feature>`. Start with repository-relative imports to avoid requiring workspace symlinks at runtime. Keep host imports out of shared code.
- [ ] Compare `cli/xai-supergrok/src/` with `roam/xai-supergrok/`. Redirect both consumers and remove duplicate definitions. Repeat red/green for fallback pricing and identical OAuth request construction in `packages/xai-supergrok/tests/grok-auth.test.ts` and `src/grok-auth.ts`. Keep sign-in prompts, callbacks and cache paths local. Do not merge divergent cache policies.
- [ ] Add `test:packages` (`bun test ./packages/`) and `check:packages` (`tsc -p tsconfig.packages.json --noEmit`). Run both and the loader checks below before extracting another feature.

### 5. Share DeepSeek request and response handling

**Seam:** Web. **Outcome:** Both adapters use one protocol implementation.

- [ ] Red: port one existing fetch response case from `roam/web-tools/test/deepseek.test.ts` to `packages/web-tools/tests/deepseek.test.ts`. Run `bun test ./packages/web-tools/tests/`; expect a missing `../src/deepseek.ts`. Repeat after each change.
- [ ] Green: extract `fetchWebPage` from `cli/web-tools/src/deepseek.ts` and `roam/web-tools/deepseek.ts` into `packages/web-tools/src/deepseek.ts`. Repeat one case at a time for URL checks, search, malformed responses and cancellation. Preserve CLI single-query behavior and Roam multi-query options. Keep vault access and tool names in the adapters.
- [ ] Run `bun test ./cli/web-tools/tests/` and `bun run test:roam`. Expect both original tool contracts to pass without network credentials.

### 6. Share quota parsing without merging host policies

**Seam:** Usage. **Outcome:** Both hosts use one decoder for each overlapping channel.

- [ ] Red: take the present-period, omitted-percent case from `roam/usage-bar/test/channels.test.ts` into `packages/usage-bar/tests/grok.test.ts`. Run `bun test ./packages/usage-bar/tests/` before and after adding `packages/usage-bar/src/channels/grok.ts`. Expect missing decoder first, then a real zero rather than missing data.
- [ ] Green: reuse the common wire fields from `cli/usage-bar/src/grok-usage.ts` and `roam/usage-bar/channels/grok.ts`. Preserve legacy monthly and prepaid data. Map decoded values to each host's existing view. Keep different headers, polling, permissions and retry behavior separate.
- [ ] Repeat one failing case at a time for `packages/usage-bar/tests/{codex,opencode-go}.test.ts` and `src/channels/{codex,opencode-go}.ts` in that package. Compare `cli/usage-bar/src/channels/{codex,opencode-go}.ts` with `roam/usage-bar/channels/{codex,go}.ts`. Do not add DeepSeek quota support to CLI. Run `bun test ./cli/usage-bar/tests/`, `bun run test:roam` and `bun run test:roam:page`.

## Final Validation

- Wire `typecheck` to all three TypeScript projects, `test` to all four suites, and `check` to type checks, Oxlint, Oxfmt check and Roam plugin check. Avoid duplicate runs. Update root instructions, `README.md` and `roam/README.md` for both loaders, package paths and commands.
- Run `bun install --frozen-lockfile`, `bun run check`, `bun run test`, `git diff --check` and `git status -sb`. Report suite counts, warnings and baseline differences. Commit each working slice locally. Do not push.
- In a fresh local clone of the committed branch, repeat the frozen install and checks. For CLI, exercise `DefaultResourceLoader` against both the clone root and individual extension paths. For Roam, use the Task 3 root discovery case in `roam/web-tools/test/harness.test.ts` using `testServer` with the repository root, not only the individual plugin. Run `bun run test:roam` after manifest wiring. Verify all seven plugin names and exercise a shared-code consumer. A manifest check alone does not prove bundling.

## Failure Behavior and Risks

- If the loader rejects shared paths or a standalone installation needs files outside its package, stop that extraction and report the failing scenario. Do not silently drop installation support or copy business logic back into both hosts.
- If the source changed, a baseline fails, or an SDK upgrade appears necessary, isolate the issue. Continue independent tasks. Do not weaken checks or change the deployment to force a pass.

## Privacy and Rollout

- Keep credentials, vault contents, runtime data and machine settings out of Git and test logs. Use existing isolated test harnesses. Never register both sources together: duplicate manifest names are refused.
- Request approval before changing the live source, applying plugins, restarting Pi, publishing, or retiring the old checkout. After approval, switch only the old `pi-myroam` source to the new root. Verify provider accounts, settings, usage and tools. Revert the source selection if any check fails. Leave the IDE source unchanged.

**Open Questions:** None for local implementation. Live cutover needs separate approval.
