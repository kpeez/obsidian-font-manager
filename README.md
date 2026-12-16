# Obsidian Font Manager

Font Manager loads custom fonts across desktop and mobile Obsidian vaults without installing them on the operating system.

## Features

- **Binary font metadata parser**: reads OpenType `name`, `OS/2`, `head`, `fvar`, and `post` tables across `.ttf`, `.otf`, `.ttc`, `.woff`, and `.woff2` files so family names such as `Geist Serif` and `IBM Plex Sans` appear cleanly without manual renaming.
- **Single-family selection**: groups static weights, italics, optical sizes, and variable fonts into one family entry per typeface. Pick one font per role (Interface, Text, and Monospace) instead of adding bold and italic files by hand.
- **Google-Fonts-style live picker**: renders sample text in the selected font on each role trigger and inside the searchable dropdown with live hover and keyboard previews, filter pills (`All`, `Variable`, `Multi-weight`, `Monospace`), and lazy `IntersectionObserver` loading.
- **Compact folder bar**: accepts vault-relative folders (desktop and mobile) or absolute OS paths (desktop only), includes inline Open folder and counterclockwise Reload icon buttons on one row, supports file import, and auto-reloads when the folder path changes.
- **Collapsible onboarding**: guides new users in three steps and collapses out of the way behind a subtle restore toggle.
- **Custom aliases and per-note CSS**: edit any family's CSS name while keeping its `.font-<slug>` class stable so existing notes never break. Copy frontmatter (`cssclasses: [font-<slug>]`), CSS class, or quoted CSS family name in one click, and load unused families for per-note CSS only.
- **Force style and Advanced controls**: toggle `!important` role overrides against stubborn community themes, set an optional secondary fallback font per role for mixed scripts, toggle cross-platform emoji fallback, edit preview specimen text, and inspect scan diagnostics.
- **Fast startup and clean teardown**: loads only active and pinned families through the Web `FontFace` API (no multi-megabyte base64 stylesheets), caches metadata in `font-cache.json` keyed by path, size, and mtime, and deletes every registered face and stylesheet on unload.

## Development

```bash
bun install
bun run check      # typecheck, lint, Vitest unit suite, production build
bun run test:e2e   # Playwright Chromium UI and 520-family scale suite
```

Build outputs `main.js` at the repository root alongside `manifest.json` and `styles.css`.
