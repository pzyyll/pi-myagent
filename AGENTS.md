# Pi CLI and Pi Roam

## Packages

- Register CLI packages in the root `package.json` under `pi.extensions`, `pi.themes`, or `pi.prompts`. Register Roam plugins under `chord.plugins`.
- Install the entire checkout as one source. Individual folders depend on the checkout. Never register the same plugin IDs twice.
- Keep host-independent logic in `shared/`. Both hosts import relative `.ts` paths directly without a build step.
- For shared Web Tools and SuperGrok behavior, use `pi-myroam` commit `83c335b` as the reference. Keep credentials, storage, UI, registration, and lifecycle in host adapters.
- Put tests in `cli/*/tests/`, `shared/*/tests/`, or `roam/*/test/`.

## Local patches

- patches/ holds temporary Bun patches for the remaining Windows windowsHide fixes in @earendil-works/pi-roam and @earendil-works/chord 1.12.0; see patches/README.md. Keep them through bun install until the upstream fixes are released, and remove each one once its package release includes it.

## Tools and validation

- Use Bun. Install with `bun install --frozen-lockfile`. Prefer `bunx` for one-off tools.
- Run the most relevant test, lint, or type check after edits. See `.mise/tasks/` for task names. Run `mise run check` for all checks.
- For Roam loader changes, also run `mise run test:roam` and `mise run test:roam:page`.

## Persistent analysis

Save larger analyses in the repository or subproject `docs/` directory under `plans/`, `analysis/`, `specs/`, or `contexts/`. Use lowercase kebab-case `.md` filenames. Add a type prefix when useful.

## UX/UI prototypes

- Ground Pi Roam UX/UI prototypes in capabilities verified in `@earendil-works/pi-roam` types and existing plugins; do not assume unsupported host chrome, rail slots, or navigation flows.
