# PhotoCraft region view

Pinned upstream: `storytold/photocraft`, tag `v0.7.0`, commit `79261615956ab21334e49ca1d384390272e647da`.

`inline-regions.patch` adds a view-only overview texture and inline region-selection bridge. The editable document contains only the selected native pixels. The overview is at most 2048×2048; the initial document is a transparent 1×1 placeholder. No original-size layer is allocated for the overview. File access, authentication and composition remain in Mac Butler's existing authorized API.

The bridge accepts only bounded view metadata and preview RGBA from the pinned same-origin parent. It exports the active canvas camera and confirmed original-pixel rectangle. It cannot execute commands or read paths. Native drawing, layers, undo and exports are retained. Context applies only to the matching document filename. This is a modified build, not an official PhotoCraft release.

Build prerequisites: Rust **1.95.0** with `wasm32-unknown-unknown`, Trunk **0.21.14**, wasm-bindgen **0.2.129**, Binaryen/wasm-opt **123**. Put these on PATH; the helper does not install or alter a system toolchain.

```sh
node scripts/build-paint-engine.mjs /absolute/path/to/a/new/temporary/checkout
```

The helper refuses an existing checkout destination, checks out the exact commit, applies the patch, and builds and packages `public/tools/photocraft/0.7.0-butler.4`. It records checksums and the inline initializer hash in `release.json`. Match that hash in `src/server/paint-assets.ts` and `deploy/public-entry/photocraft.caddy` before deployment. Hashed JS/WASM get immutable caching; the index and release record do not. Keep earlier assets for existing clients/rollback.

Ship only the PhotoCraft version selected in src/client/application-center/packages/paint-package.json. The build copies upstream licenses and notices from vendor/photocraft/notices. Remove retired editor directories when upgrading, and update the server and Caddy policies to match the active initializer. No ArtCraft mark files from `docs/brand` are distributed; its license is retained for provenance. Original source attribution remains in the editor. PNG/JPEG/WebP use the existing flat-image workflow. The host PSD/PSB first phase supports RGB 8-bit saved composites, with original layers read-only and one editable sparse paint overlay. The browser receives a bounded two-layer working PSD, never the whole host original. This is not arbitrary original-layer editing or full Photoshop format support.

Validation: app typecheck and paint tests; real WASM touch-browser region round trips; upstream UI tests (1787 pass, 10 intentionally ignored), WASM check/build, and dependency-layer validation. Upstream currently emits preexisting `collapsible_match` and `nonminimal_bool` Clippy warnings on Rust 1.95; touched packages are also checked with only these two baseline classes allowed. See the dated verification document for current results and limits.

The butler.2 bridge adds acknowledged, idempotent panel layout and current tool reporting. Overview textures remain bounded to 2048 per side (at most 4 MP); no full-resolution master layer is created. The host UI displays both requested original-pixel percentage and capped loaded dimensions.

The butler.3 bridge accepts virtual PSB dimensions up to 300,000, while retaining the 2048 preview/working-region limits. It selects brush/eraser deterministically, opens native brush presets, dismisses their floating window on section changes, and toggles the brush outline. The parent forwards pen positions immediately and recovers bounded coalesced samples with pressure, without waiting for compatibility mouse events. See `docs/paint-layered-pencil-verification-2026-10-13.md` for current evidence and limitations.

### 0.7.0-butler.4 (2026-10-14)

Left toolbar triangle taps and taps on an active group open the native subtool flyout; long press/right click still work. Brush/eraser flyouts also reach the existing Brushes/Brush Settings panel. The separate wrapper brush-settings button is removed. Native Brushes and preset popups use the host's visible, scrolled viewport bounds; the preset list responds to narrow screens. The optional brush cursor lives in the native panel and its preference persists in the host. Returning to canvas dismisses transient native tool choices.

Verification: `docs/paint-left-tools-verification-2026-10-14.md`.
