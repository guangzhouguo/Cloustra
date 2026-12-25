# Visualization preview runtime

`index.html` is the Mac Butler sandbox bootstrap. It accepts an explicit preview
from its parent and exposes no host or model actions to the fragment.

The bootstrap retains its inline base stylesheet when it replaces the initial
document with the fragment. It supplies light/dark visualization theme tokens,
legacy `--color-*` / `--viz-*` aliases, and common controls and layout classes.
SVG fills and labels must not depend on CSS inherited from the outer app: the
opaque iframe has a separate document. Fragment-specific styles still follow
the base stylesheet and can define their own presentation. Theme support does
not require relaxing the sandbox or content security policy.

`lucide.min.js` is the unmodified Lucide 0.468.0 UMD distribution, bundled so
generated `data-lucide` icons work without a network request.

- Source: https://cdn.jsdelivr.net/npm/lucide@0.468.0/dist/umd/lucide.min.js
- License: ISC, reproduced in `LICENSE-lucide`
- SHA-256: `3411692820cb8d47543f69496aa25fd603a358f4498046f41c508a5a3342210e`
