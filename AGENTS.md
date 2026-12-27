# AGENTS.md

Guide for agents working on `ccusage-dashboard`, a standalone localhost
dashboard for [`ccusage`](https://github.com/ccusage/ccusage) token usage.
The author's dotfiles (`~/HOME/infra/dotfiles`) enable the Home Manager module
as a user service on the desktop; deployment config lives there.

UI, code comments, docs and commit messages are in English. Keep the page
vanilla: no build step, no frontend dependencies, no third-party Python
packages. Only `ccusage` is an external runtime dependency.

## Map

- `server.py` - Python stdlib HTTP server, `ccusage` runner, TTL cache,
  OpenCode SQLite reads, provider/local-provider attribution, API, security.
- `index.html` - single-page markup, panels and controls.
- `app.js` - all frontend state and rendering: cards, chart, models, dialog,
  Activity heatmap, Rhythm, Insights, provider menu, tooltips, calendar
  date/range picker (`Pick date`, Day/Range modes, custom selection).
- `style.css` - dark/light variables, grid layout, components.
- `theme.js` - early theme choice before CSS paints (localStorage key
  `ccusage-dashboard-theme`; follows system preference until manually set).
- `README.md` - public overview, features, config, data notes.
- `INSTALL.md` - Docker/Compose, Nix/NixOS/Home Manager, systemd, reverse proxy,
  troubleshooting.
- `SECURITY.md` - security model and audit notes.
- `docs/screenshot.png`, `docs/screenshot-light.png` - README screenshots.
- `flake.nix`, `flake.lock`, `nix/module.nix`, `nix/home.nix` - Nix package and
  modules.
- `Dockerfile`, `docker-compose.yml`, `ccusage-dashboard.service` - deployment.

## Data flow and contracts

- `GET /api/usage` runs `ccusage --json --all --by-agent` at most once per TTL
  (`--ttl-seconds`, default 60 s) and caches the snapshot in memory. Fixed argv,
  no shell; request data never reaches it. Only `GET` and `HEAD` exist.
- Provider attribution splits each ccusage agent day by the service provider
  behind each model (a provider is who serves the request, not the client:
  `opencode` and `pi` are clients). OpenCode shares come from a fixed
  read-only SQLite query against its database (`OPENCODE_DB`, or
  `${OPENCODE_DATA_DIR:-$XDG_DATA_HOME/opencode}/opencode.db`, falling back to
  `opencode-stable.db`); pi shares come from session files (`PI_AGENT_DIR`, or
  `~/.pi/agent/sessions`) using only assistant messages' provider, model,
  timestamp and usage. Shares are scaled to the ccusage daily/model totals so
  provider-filtered sums match the top-level totals, and slices for the same
  provider across clients merge into one. Usage with no provider record lands
  in an `unknown` bucket. Only fixed SQL and fixed session fields; message
  text is never stored, returned, or logged, and request data is never
  interpolated.
- The same rows produce:
  - `hourly`: per local day/provider hourly `input`, `output`, `cacheRead`,
    `cacheWrite`, `requests` arrays plus per-model hourly buckets (same
    categories) for every day with timestamps; model names are normalized
    by stripping client markers (`[pi] ` prefix, `:pi`/`:Thinking` suffixes)
    and grouping case-insensitively — presentation only, attribution still
    matches raw names;
  - `rhythm`: per provider all-time weekday (Monday = 0) x local hour arrays
    of `tokens` (input + output) and `requests`.
- Hourly views (Today, 7 days, short custom ranges) fall back to daily bars
  with a subtitle note when any day with daily tokens lacks hourly data.
- Local providers (loopback `baseURL` such as `localhost`, `127.*`,
  `::1`, `0.0.0.0`, `host.docker.internal`, `*.local`, or `(local)` in the
  configured name) have cost 0 and models marked `missingPricing` / "no price",
  even when a local model name collides with a priced LiteLLM model. A model
  used only by local providers has its ccusage cost removed from day and total
  estimates. Detection reads OpenCode config (`OPENCODE_CONFIG`,
  `OPENCODE_CONFIG_DIR`, or `~/.config/opencode/opencode.json`/`.jsonc`) and
  pi's `models.json`; `--local-providers` / `LOCAL_PROVIDERS` adds/overrides
  IDs where config is not readable (e.g. Docker). Read-only config parsing;
  never expose or log config contents.
- Metric cards (`today`, `week`, `month`, `all`) select `selectedWindow`,
  which drives both the chart and the Models panel. Do not bring back the old
  separate chart range buttons.
- The `Pick date` button in the masthead opens the interactive month calendar
  (`#date-popover`, rendered by `renderDatePicker`):
  - `Day` mode: clicking a day applies a single-day custom selection and
    closes the picker;
  - `Range` mode: click a start day, then an end day (months can be changed
    between clicks); the order is normalized and the picker closes;
  - future days and next-month navigation past today are disabled; Escape and
    outside clicks close the picker; month navigation is Monday-first;
  - a custom selection sets `state.selectedWindow = 'custom'` and
    `state.customRange = { start, end }`; top metric cards become inactive,
    the date button becomes active with the selected label, and clicking any
    top card clears `customRange` and returns to the preset.
  - `periodSpec('custom', ...)`, `windowDays`, `rangeLabel`, `selectionTitle`
    and `openModelDialog` all understand custom day/range; previous-period
    trend is the immediately preceding equal-length range.
- Chart modes follow `selectedWindow` (and custom range length):
  - `today` and a custom single day -> 24 hourly bars;
  - `week` and custom ranges of 2–7 days -> four-hour buckets;
  - `month`, `all` and custom ranges > 7 days -> daily bars with 7-day
    rolling average.
  Hourly/4-hour bars need hourly coverage for the selected scope;
  if any day with daily tokens lacks hourly data, fall back to daily bars with
  `no hourly timestamps` in the subtitle. Hourly tooltips show input, output,
  cache read/write, total and requests; daily tooltips show cost instead of
  requests (hourly cost is not invented).
- Activity and Rhythm each have their own independent `7d` / `30d` / `all`
  buttons (not a dropdown), default `30d`; their subtitles always show the
  provider scope, period and date range. Rhythm `7d`/`30d` sums weekday/hour
  buckets from `hourly` in that range; `all` uses the all-time aggregate.
- Cache read/write tokens count in totals, costs and model rankings. The main
  chart bar height and 7-day average include total tokens (cache read/write);
  bars are stacked by provider, each segment covering that provider's
  input + output + cache read + cache write (so segments sum to the bar
  height), ordered largest-first with a legend; with one provider selected,
  bars stack by model instead (normalized names grouped case-insensitively,
  stable model colours, legend shows models), falling back to one
  provider-coloured segment when a bar has no model data. Meters, heatmap
  colors and Insights still exclude cache. Cache remains in hover tooltips
  (both cache rows always shown, even when zero).
- Provider filter has `all` plus service-provider buckets (legacy UUID provider
  IDs collapse to `legacy`). When `all` is selected, provider breakdowns are
  shown where the data supports them.
- UI strings and docs in English; keep the system font stack (`Noto Sans`,
  `JetBrains Mono` and fallbacks). Footer is only the copyright line.
- Security invariants: default bind `127.0.0.1:11436`; `Host` validation
  (`ALLOWED_HOSTS` / `--allowed-hosts`), exact static allowlist, strict CSP and
  security headers, `Cache-Control: no-store`, no writes to disk, no telemetry,
  bounded sanitized error text, no secrets in the public repo.

## Development and verification

Run the server locally:

```sh
python3 server.py --port 11436 --ccusage ccusage
```

Syntax checks after every edit:

```sh
python3 -m py_compile server.py
node --check app.js
node --check theme.js
```

Before calling a UI change done:

1. Restart the running server so static files/API changes are live.
2. Check `/api/usage` has the expected fields and no stale data.
3. Verify in a real browser (Playwright is available in this environment):
   top periods, chart bars/tooltips, Models, provider filter (including pi
   usage attributed to `llama-swap`, and `unknown` when sources are missing),
   calendar Day and Range picks (including cross-month, old day
   fallback, Escape/outside close, future days disabled, model dialog in a
   custom selection), lower `7d/30d/all` buttons and subtitles, light/dark
   themes, widths from 1600 down to 390, and zero console errors.
4. If the visual layout changed, regenerate `docs/screenshot.png` and
   `docs/screenshot-light.png`.
5. Update `README.md`, `INSTALL.md` and `SECURITY.md` in the same commit when
   behavior, options, data access or security changes.
6. Rebuild/verify packaging when runtime files change:

```sh
# stage first: Nix flakes only see tracked/staged files
git add -A
nix build --no-link --print-out-paths .#default

# rootless Podman on this host needs userns=keep-id for 0600 mounts
podman build --network=host -t localhost/ccusage-dashboard:test .
podman run --rm -d --name ccusage-dash-test --userns=keep-id \
  -p 127.0.0.1:11447:11436 -e TZ=Europe/Moscow \
  -e OPENCODE_DATA_DIR=/data/opencode -e PI_AGENT_DIR=/data/pi-agent \
  -e LOCAL_PROVIDERS=llama-swap,rustingstrata \
  -v "$HOME/.local/share/opencode:/data/opencode:ro" \
  -v "$HOME/.pi/agent:/data/pi-agent:ro" localhost/ccusage-dashboard:test
curl -s http://127.0.0.1:11447/api/usage | jq '.hourly | keys | length'
podman rm -f ccusage-dash-test
```

## Gotchas

- `ccusage` is pinned to `20.1.3` in the Dockerfile; Nix uses the nixpkgs
  `ccusage` version pinned by `flake.lock`. Do not assume the two versions are
  identical when comparing JSON output.
- Set `TZ` in container/service environments to the user's zone; daily and
  hourly grouping use local time.
- Docker images need OpenCode's database and pi's agent directory mounted
  read-only for provider attribution; local providers also need either the
  config mounts (`opencode.json`, pi `models.json`) or `LOCAL_PROVIDERS` set.
- pi hourly detail comes only from its session timestamps; don't fabricate
  hourly cost/usage for it.
- The calendar picker and custom day/range selection are client-side only:
  `/api/usage` takes no date parameters; filter the cached snapshot in the
  browser so switching days/ranges does not refetch ccusage.
- Keep demo/screenshot data safe: no hostnames, IPs, tokens, keys or private
  domains in files or commits. Use the git identity from config; no AI
  co-author lines.
- If code and docs disagree, the code is authoritative: fix the matching doc.
