# Codex protocol types

Generated upstream TypeScript types copied from OpenAI Codex commit `c0cc9fc820f62e4dbdde68214dd6d792d6c8a7ee` (2026-11-12), `codex-rs/app-server-protocol/schema/typescript/`. Apache-2.0; see LICENSE.

Only the transitive types needed for the client projection are included. Runtime parsing remains defensive for older and future engines; these types do not assert that the installed engine has been upgraded.

Approval/elicitation and inventory parameter types from the same revision are also included with their transitive dependencies.

Local adaptation: relative type-only import specifiers receive a `.js` suffix for the server NodeNext build. Declarations are unchanged; the original Apache-2.0 license is retained.
