# ccusage-dashboard

A small single-page, localhost-first dashboard for
[ccusage](https://github.com/ccusage/ccusage) token usage. It reads usage
through the `ccusage` CLI and renders one page with periods, trends, a daily
chart, a provider filter and per-model stats. No database, no frontend build
step, no external assets.

![dashboard screenshot](docs/screenshot.png)

## Features

- **Four periods**: Today, 7 days, 30 days and All time. Each card shows total
  tokens, estimated cost, input/output/cache breakdown and a trend against the
  previous period (Today vs yesterday, 7 days vs last week, 30 days vs the
  prior 30 days; All time shows average tokens per active day).
- **Provider filter**: `all`, `opencode`, `pi` (any agents ccusage detects).
  ccusage exposes usage split by agent via `--by-agent`; its JSON does not carry
  the API provider of a model, so the agents are presented as providers.
- **Chart without cache reads**: cache reads usually account for ~99% of the
  volume, so the stacked bars show input, output and cache writes, with a
  7-day rolling average line. Cache reads remain in the cards, the model table
  and the hover tooltip. Ranges: 30 days, 90 days, all time.
- **Model table**: tokens, share and cost for the selected period. Clicking a
  model opens a stats dialog: tokens, share, trend, cost, active days, period
  peak, token structure and a 30-day sparkline excluding cache reads.
- **Live data, bounded disk use**: the server runs `ccusage --json --all
  --by-agent` at most once per 60 seconds (in-memory cache) and writes nothing
  to disk. ccusage keeps only its fixed pricing cache in `~/.cache/ccusage`.
- **Grid layout**: CSS grid, fixed 12 px gaps; on desktop the chart and model
  panels share the same height and the table scrolls inside its panel.
- **Fonts**: uses the same system fonts as the author's desktop: `Noto Sans`
  for UI text and `JetBrains Mono` for data (with fallbacks). Install those
  fonts locally for the exact look; nothing is downloaded by the page.

## Quick start

Requirements: Python 3.10+ (standard library only) and `ccusage` 20.x.

```sh
# install ccusage if you do not have it yet
npm install -g ccusage@20.1.3

# run from the repository root
./server.py
# or: python3 server.py --ccusage /path/to/ccusage
```

Open <http://127.0.0.1:11436>. If `ccusage` is missing or fails, the page shows
an error banner explaining what happened instead of failing silently.

Other ways to install and run it — Docker, Docker Compose, Nix flake, systemd
user service and exposing it through a reverse proxy — are in
[INSTALL.md](INSTALL.md).

## Configuration

| flag | env | default | description |
|---|---|---|---|
| `--host` | `HOST` | `127.0.0.1` | bind address |
| `--port` | `PORT` | `11436` | listen port |
| `--ccusage` | `CCUSAGE_BIN` | `ccusage` | path to the ccusage binary |
| `--ttl-seconds` | `CACHE_TTL_SECONDS` | `60` | how long a snapshot stays in memory |
| `--allowed-hosts` | `ALLOWED_HOSTS` | `localhost,127.0.0.1,::1` + bind host | extra comma-separated `Host` names allowed |

Endpoints: `GET /` (single page), `GET /api/usage` (cached JSON snapshot),
`GET /healthz` (liveness). Only `GET` and `HEAD` are accepted; anything else
returns `405`.

## Data and disk use

- The server queries `ccusage --json --all --by-agent`, validates and compacts
  the output in memory, and caches it for `--ttl-seconds`. Reloading the page
  within that window returns the cached snapshot and does not spawn ccusage.
- The server writes no files. It is not a database and keeps no history.
- ccusage itself refreshes a fixed pricing cache with two files under
  `~/.cache/ccusage/http-cache` (about 13 MB, rewritten in place). `npx`-based
  installs also use `~/.npm/_npx`; the Docker image and Nix package install
  ccusage directly.
- Costs are ccusage estimates from LiteLLM pricing. Local/unpriced models are
  shown in tokens and marked "no price"; they are excluded from the cost sum.

## Security

See [SECURITY.md](SECURITY.md) for the threat model and audit notes. The
defaults are localhost-only with Host header validation, a strict CSP and no
authentication. If you expose the dashboard publicly, put it behind a reverse
proxy with TLS and authentication; do not bind it directly to a public
interface without that.

## Development

```sh
python3 -m py_compile server.py
node --check app.js
./server.py --port 11436
```

No build step, no npm runtime dependencies for the page. The Nix development
shell provides Python 3 and ccusage:

```sh
nix develop
```

## Project layout

```
server.py                 HTTP server, ccusage runner, TTL cache, validation
index.html                single page markup
app.js                    page state, charts, dialogs, client formatting
style.css                 grid layout and theme
favicon.svg               page icon
ccusage-dashboard.service sample systemd user unit
Dockerfile                standalone image with Python and ccusage
docker-compose.yml        local compose example with OpenCode/pi data mounts
flake.nix                 Nix package, app, dev shell, NixOS/Home Manager modules
nix/module.nix            NixOS module (services.ccusage-dashboard)
nix/home.nix              Home Manager module (services.ccusage-dashboard)
docs/screenshot.png       README screenshot
INSTALL.md                installation and deployment guide
SECURITY.md               security audit and deployment notes
```

## License

MIT — see [LICENSE](LICENSE).
