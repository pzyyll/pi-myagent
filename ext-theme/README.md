# Ext Theme

Extra theme tweaks for the page.

Terminal text uses MonoLisa; glyphs MonoLisa lacks, such as Nerd Font icons in private-use code points, fall back
to FiraCode Nerd Font Mono, then to Pi Roam's own code font stack. The rule targets the terminal's
`[data-terminal] [data-terminal-screen]`; the terminal measures its cell width again in that font.

The fonts must be installed where the page runs: MonoLisa and FiraCode Nerd Font Mono (the Mono variant keeps the
icons one cell wide). The plugin has nothing to configure; terminal only: transcript code blocks keep Pi Roam's
code font. Turn it on in the Plugins page and apply.
