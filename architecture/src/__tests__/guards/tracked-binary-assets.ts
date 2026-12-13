// The tracked-tree text scans assert that repository text is clean UTF-8 with
// no raw NUL bytes. A native asset that is inherently binary cannot satisfy
// that and is exempted here — by exact path, never by pattern — so the
// exemption cannot silently widen to real source files.
//
// Every entry must remain genuinely binary. The companion guard asserts each
// listed path is tracked, non-empty, and actually carries NUL bytes, so this
// list cannot be used to smuggle an unscanned text file past the text guards.
export const TRACKED_BINARY_ASSETS: ReadonlySet<string> = Object.freeze(
  new Set([
    // Desktop icon set regenerated deterministically by
    // src-tauri/icons/make-icon.mjs. PNG/ICO/ICNS headers and compressed image
    // streams contain 0x00 bytes by construction.
    'src-tauri/icons/32x32.png',
    'src-tauri/icons/128x128.png',
    'src-tauri/icons/128x128@2x.png',
    'src-tauri/icons/icon.icns',
    'src-tauri/icons/icon.ico',
    'src-tauri/icons/icon.png',
    // Mobu rebrand previews. Not the live window icon. PNG chunk lengths
    // contain 0x00; the artwork source is the SVG files beside them.
    'branding/mantha/preview/icon-1024.png',
    'branding/mantha/preview/icon-512.png',
    'branding/mantha/preview/icon-256.png',
    'branding/mantha/preview/icon-128.png',
    'branding/mantha/preview/icon-64.png',
    'branding/mantha/preview/icon-32.png',
    'branding/mantha/preview/icon-16.png',
    'branding/mantha/preview/icon-dark-128.png',
    'branding/mantha/preview/icon-transparent-256.png',
    'branding/mantha/preview/icon-small-64.png',
    'branding/mantha/preview/icon-small-32.png',
    'branding/mantha/preview/icon-small-16.png',
    'branding/mantha/preview/tray-32.png',
    'branding/mantha/preview/tray-22.png',
    'branding/mantha/preview/tray-16.png',
  ]),
);
