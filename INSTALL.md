# Installation and deployment

The dashboard is one Python file plus static assets. Everything below runs it
on `127.0.0.1:11436` by default. Pick one option.

## 1. Docker Compose (recommended for self-hosting)

The image includes Python 3, Node.js and `ccusage@20.1.3`; nothing is installed
on the host. The example compose file mounts the OpenCode and pi-agent data
directories read-only and keeps ccusage's pricing cache in a named volume.

```sh
cp docker-compose.yml docker-compose.yml.local   # optional, then edit paths
docker compose up -d --build
docker compose logs -f ccusage-dashboard
```

Open <http://127.0.0.1:11436>.

Edit `docker-compose.yml` if your config lives elsewhere:

- `~/.local/share/opencode` → `/data/opencode:ro` with `OPENCODE_DATA_DIR=/data/opencode`
- `~/.pi/agent` → `/data/pi-agent:ro` with `PI_AGENT_DIR=/data/pi-agent`
- If you do not use pi-agent, remove that mount and env variable.
- The OpenCode directory contains `opencode.db` and is read by ccusage plus
  (read-only, for the provider filter) by the dashboard itself. The mount must
  be readable by the container user; keep `:ro`.
- Local providers (`llama-swap`, `rustingstrata`, any loopback endpoint) are
  cost 0 / "no price". Detection reads OpenCode's config and pi's
  `models.json` (pi's comes from the pi-agent mount above; OpenCode's config
  is the optional mount below); in Docker either mount them or set
  `LOCAL_PROVIDERS`:
  ```yaml
  environment:
    LOCAL_PROVIDERS: "llama-swap,rustingstrata"
  volumes:
    - "${HOME}/.config/opencode/opencode.json:/home/dashboard/.config/opencode/opencode.json:ro"
  ```
  Mounting is optional; without it, local models whose names collide with
  priced LiteLLM models can show a fake cost.
- ccusage also auto-detects other supported agents (Claude Code, Codex, etc.)
  from their usual home directories. Mount those read-only under
  `/home/dashboard/...` if you want them included, or skip them.
- Set `TZ=Europe/Moscow` (or your zone) in the environment so daily grouping
  matches your local day. The default in the compose file is `UTC`.
- Set `ALLOWED_HOSTS=dashboard.example.com` when serving it under a domain
  through a reverse proxy. For plain localhost use `localhost,127.0.0.1`.

The image is built with `tini` as PID 1, runs as an unprivileged `dashboard`
user (uid 1000) and exposes port `11436`. The compose port mapping binds host
loopback only (`127.0.0.1:11436:11436`).

> **Rootless Podman:** user namespaces remap container uid 1000 away from your
> host uid, so bind-mounted `0600` agent files become unreadable (the page
> would show no data). Pass `--userns=keep-id` to `podman run`, or use the
> rootful Docker daemon. If your host uid is not 1000 under Docker, rebuild
> with a matching `useradd --uid`/`--gid` in the Dockerfile or run with
> `user:` after making the cache directory writable.

## 2. Docker directly

```sh
docker build -t ccusage-dashboard .
docker run --rm -p 127.0.0.1:11436:11436 \
  -e ALLOWED_HOSTS=localhost,127.0.0.1 \
  -e TZ=Europe/Moscow \
  -e OPENCODE_DATA_DIR=/data/opencode \
  -v "$HOME/.local/share/opencode:/data/opencode:ro" \
  -v ccusage-cache:/home/dashboard/.cache/ccusage \
  ccusage-dashboard
```

Add `-e PI_AGENT_DIR=/data/pi-agent -v "$HOME/.pi/agent:/data/pi-agent:ro"`
if you use pi-agent.

## 3. Nix flake

`flake.nix` provides a package that bundles both runtime dependencies:
`python3` and `ccusage` from nixpkgs. No global npm or Python setup is needed.

```sh
nix run . -- --port 11436
# or from Git:
nix run github:Luvrok/ccusage-dashboard
```

Flake outputs:

- `packages.<system>.default` / `packages.<system>.ccusage-dashboard`
- `apps.<system>.default`
- `devShells.<system>.default`
- `nixosModules.default`
- `homeManagerModules.default`

### NixOS module

```nix
{
  inputs.ccusage-dashboard.url = "github:Luvrok/ccusage-dashboard";

  # in your nixosSystem modules:
  inputs.ccusage-dashboard.nixosModules.default
  {
    services.ccusage-dashboard = {
      enable = true;
      user = "your-user"; # user whose agent data is read
      port = 11436;
      host = "127.0.0.1";
      # allowedHosts = [ "dashboard.example.com" ];
    };
  }
}
```

The module creates a systemd system service running as `user` (set it to your
desktop user so the service can read `~/.local/share/opencode` and
`~/.pi/agent`; the default `root` usually has no agent data).

### Home Manager module

