# ccusage-dashboard

**Where did all those tokens go?**

`ccusage-dashboard` turns [ccusage](https://github.com/ccusage/ccusage) into one
calm, readable localhost page: token totals for today, 7 days, 30 days and all
time; an interactive calendar for any day or date range; cost estimates;
trends; a chart that stays useful without the cache-read flood; and a
drill-down for every model.

It is deliberately small: Python standard library, vanilla JS/CSS, no build
step, no database, no telemetry, no external assets. Everything stays on your
machine unless you decide to expose it.

| Dark | Light |
| --- | --- |
| ![dashboard, dark theme](docs/screenshot.png) | ![dashboard, light theme](docs/screenshot-light.png) |

## Quick start

Pick whichever fits your setup. All options open
<http://127.0.0.1:11436> by default.

### Docker Compose

Bundles Python, Node and the pinned `ccusage@20.1.3`. Edit the mount paths in
`docker-compose.yml` if your agent data lives elsewhere.

```sh
docker compose up -d --build
docker compose logs -f ccusage-dashboard
```

### Nix

Flake packages `python3` and `ccusage` from pinned nixpkgs. No global npm or
Python setup needed.

```sh
nix run github:Luvrok/ccusage-dashboard
```

NixOS and Home Manager modules are included; see [INSTALL.md](INSTALL.md).

### Python directly

Requires Python 3.10+ and `ccusage` 20.x.

```sh
npm install -g ccusage@20.1.3   # if it is not installed yet
./server.py                     # or: python3 server.py --ccusage /path/to/ccusage
```

If `ccusage` is missing or fails, the page shows a clear error banner with a
retry button instead of failing silently. More deployment recipes (systemd user
unit, reverse proxy, Podman note) are in [INSTALL.md](INSTALL.md).

## What you get

- **Today, 7 days, 30 days, all time**: total tokens, estimated cost, an
  input / output split bar and a trend against the previous period on the same
  line as the cost (Today vs yesterday, 7 days vs last week, 30 days vs the
  prior 30 days; All time shows average tokens per active day). Click a card
  to choose the period used by the chart and model panel.
- **Calendar picker**: `Pick date` in the header opens an interactive month
  calendar with `Day` and `Range` modes. Day picks any day; Range picks a start
  and end day (even across months). A custom day shows hourly bars, 2–7 days
  show 4-hour buckets, and longer ranges show daily bars with the 7-day
  average. Models and the model dialog follow the selected day/range; clicking
  a top card clears the custom selection. Days without hourly coverage
  fall back to daily bars with a subtitle note.
- **Provider filter**: `All providers` plus the service providers behind the
  requests, such as `opencode-go`, `opencode`, `llama-swap`, `rustingstrata`,
  `openrouter` and `google`. A provider is who serves the request, not the
  client: `opencode` and `pi` are clients, and the same provider (for example
  `llama-swap`) merges across both. ccusage itself only exposes per-agent
  usage (`opencode`, `pi`), so the server reads OpenCode's local SQLite
  database and pi's session files read-only to attribute each agent's usage to
  its `providerID`, scaled to the ccusage totals for each day and model. Usage
  with no provider record lands in an `unknown` bucket.
- **A chart sized by total tokens**: bar heights include cache reads (often
  ~99% of volume) and cache writes, matching the metric cards and tooltips.
  Bars are stacked by provider, each segment covering that provider's
  input + output + cache read + cache write, with a legend under the chart
  title; with one provider selected, bars stack by model instead (same
  largest-first order, stable model colours, legend shows models). Model
  names are shown without client markers (`[pi] `, `:pi`, `:Thinking`) so
  the same model via different clients is one segment. The
  chart follows the selected top card or calendar pick: Today and
  a single custom day are 24 hourly bars, 7 days and custom ranges up to 7
  days are 42 or fewer four-hour buckets, and 30 days, all time and longer
  custom ranges are daily bars with a 7-day rolling average line. The hover
  tooltip still shows input, output, cache read, cache write, total tokens,
  requests (hourly), cost (daily) and the provider breakdown in each
  provider's stable colour; with one provider selected it also lists the
  bar's models in their stable colours. Hourly buckets come from OpenCode and
  pi timestamps; days without hourly data fall back to daily bars and say so
  in the subtitle.
- **Model stats on click**: tokens, share, trend, cost, active days, peak,
  input / output split, and a 30-day input+output sparkline. Totals still
  count cache normally.
- **Sparklines in every period card**: a compact daily input+output trend next
  to the big number.
- **Provider dropdown**: a custom keyboard-accessible menu rather than a
  native select; options follow the provider filter above.
- **Activity heatmap**: GitHub-style calendar of input + output following the
  selected provider, with its own `7d` / `30d` / `all` buttons and the active
  period + date range in the header. 7 and 30 days show only that window; all
  time covers full history. Hover shows input+output, cache, total and cost.
- **Rhythm**: weekday × local-hour heatmap built from OpenCode and pi
  timestamps (input+output and requests per cell), also filtered by provider,
  with its own `7d` / `30d` / `all` buttons and period + date range in the
  header. 7 and 30 days are sums over those days; all is full history.
- **Insights**: all-time longest active streak, average input+output and cost
  per active day, peak day, busiest weekday and active days in the last 30,
  laid out in a full-width row with aligned typography.
- **Grid layout**: CSS grid with fixed 12 px gaps; the chart and model panels
  share a compact height, Activity and Rhythm split the next row 50/50, and
  Insights spans the full width underneath.
- **Dark and light themes**: follows your system preference on first load; an
  icon toggle in the header switches immediately and remembers your choice.
- **Localhost and bounded disk use**: the server runs ccusage at most once per
  60 seconds, caches the snapshot in memory and writes nothing to disk.
  ccusage only keeps its fixed pricing cache under `~/.cache/ccusage`.
- **Low dependency surface**: Python standard library only (including
  `sqlite3` for the OpenCode provider lookup), zero third-party Python
  packages, zero npm packages in the app, no frontend build. The only moving
  part is `ccusage`, pinned in the Dockerfile and by `flake.lock`.

The interface uses `Noto Sans` for text and `JetBrains Mono` for numbers, the
same fonts as the author's desktop, with sensible fallbacks. Nothing is
downloaded by the page; install those fonts locally for the exact look.

## Configuration

| flag | environment | default | description |
| --- | --- | --- | --- |
| `--host` | `HOST` | `127.0.0.1` | bind address |
| `--port` | `PORT` | `11436` | listen port |
| `--ccusage` | `CCUSAGE_BIN` | `ccusage` | path to the ccusage binary |
| `--ttl-seconds` | `CACHE_TTL_SECONDS` | `60` | how long a snapshot stays in memory |
| `--allowed-hosts` | `ALLOWED_HOSTS` | loopback names + bind host | extra comma-separated `Host` names |
| `--local-providers` | `LOCAL_PROVIDERS` | auto from OpenCode config and pi `models.json` | extra provider IDs treated as local/free |

Provider attribution reads OpenCode's database read-only from
`${OPENCODE_DATA_DIR:-$XDG_DATA_HOME/opencode}/opencode.db` (falling back to
`opencode-stable.db`). `OPENCODE_DB` can point to a specific database file.
pi attribution reads `~/.pi/agent/sessions` (or `PI_AGENT_DIR`) read-only,
using only assistant messages' provider, model, timestamp and usage; message
text is never stored, returned, or logged. The same `OPENCODE_DATA_DIR` variable is also used by
ccusage; daily totals and costs come from ccusage directly.

Local providers are detected from OpenCode's config (`OPENCODE_CONFIG`,
`OPENCODE_CONFIG_DIR`, or `~/.config/opencode/opencode.json`/`.jsonc`) and
from pi's `models.json`: a provider whose `baseURL` is loopback (`localhost`,
`127.*`, `::1`, `*.local`) or whose name contains `(local)`. Their models are marked "no price" and cost 0
even when the model name matches a priced model in LiteLLM; a model served
only locally is removed from the day cost estimate. `--local-providers` /
`LOCAL_PROVIDERS` adds or overrides provider IDs for setups where the config
is not readable (for example in Docker).

