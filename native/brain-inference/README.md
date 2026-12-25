# Native subscription inference adapter

This private, one-request process links the existing Codex native authentication
and HTTP crates. It does not run a Codex Agent, shell, tools, MCP, login or logout.
Only `status`, identity-bound `models`, and raw streaming `responses` requests are accepted on stdin;
stdout carries a bounded protocol header followed by JSON or original SSE bytes.
There is no listening network port and no authentication export to JavaScript.

## Pinned source and reproducible build

- Upstream: `openai/codex`, `rust-v0.166.0-alpha.6`.
- Peeled source commit: `4f093f2748667f3b0e6a07e3d4055121cbd3ce64`.
- Annotated tag object: `487df03056134e921ea2d4357e127b4d3bfbead4` (not a source commit).
- Rust: 1.95.0. The local `Cargo.lock` pins the resolved native dependencies.

From the Cloustra repository, with a clean upstream checkout and Rust available:

```sh
node scripts/prepare-brain-native.mjs /path/to/pinned/codex /path/to/build
cargo test --locked --manifest-path /path/to/build/Cargo.toml
cargo build --locked --release --manifest-path /path/to/build/Cargo.toml
```

Use `--offline` when dependencies are cached. Preparation does not download,
install, modify Codex, or change a global proxy. It verifies the source revision
and refuses tracked upstream changes. The unused upstream V8 and TUI patches
are excluded; the resolved executable does not link the core Agent, app-server,
exec-server or TUI. Distribution must retain the upstream Apache-2.0 LICENSE,
NOTICE and applicable dependency notices. No binary is currently shipped.

## Scope and activation

Native Codex owns the existing credential store, refresh, account checks and
native HTTP authorization inside the helper. Cloustra does not parse `auth.json`.
The adapter refuses API-key/external/ephemeral auth, managed accounts and policy
or custom-route configurations that have not been implemented and qualified.
It honors the supported existing native credential-store and proxy settings;
it does not install a proxy or add an account login flow.

The status operation exposes an opaque account identity to the trusted host
adapter. Catalog reads and inference pin that identity before dispatch. Catalog
reads check native account continuity after the response; inference checks it
while streaming. Each inference invocation makes at most one upstream POST. An
uncertain outcome fails without replay or personal-source fallback.

The models operation uses the pinned native catalog contract: authenticated
`GET https://chatgpt.com/backend-api/codex/models?client_version=0.166.0`, with no
request body. It returns only visible model IDs, labels, supported reasoning
efforts and their native defaults, ordered by native priority. It does not
export model instructions, auth headers or raw catalog diagnostics. The host
caches validated results for at most 30 seconds, bound to owner, native identity
and version. Failed/expired reads never fall back to a bundled or guessed list.

`NativeCodexSupply` additionally requires server-owned transport qualification
bound to the Cloustra owner, native identity and native version. The existing
qualification file's `models` remains historical smoke-test evidence for that
transport, not an exhaustive model/effort whitelist. Login alone does not
activate supply. Both catalog exposure and inference require current transport
qualification; inference also rejects model IDs or explicit reasoning efforts
absent from the authenticated catalog, without rewriting the original request.
An older helper without the models operation fails closed until upgraded.
Physical-device acceptance remains separate from these automated tests.

## Verification

Rust tests cover request scope, identity, account/config policy, catalog
normalization, catalog wire behavior and SSE framing.
The TypeScript process/supply tests exercise cancellation, malformed replies,
owner changes, qualification revocation and unchanged request bodies.
`tests/brain-inference-native-live.test.ts` is explicitly opt-in: it consumes the
existing head subscription and runs a real receiver Codex tool in an isolated
temporary directory. It is one physical host with two process roots, not
evidence of two-device deployment. No real login material is in test fixtures.
