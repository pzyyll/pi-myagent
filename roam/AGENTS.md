# Pi Roam plugins

## UI

- For page integration, use composer parts, session parts, place registries, or `Components` tokens. See `node_modules/@earendil-works/pi-roam/docs/ui-extension-points.md`.
- Reuse controls from `@earendil-works/elanor-react` and the base kit from `@earendil-works/pi-roam/v1/web`. Use only the base kit's settings rows in Settings parts and its `Menu`, `ContextMenu`, and `Popover` for menus and popovers.
- Before adding custom components or CSS, check `docs/page.md` and `plugins/` under `node_modules/@earendil-works/pi-roam/`. Add custom UI only if the framework lacks a suitable option.
- Place CSS modules beside components. Use only Elanor semantic tokens for color, dimensions, and typography. Check light and dark themes on phone and desktop.

## Persistent analysis

Save larger analyses in the repository or subproject `docs/` directory under `plans/`, `analysis/`, `specs/`, or `contexts/`. Use lowercase kebab-case `.md` filenames. Add a type prefix when useful.
