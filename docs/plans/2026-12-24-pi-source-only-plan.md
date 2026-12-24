# Implementation Plan

**Goal:** Run personal Pi CLI and Pi Roam extensions directly from one checkout, with no build or standalone distribution step.

**Inputs:** Julian's personal-use decision, `778c178` on `refactor/pi-monorepo`, and original Pi Roam commit `83c335b` for Web Tools and SuperGrok behavior.

**Assumptions:**

- This plan supersedes `docs/plans/2026-12-24-pi-monorepo-fix-plan.md`. Cancel its tasks 4 and 5 and all standalone build, artifact and installation gates. Retain both hosts' root loader tests.
- Work in `F:/workspace/my/pi-myagent`. The whole checkout is the supported installation unit. Users can enable individual plugins without distributing their folders.
- Keep the eight enabled CLI entries, nine CLI package directories and seven Roam identities. Keep `system-prompts` out of the enabled list. Do not change the running Pi.

**Architecture:** The root `package.json` selects `cli/` through `pi` and `roam/` through `chord.plugins`. Both hosts import TypeScript directly from `shared/<feature>/` by relative paths inside the repository. Only the adapters know about host APIs, UI, credentials, storage and lifecycle.

**Tech Stack:** Bun, Node 26.15.1, TypeScript, Oxlint, Oxfmt, Bun Test, Node Test and both real host loaders.

---

## Migration status at 778c178

- [x] `785c580`: Web Tools shares input validation, the search batch, call lifetime and bounded output. CLI supports the Roam search options.
- [x] `c2722ca`: SuperGrok shares model-cache decoding and device-code timing. Keep CLI credential expiry separate from device polling.
- [x] `778c178`: Both hosts import `shared/` directly. Only CLI packages remain workspaces. Source loading, the root contract exports and the shared test commands are in place.
- [x] The CLI package test no longer has duplicate path cases. The Roam root test checks seven names. Do not repeat the migration or restore standalone builds.
- [ ] Run the focused follow-up and verify the final committed tree. The checked items describe code inspected, not a new test run.

## File Map

- Create `shared/web-tools/endpoint.ts` and `shared/web-tools/tests/endpoint.test.ts` for the common endpoint and origin rules.
- Update `cli/web-tools/src/config.ts`, `cli/web-tools/src/index.ts`, `roam/web-tools/config.ts`, `roam/web-tools/server.ts` and `roam/web-tools/settings.tsx` where they consume the common rules. Reuse `shared/web-tools/output.ts` for the CLI fetch result type.
- Test host policies in `cli/web-tools/tests/tools.test.ts` and `roam/web-tools/test/config.test.ts`.
- Update `test/roam-repository.ts`, `roam/web-tools/test/harness.test.ts` and `cli/web-tools/tests/package.test.ts` for loader coverage.
- Align `README.md` and `cli/tools-manager/README.md` with the root-only installation policy.

## Seams

- **Endpoint policy:** identical URLs have identical operation paths and origin checks. Host-specific configuration and credential rules must not change.
- **Roam loader:** the unmodified manifest discovers all seven plugins. Selected-plugin tests stay isolated.
- **CLI loader:** the root registers the intended extensions and exposes the optimized Web Tools schema without enabling extra extensions.

## Tasks

Read `AGENTS.md`, `roam/AGENTS.md` and the TDD skill. Run `git status -sb` and `git log --oneline -8`. Keep concurrent changes. Run `bun run check` and `bun run test` for the baseline unless equivalent evidence exists for this tree. For new behavior, record the red and green results of the same command. For refactors, retain passing characterization tests. Do not manufacture failures or repeat completed work.

### 1. Remove remaining duplicate Web Tools rules

**Seam:** Endpoint policy. **Outcome:** One definition for the default tools URL, official origin, operation type, URL construction and origin comparison.

