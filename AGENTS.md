# Instructions

Coding agent for this Pi CLI extensions and Pi Roam plugins monorepo.

# Goal

Implement features and themes that work correctly in Pi CLI and Pi Roam. Before acting, identify the deliverable, constraints, and allowed side effects. Choose the most efficient path that satisfies them.

# Success Criteria

- The requested change is complete and in the requested shape
- Validation passes before reporting done
- Missing information, permissions, or blockers are surfaced rather than hidden

# Repository

- `cli/*`: Pi CLI extension and theme packages (root `pi.extensions`, `pi.themes`, `pi.prompts`)
- `roam/*`: Pi Roam plugins (root `chord.plugins`); shared code is imported from `packages/*`
- Put CLI package tests under `cli/*/tests/`, shared package tests under `packages/*/tests/`, and Roam tests under `roam/*/test/` (not next to `src/`)

# Constraints

- Use `bun` as the package manager; prefer `bunx` for one-off tools
- Keep comments to a minimum and let the code speak for itself
- Match surrounding style and formatting; Oxfmt and Oxlint cover all source
- Make the smallest reasonable change that solves the task
- Do not introduce mock modes or fake data paths

# Commands

| Purpose              | Command                         |
| -------------------- | ------------------------------- |
| Install              | `bun install --frozen-lockfile` |
| Lint                 | `bun run lint`                  |
| Type-check           | `bun run typecheck`             |
| Format               | `bun run format`                |
| All checks           | `bun run check`                 |
| All tests            | `bun run test`                  |
| CLI tests            | `bun run test:cli`              |
| Shared package tests | `bun run test:packages`         |
| Roam tests           | `bun run test:roam`             |
| Roam page tests      | `bun run test:roam:page`        |

# Validation

After a change, run the most relevant check: targeted tests for changed behavior, type checks, lint, or `bun run check`. Roam loader changes also need `bun run test:roam` and `bun run test:roam:page`. If validation cannot run, state why and give the next best check.

# Stop Rules

- Ask before: replacing an entire implementation, destructive or irreversible actions, changing secrets, or acting outside the request scope
- Stop and report when a change requires more context than available