Endpoints: `GET /`, `GET /api/usage`, `GET /healthz`. Only `GET` and `HEAD` are
accepted.

## Data and disk use

- One `ccusage --json --all --by-agent` call at most per TTL. Reloading within
  the window serves the cached snapshot and does not spawn ccusage again.
- The server writes no files and keeps no history. The OpenCode lookup is a
  fixed read-only SQLite query (`mode=ro`, `PRAGMA query_only=ON`) and the pi
  lookup reads only provider/model/timestamp/usage fields from session files;
  their results are merged with the ccusage snapshot in memory. They return
  provider/model day totals, per-day hourly buckets (provider and per-model)
  for every day with timestamps (hourly/4-hour charts and 7d/30d Rhythm) and
  all-time weekday/hour
  aggregates; message text is never stored, returned, or logged. ccusage itself maintains a fixed
  pricing cache under `~/.cache/ccusage/http-cache` (about 13 MB, rewritten in
  place).
- Cost is a ccusage estimate from LiteLLM pricing. Unpriced/local models count
  in tokens and are marked "no price" in the model table/dialog; they are
  excluded from the cost total. Top cards show only the estimated cost.
- All totals, costs and model rankings include cache read/write tokens; chart
  bar heights and provider segments include them, while meters and heatmaps
  show input+output only. Cache categories remain in hover tooltips and total
  token counts.

## Security

Read [SECURITY.md](SECURITY.md) for the audit and threat model. Defaults are
localhost-only with `Host` validation, a strict CSP, exact static allowlists and
no authentication. If you expose it publicly, put it behind a reverse proxy
with TLS and authentication; see [INSTALL.md](INSTALL.md) for an Nginx example.

## Development

```sh
python3 -m py_compile server.py
node --check app.js
node --check theme.js
./server.py --port 11436
```

No build step and no npm runtime dependencies for the page. `nix develop`
drops you into a shell with Python 3 and ccusage.

## Project layout

```
server.py                 HTTP server, ccusage runner, TTL cache, validation
index.html                single page markup
app.js                    page state, charts, dialogs, theme toggle
theme.js                  early theme selection (system preference / saved)
style.css                 grid layout, dark and light palettes
favicon.svg               page icon
ccusage-dashboard.service sample systemd user unit
Dockerfile                standalone image with Python and ccusage
docker-compose.yml        local compose example with OpenCode/pi data mounts
flake.nix + flake.lock    Nix package, app, dev shell, NixOS/Home Manager modules
nix/module.nix            NixOS module (services.ccusage-dashboard)
nix/home.nix              Home Manager module (services.ccusage-dashboard)
docs/screenshot.png       README dark screenshot
docs/screenshot-light.png README light screenshot
INSTALL.md                installation, reverse proxy and troubleshooting
SECURITY.md               security audit and deployment notes
```

## License

MIT - see [LICENSE](LICENSE).