- [ ] Red: test `buildToolEndpoint` and `isSameOrigin` from the new shared module. Preserve custom path prefixes, repeated trailing slashes, both operations, invalid URLs, non-default ports and deceptive host suffixes. Run `bun test ./shared/web-tools/tests/endpoint.test.ts`; expect missing exports before extraction.
- [ ] Green: move those pure rules from `83c335b:web-tools/config.ts` into the shared module. Use direct imports, not forwarding files. Keep it browser-safe: Roam settings use the default URL. Rerun the shared test. Replace the redundant CLI `FetchOutput` interface with the shared type. Do not change the public tool schemas or provider settings.
- [ ] Keep host differences intentional: CLI files reject an explicitly blank base URL and require HTTPS. Roam maps blank settings to the default and allows HTTP only on loopback. Keep validation messages and key resolution local. Do not expand credential reuse. Retain or add cases for both policies and for no provider key forwarding to custom origins. Run `bun test ./cli/web-tools/tests/` and `bun run test:roam`. Expect no extra requests or credential exposure.

### 2. Use one Roam test repository helper

**Seam:** Roam loader. **Outcome:** One copy and cleanup implementation, with full-root and selected-plugin coverage.

- [ ] The full-root test currently duplicates the temporary repository copy in `roam/web-tools/test/harness.test.ts`. Extend `mirroredRoamRepository` in `test/roam-repository.ts` to accept an omitted selection. First call it without arguments in the existing full-root test. Run `node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 roam/web-tools/test/harness.test.ts`. Expect the old helper to fail on the missing selection.
- [ ] When no selection is supplied, copy the real root manifest unchanged, including the docs exclusion. Only override `chord.plugins` for an explicit selection. Keep copying `roam/` and `shared/` inside the test root. Guarantee mirror cleanup even when server creation or shutdown fails. Remove redundant setup and imports. Do not duplicate the seven names in a synthetic manifest.
- [ ] Repeat the same test, then `bun run test:roam` and `bun run test:roam:page`. Require all seven chosen identities, use of the shared client through the harness and existing selected-plugin suites passing. Never register a live source.

### 3. Check CLI root discovery and personal installation instructions

**Seam:** CLI loader. **Outcome:** A missing enabled extension or lost optional Web Tools input cannot silently pass the root test.

- [ ] Extend the existing real `DefaultResourceLoader` test in `cli/web-tools/tests/package.test.ts`. Inspect the installed SDK's loader result for the actual extension paths. Normalize path separators and compare the root load with the eight intended extension folders at `778c178`, excluding `system-prompts`. Do not derive the expected list from the manifest under test. Do not impose the root list on the in-tree single-folder case.
- [ ] Verify the registered search schema requires only `queries` and exposes `count`, `need_content`, `ori_question` and `localization`. Keep `web_fetch` and loader error checks. Run `bun test ./cli/web-tools/tests/package.test.ts` and `bun run test:cli`. These are characterization tests; if one fails, establish the cause before changing registration.
- [ ] In the root README, show `pi install .` and `pi-roam plugin install .` from the checkout root as alternatives for their respective hosts. Explain how to avoid duplicate sources. Replace the individual install recommendation in `cli/tools-manager/README.md` with a link to that section. Do not execute either install command.

## Final Validation

From a clean local clone of the committed branch, with no generated output, run:

```sh
bun install --frozen-lockfile
bun run check
bun run test
git diff --check
git status -sb
```

Expect zero errors, no new warnings and a clean tree. Compare suite coverage with the recorded baseline. Confirm that no standalone commands or generated artifacts are needed. Report counts, the seven Roam identities, CLI loader results and local commit IDs. No standalone builds, artifact checks or publication are required.

## Failure Behavior and Risks

- If a host cannot load source directly, report the exact import and host error. Do not bypass Chord boundaries or silently reintroduce a build.
- If a package manifest controls more than workspace membership, preserve the required behavior before removing it. Test relative imports from a clean clone to rule out stale links.

## Privacy and Rollout

Do not push, merge to `main`, change secrets, modify live CLI settings, register sources, apply plugins, restart Pi or retire the previous checkout. After separate approval, replace the old Roam source with the repository root and use the same checkout for CLI. Do not register the old and new sources together.

**Open Questions:** None for local implementation. Live cutover needs separate approval.
