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
  ]),
);
