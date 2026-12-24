# Implementation Plan

**Goal:** Run personal Pi CLI and Pi Roam extensions directly from one checkout, with no build or standalone distribution step.

**Inputs:** Julian's personal-use decision, `785c580` on `refactor/pi-monorepo`, and original Pi Roam commit `83c335b` for Web Tools and SuperGrok behavior.

**Assumptions:**

- This plan supersedes `docs/plans/2026-12-24-pi-monorepo-fix-plan.md`. Cancel its tasks 4 and 5 and all standalone build, artifact and installation gates. Retain both hosts' root loader tests.
- Work in `F:/workspace/my/pi-myagent`. The whole checkout is the supported installation unit. Users can enable individual plugins without distributing their folders.
- Keep the eight enabled CLI entries, nine CLI package directories and seven Roam identities. Keep `system-prompts` out of the enabled list. Do not change the running Pi.

**Architecture:** The root `package.json` selects `cli/` through `pi` and `roam/` through `chord.plugins`. Both hosts import TypeScript directly from `shared/<feature>/` by relative paths inside the repository. Only the adapters know about host APIs, UI, credentials, storage and lifecycle.

**Tech Stack:** Bun, Node 26.15.1, TypeScript, Oxlint, Oxfmt, Bun Test, Node Test and both real host loaders.

---

## File Map

- Move `packages/{web-tools,xai-supergrok,usage-bar}/src/*` to `shared/<feature>/` and each sibling `tests/` to `shared/<feature>/tests/`. Preserve `usage-bar/channels/`. Retire only the three private core manifests after checking their contents.
- Modify `package.json`, `bun.lock`, `tsconfig.json`, `tsconfig.cli.json` and `tsconfig.roam.json` as needed. Fold `tsconfig.packages.json` coverage into the root project.
- Update direct consumers under `cli/{web-tools,xai-supergrok,usage-bar}/src/` and `roam/{web-tools,xai-supergrok,usage-bar}/`, including tests. Preserve host manifests, resource files and public Roam contracts.
- Test loaders in `cli/web-tools/tests/package.test.ts`, `test/roam-repository.ts` and `roam/web-tools/test/harness.test.ts`.
- Update `AGENTS.md`, `README.md`, `roam/README.md` and `cli/web-tools/README.md`. Keep previous plans as history.

## Seams

- **Web Tools:** equivalent CLI and Roam inputs produce the same DeepSeek request and bounded domain output.
- **SuperGrok:** cache decoding and device-code timing agree across hosts.
- **Source loading:** the unbuilt checkout serves both hosts without linked core packages or generated files.

## Tasks

### 1. Reconcile work in progress and verify Web Tools

**Seam:** Web Tools. **Outcome:** Keep completed fixes; do not recreate them.

- [ ] Read `AGENTS.md`, `roam/AGENTS.md` and the TDD skill. Run `git status -sb`, `git log --oneline -8` and `git diff --stat 785c580`. Coordinate with any active implementer before editing. Stop standalone work. Do not reset, undo another person's work or remove unrelated untracked files. If standalone changes landed later, identify those exact changes before retiring only their build-specific wiring.
- [ ] `785c580` already aligned options and extracted call, search and output logic. Compare with `git show 83c335b:web-tools/server.ts` and `git show 83c335b:web-tools/output.ts`. Run `bun test ./cli/web-tools/tests/ ./packages/web-tools/tests/` and `bun run test:roam`. Expect existing cases to pass. Record the baseline before moving files.
- [ ] Verify `count`, `need_content`, `ori_question`, `localization`, rank order, URL deduplication, output limits, cancellation and safe errors. For a gap, add one failing public tool case to `cli/web-tools/tests/tools.test.ts` or `roam/web-tools/test/harness.test.ts`. Repeat the same command before and after the minimum correction. Keep host-specific authorization separate. Do not alter behavior just to produce a red test.

### 2. Finish SuperGrok sharing before moving folders

**Seam:** SuperGrok. **Outcome:** Each domain rule has one implementation.

- [ ] Check later commits first. If already implemented, verify instead of duplicating. Otherwise, in `packages/xai-supergrok/tests/catalog.test.ts`, call the shared `catalogFromCacheModelsMap` with bare entries, wrapped entries, duplicate IDs and malformed records. Run `bun test ./packages/xai-supergrok/tests/catalog.test.ts`. Expect a missing shared decoder. Move the original Roam decoder to `packages/xai-supergrok/src/catalog.ts`; use it from both `cli/xai-supergrok/src/models-cache.ts` and `roam/xai-supergrok/models-cache.ts`. Rerun for green. Keep cache persistence separate.
- [ ] In `packages/xai-supergrok/tests/grok-auth.test.ts`, cover one shared timing resolver for positive seconds and invalid or absent values. Run `bun test ./packages/xai-supergrok/tests/grok-auth.test.ts` before and after introducing the resolver in `packages/xai-supergrok/src/grok-auth.ts`. Expect a missing resolver first. Use the original Roam defaults: 5 seconds between requests and 5 minutes until expiry. Keep the 1-second minimum and backoff specific to polling. Use the resolver in `cli/xai-supergrok/src/index.ts` and `roam/xai-supergrok/server.ts`.
- [ ] Run `bun test ./cli/xai-supergrok/tests/` and `bun run test:roam`. Require passing login, refresh, model and price tests without a real sign-in.