```nix
{
  imports = [ inputs.ccusage-dashboard.homeManagerModules.default ];
  services.ccusage-dashboard = {
    enable = true;
    port = 11436;
    host = "127.0.0.1";
    # allowedHosts = [ "dashboard.example.com" ];
  };
}
```

This runs as a systemd user service under your logged-in user.

## 4. systemd user service without Nix

Requires `python3` and `ccusage` in the user manager's `PATH`.

```sh
mkdir -p ~/.config/systemd/user
cp ccusage-dashboard.service ~/.config/systemd/user/
# if the project is not at ~/HOME/projects/ccusage-dashboard, edit ExecStart first
systemctl --user daemon-reload
systemctl --user enable --now ccusage-dashboard.service
journalctl --user -u ccusage-dashboard -f
```

## 5. Direct Python

```sh
npm install -g ccusage@20.1.3   # if not already installed
python3 server.py --port 11436 --ccusage "$(command -v ccusage)"
```

Useful options:

```sh
python3 server.py --host 127.0.0.1 --port 11436
python3 server.py --ttl-seconds 60
python3 server.py --allowed-hosts localhost,127.0.0.1,dashboard.example.com
python3 server.py --ccusage /path/to/ccusage
```

All options can also be set with `HOST`, `PORT`, `CACHE_TTL_SECONDS`,
`CCUSAGE_BIN`, `ALLOWED_HOSTS` and `LOCAL_PROVIDERS`.

## Public hosting (reverse proxy)

The app has no built-in authentication and shows aggregate usage, model names
and estimated cost. Default to localhost. If you must expose it, terminate TLS
and add authentication at a reverse proxy, bind the app to loopback and allow
only the public hostname in `ALLOWED_HOSTS`.

Example Nginx:

```nginx
server {
    listen 443 ssl http2;
    server_name dashboard.example.com;

    ssl_certificate     /etc/letsencrypt/live/dashboard.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/dashboard.example.com/privkey.pem;

    auth_basic "ccusage dashboard";
    auth_basic_user_file /etc/nginx/htpasswd;

    location / {
        proxy_pass http://127.0.0.1:11436;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

With the example above pass `--allowed-hosts dashboard.example.com` /
`ALLOWED_HOSTS=dashboard.example.com`, because the `Host` header remains the
public domain. Alternatively set `proxy_set_header Host 127.0.0.1:11436` to
keep the default loopback allowlist.

Caddy with basic auth works the same way (`reverse_proxy 127.0.0.1:11436`
and `basic_auth`).

Firewall the app port itself; only 80/443 of the proxy should be public.

## Troubleshooting

- **"ccusage not found"** in the page banner: install ccusage (`npm install -g
  ccusage@20.1.3`) or pass `--ccusage /path/to/ccusage`. In Docker the binary
  is `/usr/local/bin/ccusage`; in the Nix package it is bundled automatically.
- **403 host not allowed**: open the dashboard through `localhost`,
  `127.0.0.1` or add the hostname you use to `ALLOWED_HOSTS` /
  `--allowed-hosts`. For Docker with a port mapping this is usually
  `localhost,127.0.0.1`.
- **No data for today / wrong day grouping**: ccusage groups by local timezone.
  Set `TZ` in the container or host environment to your zone.
- **Docker shows an empty dashboard**: mount the agent data directories to
  `/data/opencode` and `/data/pi-agent` (read-only) and set
  `OPENCODE_DATA_DIR` / `PI_AGENT_DIR` accordingly.
- **A local model shows a cost** (for example `llama-swap` -> `inkling`):
  ccusage prices models by name using LiteLLM, and a local model name can
  collide with a priced one. The dashboard zeroes cost and marks "no price" for
  providers detected as local from OpenCode config or pi's `models.json`
  (loopback `baseURL` or `(local)` in the name). If the config is not readable
  (Docker, other user),
  pass `--local-providers llama-swap,rustingstrata` or set `LOCAL_PROVIDERS`.
- **Rhythm panel is empty / hourly chart falls back to daily bars**: hourly
  detail comes from OpenCode's database and pi's session timestamps. If neither
  source is readable for the selected period, Rhythm is empty and Today, 7 days
  or a custom short range show daily bars with a subtitle note. Check that
  `OPENCODE_DATA_DIR` and `PI_AGENT_DIR` point at readable data (see above).
- **Provider list only shows `unknown`**: neither attribution source was
  readable, so usage could not be split by provider. Check that
  `OPENCODE_DATA_DIR` points to the directory containing `opencode.db` and
  `PI_AGENT_DIR` to the pi agent directory, and that the service user can read
  them (use
  `--userns=keep-id` for rootless Podman). You can override the exact file with
  `OPENCODE_DB=/path/to/opencode.db`.
- **Cost is missing for some models**: local models have no LiteLLM price.
  They are counted in tokens and marked "no price".
