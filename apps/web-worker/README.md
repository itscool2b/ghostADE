# Rust website Worker

The Worker embeds the public files from `apps/web/build/client`. React Router prerenders
the site and `apps/web/scripts/headers.mjs` generates the response policies. Rust applies
the policies, selects files and handles the site's API requests. See
[`wrangler.toml`](wrangler.toml) for the bindings in each environment.

- `COUNTS`, the D1 database of the site's anonymous download and daily-use counters
  (`src/count.rs`, `schema.sql`, [docs/usage-counts.md](../../docs/usage-counts.md)).
- `SITE`, the site's own D1 database (`site.sql`): the Terms of Service and the Privacy Policy as the
  owner publishes them from the admin page, which `/terms`, `/privacy` and `/api/legal` serve
  (`src/legal.rs`), and the admin page's sessions and settings
  (`src/admin.rs`, `src/web.rs`, [docs/admin.md](../../docs/admin.md)). Ghost accounts and
  subscriptions use the same database. Production uses `ghost-site` and preview uses
  `ghost-site-preview`. Apply `site.sql` to a new database before deploying to it.
- `ADMIN_LIMIT` and `ACCOUNT_LIMIT` each allow sixty requests a minute from an address.
- `ADMIN_LOGIN` configures the admin sign-in. Where `ACCOUNTS` is on, configure the plan
  environment, sender address, account and payment secrets for that environment.
  [Account setup](../../docs/accounts.md) describes the variables and secrets.

The admin statistics page calls GitHub and Cloudflare (`src/stats.rs`, `src/web.rs`).
Account requests can send sign-in mail and contact Stripe (`src/web_account.rs`).

## Build and verify

Use the repository's pinned pnpm and Rust toolchain. The Wasm build needs `worker-build` 0.8.7
and the `wasm32-unknown-unknown` target.

```powershell
corepack pnpm install --frozen-lockfile
cargo test -p ghost-web-worker --locked
cargo clippy -p ghost-web-worker --all-targets --locked -- -D warnings
corepack pnpm --filter @ghost/web-worker worker:build
cargo clippy -p ghost-web-worker --target wasm32-unknown-unknown --locked -- -D warnings
corepack pnpm --filter @ghost/web-worker worker:test
corepack pnpm --filter @ghost/web-worker worker:check
```

`worker:build` runs the website build, including its generated `_headers`, then
`worker-build --release`. The Rust build script embeds public bytes with `include_bytes!`, MIME,
SHA-256 ETags and the resolved header rules. Cargo tracks the build directory so HTML, asset and
header changes invalidate the manifest. Missing prerender output or unsupported header syntax
fails the Wasm build. Native workspace tests require no frontend output and use synthetic assets.

`worker:test` runs the compiled Worker in Miniflare. Its suites cover public files and their
aliases, response headers, counts, admin and accounts. `worker:check` runs a dry deployment
for preview. Measure `build/index.js` and `build/index_bg.wasm` after the last build.
[`src/manifest.rs`](src/manifest.rs) rejects more than 1,024 files or 16 MiB of public content.

## Response contract

- Prerendered pages serve their pretty path, trailing slash and explicit `index.html` alias
  with the same policy. Missing pages use the site's 404 page. Missing files get a short
  text response. Both return 404.
- `_headers`, `__spa-fallback.html`, server output, hidden files and unknown file types are excluded
  or rejected at build time. Symlinks and special files are refused. Only compiled public entries
  can be selected. Traversal, encoded separators and ambiguous paths reaching Rust are refused.
  WHATWG Request may normalize literal dot segments before user code; there is no path-based
  filesystem access to escape even in that case.
- Rust applies the existing global and page-specific `_headers` rules. Multiple CSP policies are
  combined with commas and header removals are preserved. No page lifts a global header today:
  every page refuses framing. `/remote` uses `no-store` on every alias, without ETags.
- Vite's hashed assets use `public, max-age=31536000, immutable`. Other public files revalidate with
  content ETags. `If-None-Match` supports weak comparison and lists. HEAD retains representation
  headers without bytes, and 304 has no response body. Cloudflare may compress transport bytes;
  identity-encoding tests verify exact Content-Length independently of compression.
- Only GET and HEAD serve files. Other file requests return 405. The Worker handles
  `/get/` redirects to installers, `/api/count`, `/api/legal`, `/api/admin/*` and
  `/api/account/*`. Unknown API requests return an uncached 404, including relay requests
  that reach this Worker by mistake.
- This uses ordinary Worker request execution rather than Assets hosting. Browser caching reduces
  repeat asset requests; no extra edge cache or cache rule is configured by this implementation.

Cloudflare does not automatically apply an asset `_headers` file to
[Worker-generated responses](https://developers.cloudflare.com/workers/static-assets/headers/),
which is why these rules are explicitly compiled into the Rust response path.

## Deployment

The preview Worker `ghost-web-preview` serves `preview.onghost.dev`. Cloudflare Workers
Builds deploys `ghost-web` from main to `onghost.dev`. Keep the more specific routes in
[the relay configuration](../relay/wrangler.toml) for `/api/remote/*`, `/mcp*` and the
bot discovery endpoints under `/.well-known/`. Keep the routes for older copies described
in [the naming guide](../../docs/name.md).

Verify the deployed commit, a page, script, font, picture, missing file, HEAD and security
headers. Check that `/api/remote/v1/health` reaches the relay. After [Publish](../../docs/releases.md)
updates the catalog and server checksums, verify the next deployment too. Compare
`/download` and `/server-release.txt` with the new release.
