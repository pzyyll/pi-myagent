# AGENTS.md

# Repository

- If available, use `gh api` to read GitHub repository content. See `gh --help`.
- Name branches `feat/*`, `fix/*`, or `refactor/*`.
- Automatically submit all relevant changes, do not push.

# Plugin UI

- Match Pi Roam's theme. In a CSS module beside the component, use Elanor's semantic tokens only (`var(--semantic-color-...)`, `var(--semantic-dimension-...)`, `var(--semantic-typography-...)`), never a fixed colour or size. Check light and dark, phone and desktop.
- Reuse the framework's pieces first; do not build a second one.
   - Elanor controls from `@earendil-works/elanor-react`: `Button`, `IconButton`, `Input`, `TextArea`, `Field`, `Dropdown`, `Stack`, `Form`, `Tabs`, `Modal`, `Drawer`, `EmptyState`, `Notice`, `Skeleton`, `Tooltip`.
   - The base kit from `@earendil-works/pi-roam/v1/web`: the settings rows (`RowList`, `RowHeading`, `RowNote`, `SwitchRow`, `CheckRow`, `ValueRow`, `PickRow`, `InputRow`, `TextRow`, `ActionRow`, `ChoiceRow`; a Settings part draws only these), `RowSheet`, `ConfirmPopover`, `ConfirmSheet`, `TitleRow`, `PickerShell`, `SearchField`, `ErrorLine`, `NotAvailable`.
   - Menus and popovers: `/v1/web`'s `Menu`, `ContextMenu` and `Popover`, never Elanor's own.
   - Add to the page at its extension points: composer parts, session parts, place registries and `Components` tokens (Pi Roam's `docs/ui-extension-points.md`).
- Write a custom component or CSS only when the framework has no suitable piece. A custom piece follows the same theme rules.
- The full rules and built-in examples: Pi Roam's `docs/page.md` ("The look: Elanor, tokens, Max's specs") and its `plugins/` in `node_modules/@earendil-works/pi-roam/`.

# Analysis Output

- Save larger persistent analyses under this repository's `docs/`, or the relevant subproject's `docs/` in a monorepo.
- Use `plans/`, `analysis/`, `specs/`, or `contexts/`, with lowercase kebab-case `.md` filenames and a type prefix when useful, for example `analysis/2026-11-render-pipeline.md`.
