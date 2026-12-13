# Changelog

All notable changes to Notl-sare will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0-alpha.2] - 2026-12-13

Windows alpha update (`v0.1.0-alpha.2`) with persistent annotation preferences, per-tool opacity, two-finger annotation gestures, continuous vertical/horizontal scroll modes, folder-linked setlists, and library improvements.

### Added
- **Persistent Annotation Settings**: Saved active annotation tool, colors, stroke/stamp/text sizes, per-tool opacity, shape type, stamp type, and toolbar dock position (`top`/`bottom`) in SQLite `AppSettings` and included them in JSON backup/restore across sessions.
- **Per-Tool Opacity Controls**: Added separate 10–100% opacity sliders for pen, highlighter, shapes, stamps, and text annotations, applied on canvas and preserved in exported PDFs (backward-compatible with annotations lacking `opacity`).
- **Two-Finger Annotation Gestures**: Added default-enabled two-finger touch shortcuts (toggleable in Settings): 2-finger double-tap opens/toggles Pen, and 2-finger triple-tap opens/toggles Highlighter without interfering with pinch-zoom.
- **Continuous Scroll Reading Modes**: Added global Vertical Scroll and Horizontal Scroll modes alongside Page-by-Page mode in Settings, with centered page fitting, smooth mouse-wheel/touch/zoom support, and live page/annotation synchronization.
- **Folder-Based Setlists & Sync**: Added "Create from folder" in Setlists with automatic single-setlist vs. per-subfolder selection, recursive nested-PDF collection, natural filename sorting, automatic library import/SHA-256 reconciliation, and a `"Sync folder"` action that appends new PDFs without disrupting custom setlist order.
- **Library Folder Path Display & Search**: Displayed subtle relative folder paths on library score cards (with full path hover tooltips) and matched folder paths in library search.
- **Expanded Verification**: Added comprehensive unit, Rust, and E2E test suites (`vitest.e2e.config.ts`, `tests/e2e/`).

### Fixed
- **Library Resume Card Clipping**: Prevented `.resume-hero` ("Fortsätt läsa") and `.library-controls` from shrinking and clipping in the library scroll layout when many scores are present.

## [0.1.0-alpha.1] - 2026-11-27

Initial public Windows alpha test release (`v0.1.0-alpha.1`).

### Added
- **Library & Folder Scanning**: Link local sheet music folders, import PDFs, filter by voice/tags/favorites, and reconcile moved/renamed files automatically via SHA-256 hashing.
- **Annotation System**: Pen, highlighter, 39 choir stamps, shapes (lines, arrows, rectangles, ellipses), text notes, multiple layers, and undo/redo history with keyboard shortcuts (`Ctrl+Z`, `Ctrl+Shift+Z`/`Ctrl+Y`, `Delete`).
- **Portrait Reader**: Auto-crop whitespace removal, manual crop editor, half-page split mode, zoom/pan gestures, bookmarks, setlists, and Windows wake lock support.
- **Rehearsal Tools**: Concert-safe visual-first metronome (`tap tempo`, optional audio click) and reference pitch piano (`438–444 Hz`, Swedish & English note naming).
- **Export & Backup**: Annotated PDF export (supporting rotated PDF pages) and JSON backup/restore.
- **Localization**: Full Swedish (`sv`) and English (`en`) UI translations.
- **Repository & CI**: MIT license, bilingual READMEs, security policy, GitHub issue forms, Dependabot, Windows CI workflow, and tag-triggered draft Windows prerelease workflow with `SHA256SUMS.txt`.

### Security
- Removed unrestricted `assetProtocol` (`**`) and `tauri-plugin-fs`; restricted Tauri capabilities to `core:default`.
- Replaced path-accepting IPC commands with Rust-driven native file/folder dialogs (`pick_and_add_library_folder`, `pick_and_import_pdf_files`, `export_pdf_with_dialog`, `export_backup_with_dialog`, `import_backup_with_dialog`) and `scoreId`-scoped `read_pdf_bytes`.
- Added Windows UNC/device-path rejection, `%PDF-` magic-byte checks, symlink-safe library scanning, atomic temp-file creation (`create_new(true)`), strict JSON backup schema/color validation, and privacy-preserving backups that omit absolute local `filePath` values by default.
- Enabled SQLite `PRAGMA secure_delete = ON` and removed CWD database fallback.
- Tightened CSP (`object-src 'none'`, `base-uri 'none'`, `frame-src 'none'`, `frame-ancestors 'none'`, `form-action 'none'`).

### Fixed
- Prevented UI crashes on evicted PDF canvases (`RenderedCanvasMirror` `0×0` guard) and added localized React `ErrorBoundary` recovery.
- Fixed silent annotation overwrite race conditions on unloaded pages, swallowed save/export errors, and stale undo/bookmark/setlist state after backup restore.
- Fixed manual crop overlay positioning while zoomed and corner-handle clipping at page edges.
- Fixed annotation coordinate transforms on rotated PDF pages (`90°`/`180°`/`270°`) and explicit rejection of encrypted PDFs on export.
- Fixed pointer capture leaks, `StampPalette` `Escape` propagation, metronome sleep catch-up bursts, Web Audio node/timer leaks, and half-page split alignment across differing page crops.
