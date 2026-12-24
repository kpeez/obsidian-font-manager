# Obsidian Font Manager

Font Manager loads custom fonts across desktop and mobile Obsidian vaults without installing them on the operating system.

![Font Manager settings with live picker](docs/font-picker-open.png)

## Installation

### Community plugins

Once approved in the Obsidian Community Plugins directory:

1. Open **Settings** > **Community plugins** and turn off **Restricted mode**.
2. Select **Browse** and search for **Font Manager**.
3. Select **Install**, then **Enable**.

### BRAT (beta testing)

1. Install the [BRAT](https://github.com/TfTHacker/obsidian42-brat) community plugin.
2. Open **Settings** > **BRAT** and select **Add beta plugin**.
3. Enter `kpeez/obsidian-font-manager` and select **Add plugin**.
4. Enable **Font Manager** under **Settings** > **Community plugins**.

### Manual

Download `manifest.json`, `main.js`, and `styles.css` from the latest GitHub Release into `<vault>/.obsidian/plugins/font-manager/`, then enable **Font Manager** in **Settings** > **Community plugins**.

## Quick start

1. Open **Settings** > **Font Manager**.
2. Keep the default `fonts` vault folder (works on desktop and mobile) or pick an absolute OS folder on desktop.
3. Drop `.ttf`, `.otf`, `.ttc`, `.woff`, or `.woff2` files into the folder, or select **Import**.
4. Pick one font family each for **Interface**, **Text**, and **Monospace**.

![Font Manager settings overview](docs/settings-dark.png)

## What is included

- **Binary font metadata parser**: reads OpenType `name`, `OS/2`, `head`, `fvar`, and `post` tables so families such as `Geist Serif` and `IBM Plex Sans` group cleanly without renaming files.
- **Single-family role pickers**: groups static weights, italics, optical sizes, and variable axes into one searchable Google-Fonts-style picker per role with live hover specimens and filter pills (`All`, `Variable`, `Multi-weight`, `Monospace`).
- **Compact folder bar**: edits vault-relative or desktop-only absolute paths with inline open-folder and reload controls, file import, and automatic debounced reloads.
- **Custom aliases and per-note CSS**: rename a family's CSS alias while keeping its `.font-<slug>` class stable, copy frontmatter (`cssclasses: [font-<slug>]`), CSS class, or quoted family name in one click, and load unused families for per-note overrides.
- **Force style and advanced fallbacks**: toggle `!important` role overrides for stubborn themes, assign per-role secondary fallback fonts for mixed scripts, toggle cross-platform emoji fallback, customize preview text, and inspect scan diagnostics.
- **Fast startup and clean teardown**: loads only active and pinned families via the Web `FontFace` API, caches metadata in `font-cache.json`, and removes every face and stylesheet on unload.

![Note typography rendered with custom fonts](docs/note-typography.png)

![Per-note font override using cssclasses](docs/per-note-override.png)

## Development

```bash
bun install
bun run check      # typecheck, lint (with eslint-plugin-obsidianmd), Vitest suite, production build
bun run test:e2e   # Playwright Chromium UI and 520-family scale suite
```

Build outputs `main.js` at the repository root alongside `manifest.json` and `styles.css`.

Checks run locally, not on pull requests. Before a merge, run `.githooks/check merge` in a clean checkout, or `repo-checks run merge` if you have the shared push hook.

To release, set the new version in `manifest.json`, `package.json`, and `versions.json`, merge, then push a tag equal to that version. [`release.yml`](.github/workflows/release.yml) runs `bun run check`, attests the build, and publishes the GitHub Release.

## License

MIT License. See [LICENSE](LICENSE).
