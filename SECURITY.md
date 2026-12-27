# Security audit

Scope: the `ccusage-dashboard` web server, its API and the single-page client.
Last reviewed: 2026-12-20.

The dashboard is a read-only reporting UI. It does not write to a database and
has no login system. The main risks for a self-hosted instance are unintended
exposure of local usage data and denial of service; injection and XSS were also
reviewed.

## Threat model

- **Local default**: binds `127.0.0.1` only. Anyone who can reach the port can
  read aggregate token usage, model names and estimated cost. No prompts,
  session IDs, file paths, API keys or source code are included in the API.
- **Public exposure** is the operator's decision. There is no authentication or
  rate limiting in the app; use a reverse proxy with TLS + auth (see
  `INSTALL.md`) and restrict `ALLOWED_HOSTS` to your public hostname.
- **Trusted input**: data comes from the local `ccusage` executable. The
  operator controls which binary `--ccusage` points to. If an attacker can
  modify the data ccusage reads, the UI still treats it as untrusted strings.

## Implemented controls

### Injection

- **SQL**: there is no request-driven SQL and no query built from user input.
  The provider filter needs per-provider attribution, so the server runs one
  fixed, constant SQL query against OpenCode's local `opencode.db` (opened
  read-only with `mode=ro` and `PRAGMA query_only=ON`) using Python's standard
  `sqlite3` module. The database path comes only from operator environment
  (`OPENCODE_DATA_DIR` / `OPENCODE_DB`), never from HTTP input. Token counts
  are coerced to integers, names are cleaned, and the connection is closed
  immediately. pi attribution reads session files from `PI_AGENT_DIR`
  (`~/.pi/agent/sessions` by default) read-only, taking only assistant
  messages' provider, model, timestamp and usage numbers; message text is
  never stored, returned, or logged. Pointing both sources at missing paths degrades attribution to
  an `unknown` bucket.
- ccusage itself is run as `ccusage --json --all --by-agent` and its JSON is
  validated before use.
- Local provider detection reads OpenCode's config (`OPENCODE_CONFIG`,
  `OPENCODE_CONFIG_DIR` or `~/.config/opencode/opencode.json`/`.jsonc`) and
  pi's `models.json` as read-only JSON. Only provider keys and `baseURL`
  hosts are inspected to spot loopback endpoints; config contents are never
  returned by the API or logged. `LOCAL_PROVIDERS` overrides the result.
- **No command injection**: ccusage is launched with `subprocess.run` and a
  fixed argument list, `shell=False`. No request data reaches the command line
  or the SQLite query.
- **Path traversal**: static files are served from an exact allowlist (`/`,
  `/index.html`, `/app.js`, `/style.css`, `/favicon.svg`). The URL path is
  looked up in that map; query strings are ignored; there is no `..` join or
  directory listing. Unknown paths return `404`.
- **Host header / DNS rebinding**: the `Host` header must match the allowlist:
  `localhost`, `127.0.0.1`, `::1`, the bind host when it is not a wildcard, and
  extra names from `--allowed-hosts` / `ALLOWED_HOSTS`. Anything else receives
  `403 {"error":"host not allowed"}`. Binding defaults to loopback and a
  non-loopback bind warns about the missing auth.
- **Methods**: only `GET` and `HEAD` are implemented. `POST`, `PUT`, `PATCH`,
  `DELETE` and `OPTIONS` return `405` with `Allow: GET, HEAD`.

### XSS

- **CSP**: `default-src 'self'; script-src 'self'; style-src 'self'
  'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self';
  object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors
  'none'`. No inline scripts, no external origins, no `eval`. Inline styles are
  required for dynamic bar widths/heights only; values are generated numbers,
  not raw strings.
- **Output escaping**: every string that enters the DOM through `innerHTML`
  goes through `esc()` (`&`, `<`, `>`, `"`, `'`). Dynamic model and agent names
  are inserted as escaped text and as escaped `title` / `data-*` attributes.
  Elements that only contain plain text (`dialogTitle`, `modelLabel` text,
  `statusText`, error banner text) use `textContent` or escaped templates.
