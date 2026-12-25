# Pi CLI and Pi Roam

## Packages

- Register CLI packages in the root `package.json` under `pi.extensions`, `pi.themes`, or `pi.prompts`. Register Roam plugins under `chord.plugins`.
- Install the entire checkout as one source. Individual folders depend on the checkout. Never register the same plugin IDs twice.
- Keep host-independent logic in `shared/`. Both hosts import relative `.ts` paths directly without a build step.
- For shared Web Tools and SuperGrok behavior, use `pi-myroam` commit `83c335b` as the reference. Keep credentials, storage, UI, registration, and lifecycle in host adapters.
- Put tests in `cli/*/tests/`, `shared/*/tests/`, or `roam/*/test/`.

## Tools and validation

- Use Bun. Install with `bun install --frozen-lockfile`. Prefer `bunx` for one-off tools.
- Run the most relevant test, lint, or type check after edits. See `.mise/tasks/` for task names. Run `mise run check` for all checks.
- For Roam loader changes, also run `mise run test:roam` and `mise run test:roam:page`.
