# UW ChatGPT provider

Scope (2026-10-18): this is an independent inference provider, not an adapter for existing native ChatGPT conversations. It implements host-owned discussion history, summary memory and incremental continuation described in [the independent-provider design](../../../docs/superpowers/specs/2026-10-18-uw-chatgpt-memory-design.md). The user's current requirement is to reuse the ChatGPT Work client's existing login and native Chat/Work/Codex conversations. This provider does not satisfy that native-connection requirement. API-key setup or SIWC inference consent does not grant access to native ChatGPT history. See [the native synchronization findings and remaining blockers](../../../docs/gpt-mode-integration-status.md).

This module receives an explicit text context and returns a text completion. It has no native Codex/ZCode credential, history, tool, shell, or agent dependencies. Independent summary requests use `https://api.openai.com/v1/responses`, `store:false`, `stream:true`, and a fresh input array. A `conversationKey` selects a lazily opened WebSocket at `wss://api.openai.com/v1/responses`; these requests use `store:false` and omit `stream`. The host still supplies prepared context to the provider: only a verified prefix of a completed same-connection turn permits sending incremental inputs with `previous_response_id`. Context edits, credential/model/instruction changes and reconnection rebuild context. A response becomes successful only after a valid `response.completed`; incomplete, failed, cancelled and disconnected streams remain failures.

The socket pool retains at most eight discussions, expires idle sockets after ten minutes and renews before the server's connection lifetime limit. It stores only ephemeral continuation IDs and content fingerprints; full records and summary checkpoints live in the separate UW host store. A single recovery is allowed after an explicit `previous_response_not_found` rejection before generation starts. Uncertain network failures never trigger automatic replay. Summary calls do not enter the discussion socket lineage. Neither transport creates a ChatGPT website conversation or persistent cloud Conversation resource.

`ChatGptProvider({directory, fetch?})` exposes `status`, `configureApiKey`, `updateSettings`, `beginSignIn`, `disconnect`, `close`, and `complete`. `ChatGptError` provides `code` and `safeForDisplay=true`; messages are application-owned and never include remote error text or credentials. `verifiedAt` is set only by a completed inference, so saving a key or finishing OAuth does not claim a tested connection.

The supplied directory must be a dedicated host data directory. It is restricted to `0700`; credential JSON and its atomic replacement files use `0600`. A separate owner-only SQLite file contains no secrets and coordinates state changes/refreshes across host processes. JSON is reread while holding `BEGIN IMMEDIATE`, so only one process exchanges a rotating refresh token. A crash releases the database lock. Do not copy this directory between computers or commit it.

Sign-in uses the official public-client dynamic registration flow, a stable host ID, fresh state/nonce/PKCE, and an ephemeral `127.0.0.1` listener at `/auth/callback`. The authorization code is consumed once. ID tokens require an RS256 signature from OpenAI's discovered JWKS, matching issuer/client audience/nonce, valid timestamps, and a subject matching any saved registration. An expired authorization code (`invalid_grant`) retains only its issued client ID as unverified registration metadata for a fresh sign-in, including after restart; it never activates or replaces an account. Recovery writes and successful OAuth callbacks check both the persisted active-connection revision and pending-sign-in revision, so superseded attempts cannot restore old registration state. Starting or declining a sign-in does not change the active-connection revision and cannot cancel an existing inference. Late HTTP 401 responses must still match that active revision and an uncancelled operation before they may disable a connection. Refreshes use the saved issued client ID; permanent refresh errors clear unusable tokens while preserving the account/client mapping. An HTTP 401 disables further inference but retains credentials for explicit reauthorization or revocation. Disconnect attempts remote revocation, clears local tokens, and reports when remote revocation was not confirmed.

Current limits:

- One saved ChatGPT registration is exposed by this first interface. Reauthorization reuses its issued client and subject; an account/workspace picker and multiple registrations are not yet implemented.
- Login must open in a browser on the host Mac; a phone-only OAuth flow is not supported. API keys may be explicitly configured through the existing authenticated host transport.
- The model name is entered directly. There is no claim that a model is available to the selected account until inference succeeds; no account-specific model picker is implemented.
- ID tokens stay in protected host storage and are omitted from browser-visible authorization URLs, so returning authorization may show the account selector.
- Tests use temporary directories, synthetic JWTs, local HTTP callbacks and fake OpenAI responses. No real user login, entitlement, live inference or regional availability has been verified.

Official references checked 2026-10-18:

- [Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
- [Token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference)
- [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
- [Errors and recovery](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)
- [WebSocket continuation](https://developers.openai.com/api/docs/guides/websocket-mode)
- [ID-token verification](https://developers.openai.com/siwc/website)

WebSocket continuation is bounded by confirmed server input/output usage plus new-input allowance (48,000); missing usage forces a host-context rebase. This prevents hidden reasoning from growing unchecked while visible text remains small.
