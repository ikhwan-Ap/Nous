<!-- Copyright (c) 2026 Ikhwan Aditya Putra. SPDX-License-Identifier: AGPL-3.0-only -->

# Mobu prep assets

Preview artwork for the planned Mantha identity. The product name in this repository is still Nous. Nothing here replaces `src-tauri/icons/` or any running path. The file-level plan is [`docs/REBRAND-MANTHA.md`](../../docs/REBRAND-MANTHA.md).

| File | Role |
|---|---|
| `mobu.svg` | Original front-view mascot, transparent. Source of truth for the illustration. |
| `mobu-icon-master.svg` | Same drawing, padded in a square 1024 view. Input for `tauri icon` at 128 px and above. |
| `mobu-icon-small.svg` | Fills only, enlarged eyes, no hairline strokes. Use for the 16–32 px layers the full drawing cannot hold. |
| `mobu-tray.svg` | Black silhouette on transparency. Menu-bar template icon. |
| `preview/` | Rasters rendered from those SVGs. Not installed. |

Rendered with `rsvg-convert` from the SVGs in this folder. Regenerate a size with:

```bash
rsvg-convert -w 1024 -h 1024 branding/mantha/mobu-icon-master.svg -o /tmp/mobu-1024.png
```

The cream-ground previews (`preview/icon-*.png` except `icon-dark-128.png`, `icon-transparent-256.png`, and `icon-small-*`) composite the master on `#f5f4ed`. `icon-dark-128.png` uses `#292b28`. `icon-transparent-256.png` is the padded master with no ground.

On rebrand day, generate the installed set from the master SVG into a scratch directory and review it before replacing `src-tauri/icons/`. Tauri CLI 2.11.5 accepts that SVG. Do not point the command at `src-tauri/icons` until the review is done. `src-tauri/icons/make-icon.mjs` still overwrites `icon.ico` with the placeholder ring; retarget or stop that script in the same change that installs Mobu.

## What is not in this folder

The attached Mobu bundle also contained Wikimedia Commons photographs (CC BY / CC BY-SA, internal drawing references only), a comparison board that includes those photographs, a loader recording, homepage screenshots that show third-party product marks, and `logos.ts` (MIT icons of other companies). Those files are not shipped here. Third-party names on those marks stay with their owners.

Mobu itself is original artwork by Ikhwan Aditya Putra, added under AGPL-3.0-only.