### 3. Load shared source directly

**Seam:** Source loading. **Outcome:** One source tree, no shared package installation or build step.

- [ ] Start with Web Tools. Update the Roam repository test mirror in `test/roam-repository.ts` and the full-root case in `roam/web-tools/test/harness.test.ts` to use `shared/` instead of `packages/`. Run `bun run test:roam`. Expect missing shared files before the move. Keep the full-root test on the actual root manifest, not a replacement plugin list.
- [ ] Move the three feature trees as specified above in one coherent path change. Fix test imports from `../src/` to `../`. For example, use `../../../shared/web-tools/deepseek.ts` from `cli/web-tools/src/index.ts` and `../../shared/web-tools/deepseek.ts` from `roam/web-tools/server.ts`. Use explicit `.ts` extensions for shared imports. Update deeper channel paths and type-only imports too. Do not create aliases, symlinks, a barrel package or generated copies.
- [ ] Redirect imports from forwarding-only modules to the actual shared source. Retire unused private forwarding files only after checking all consumers. Preserve host APIs, `plugin.ts`, `contract.ts` and the root contract exports. Keep CLI package manifests and `workspaces: ["cli/*"]`; remove only the shared workspace entries. Run `bun install` once to refresh `bun.lock`. Inspect the diff for unrelated upgrades.
- [ ] Set the root TypeScript project to check `shared/**/*.ts` with no emit, explicit TypeScript imports and Node and Bun test types enabled. Keep the existing CLI and Roam compiler behavior. If either host extends the root config, give it explicit include/exclude rules so the shared project does not change its test discovery. Replace `check:packages` and `test:packages` with `check:shared` (`tsc -p tsconfig.json --noEmit`) and `test:shared` (`bun test ./shared/`). Update `typecheck`, `check` and `test` to run each relevant check once. Do not add a build script.
- [ ] Run `bun run check`, `bun run test:shared` and `bun run test:roam`. Expect the original seven Roam identities and all shared cases to pass. Check `git grep -n 'packages/\|@myagent/core-\|tsconfig.packages' -- cli roam shared test package.json tsconfig.json AGENTS.md README.md` for active references; historical docs do not require changes.

### 4. Verify both hosts against the root

**Seam:** Source loading. **Outcome:** Tests validate the supported installation, not isolated folders.

- [ ] In `cli/web-tools/tests/package.test.ts`, remove the duplicate path case. Keep the root `DefaultResourceLoader` test. Check for loader errors and registered `web_search` and `web_fetch` tools. Keep an existing in-tree folder check only as a convenience, not as an isolated distribution promise. Run `bun test ./cli/web-tools/tests/package.test.ts` before and after the move. Any missing module is a failure.
- [ ] Use the Roam `testServer` root case to verify all seven names. Exercise Web Tools, SuperGrok and Usage Bar through their existing host tests. Run `bun run test:roam` and `bun run test:roam:page`. Use only the test harness, not live plugin registration.
- [ ] Document the `shared/<feature>/tests/` convention, Roam behavior precedence, root installation and daily commands. Document that raw individual folders are not portable. Do not instruct users to install a second source with the same plugin identities.

## Final Validation

From a clean local clone of the committed branch, with no generated output, run:

```sh
bun install --frozen-lockfile
bun run check
bun run test
git diff --check
git status -sb
```

Expect zero errors, no new warnings and a clean tree. Compare suite coverage with the recorded baseline, accounting for the duplicate test. Report counts, the seven Roam identities, CLI loader results and local commit IDs. No standalone builds, artifact checks or publication are required.

## Failure Behavior and Risks

- If a host cannot load source directly, report the exact import and host error. Do not bypass Chord boundaries or silently reintroduce a build.
- If a package manifest controls more than workspace membership, preserve the required behavior before removing it. Test relative imports from a clean clone to rule out stale links.

## Privacy and Rollout

Do not push, merge to `main`, change secrets, modify live CLI settings, register sources, apply plugins, restart Pi or retire the previous checkout. After separate approval, replace the old Roam source with the repository root and use the same checkout for CLI. Do not register the old and new sources together.

**Open Questions:** None for local implementation. Live cutover needs separate approval.