- **Server-side normalisation**: model and provider names from ccusage and
  the OpenCode database are stripped of non-printable characters, joined to one
  line and truncated to 100–200 characters before leaving the API. Dates are
  validated against `YYYY-MM-DD`; numeric fields are coerced with safe
  converters. The API never reflects arbitrary request data in its responses.

### Headers and information disclosure

Every response includes:

- `Content-Security-Policy` (above)
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: no-referrer`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Resource-Policy: same-origin`
- `Cache-Control: no-store`
- No CORS headers; cross-origin browser reads are blocked by the same-origin
  policy, and Host validation blocks DNS rebinding.
- `Server` header reports only `ccusage-dashboard`; Python version is not
  disclosed.

Error messages are limited to the ccusage failure reason (including the binary
path if it was not found, which is local configuration), not stack traces.

### Resource use and logging

- **Bounded subprocesses**: one lock and one in-memory snapshot per server;
  at most one ccusage process per TTL (60 s default). Repeated/concurrent
  requests reuse the cache or wait for the single refresh. Timeout is 90 s and
  the handler has a 15 s socket timeout.
- **No disk writes by the server**: no state, sessions, uploads or logs on disk.
  Logs go to stderr with control characters removed and lines truncated to 300
  characters.
- **Bounded payloads**: only compacted daily fields are sent (token counts,
  costs, model and provider names); API response size scales with the number of
  days and models, not with user input.
- **No request body parsing**: no JSON/XML uploads or form endpoints.

## Operational recommendations

- Keep the default `127.0.0.1` bind. For remote access prefer a VPN or an
  authenticating reverse proxy with TLS rather than exposing port `11436`.
- Run behind a reverse proxy that handles TLS, authentication and connection
  limits; the app itself has no rate limiting. The Docker image runs as a
  non-root user (`dashboard`); the quoted Nix modules use `NoNewPrivileges`,
  `PrivateTmp` and `ProtectSystem = "strict"`.
- Mount host agent data read-only into Docker (`:ro`) and pass only the
  directories the dashboard needs.
- Keep `ALLOWED_HOSTS` narrow. If a proxy forwards the public hostname, add that
  hostname; if it rewrites `Host` to `127.0.0.1:11436`, no extra host is needed.
- Update the pinned `ccusage` version intentionally after reviewing upstream
  changes; the pricing cache under `~/.cache/ccusage` is maintained by ccusage.
- Report security issues privately through the repository's GitHub security
  advisory channel rather than a public issue with exploit details.

## Verified behaviours

Checked locally against a running instance:

- `Host: evil.example` → `403`; `Host: localhost:11436` and
  `Host: 127.0.0.1:11436` → `200`.
- `POST /api/usage` → `405` with security headers.
- `/../server.py`, `/%2e%2e/server.py`, `/nope` → `404`.
- Missing `ccusage` binary → `502` JSON error and an English banner in the page.
- Second `/api/usage` request within the TTL → `cached: true`, no ccusage run.
- Model and provider names containing `<script>` markup are escaped in the
  rendered page and dialog.
- The calendar picker, custom day/range selection, provider filter, chart
  modes and lower heatmap periods are entirely client-side: `/api/usage` has
  no request parameters, and the browser filters the cached snapshot without
  sending dates, model names or provider choices to the server.
- Provider attribution: fixed read-only query against OpenCode's SQLite
  database plus read-only pi session fields; with both sources missing the
  server falls back to an `unknown` bucket. With the data mounted read-only
  in Docker (Podman `--userns=keep-id`) and in the Nix package, the provider
  list includes `opencode-go`, `opencode`, `llama-swap`, `rustingstrata` and
  the other detected providers (clients `opencode` and `pi` are not
  providers); provider token sums equal the ccusage daily totals. Rhythm and
  the hourly/4-hour charts use the same rows (per-day hourly buckets by
  provider and by model for every day with timestamps and all-time
  weekday/hour aggregates only,
  no message text); activity heatmap and insights are derived from the cached
  daily snapshot. Local providers
  detected from loopback `baseURL`/`(local)` config entries (or
  `LOCAL_PROVIDERS`) get cost 0 and "no price" model entries: `llama-swap`
  local `inkling` no longer inherits LiteLLM's paid `inkling` price, and the
  all-providers cost total drops by the removed local-only model cost.
