#!/usr/bin/env python3
"""Localhost dashboard for ccusage.

The page fetches /api/usage; the server runs ccusage at most once per TTL
(60 s by default) and keeps the snapshot in memory. This process writes
nothing to disk. ccusage itself maintains a fixed pricing cache under
~/.cache/ccusage (two files, rewritten in place).

The only extra read is OpenCode's local SQLite database, opened read-only
with fixed SQL, to split OpenCode usage by provider. If it is unavailable the
provider filter falls back to the ccusage agent split.

Security model: read-only GET/HEAD server, fixed static file allowlist, fixed
ccusage argv without a shell, fixed read-only OpenCode query, in-memory TTL
cache, Host header validation, and no authentication. Run it on loopback or
behind an authenticating reverse proxy. See SECURITY.md.
"""

import argparse
import datetime as dt
import json
import math
import os
import re
import sqlite3
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/theme.js": ("theme.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
}

CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; "
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)

OPENCODE_QUERY = """
SELECT
  json_extract(data, '$.model.providerID'),
  json_extract(data, '$.model.id'),
  json_extract(data, '$.time.created'),
  COALESCE(json_extract(data, '$.tokens.input'), 0),
  COALESCE(json_extract(data, '$.tokens.output'), 0),
  COALESCE(json_extract(data, '$.tokens.reasoning'), 0),
  COALESCE(json_extract(data, '$.tokens.cache.read'), 0),
  COALESCE(json_extract(data, '$.tokens.cache.write'), 0)
FROM session_message
WHERE type IN ('assistant', 'compaction')
  AND json_extract(data, '$.tokens') IS NOT NULL
"""


def as_int(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def as_float(value):
    try:
        return float(value or 0.0)
    except (TypeError, ValueError):
        return 0.0


def clean_label(value, limit=200):
    """Keep model and agent names short, printable, and single-line."""
    if value is None:
        return "unknown"
    text = str(value)
    text = text.replace("\r", " ").replace("\n", " ").replace("\t", " ")
    text = "".join(ch for ch in text if ch.isprintable())
    text = text.strip()[:limit]
    return text or "unknown"


def compact_models(breakdowns):
    models = []
    if not isinstance(breakdowns, list):
        return models
    for item in breakdowns:
        if not isinstance(item, dict):
            continue
        models.append(
            {
                "name": clean_label(item.get("modelName") or "unknown"),
                "input": as_int(item.get("inputTokens")),
                "output": as_int(item.get("outputTokens")),
                "cacheRead": as_int(item.get("cacheReadTokens")),
                "cacheWrite": as_int(item.get("cacheCreationTokens")),
                "cost": as_float(item.get("cost")),
                "missingPricing": bool(item.get("missingPricing", False)),
            }
        )
    return models


def compact_day(row):
    agents = []
    for agent in row.get("agents") or []:
        if not isinstance(agent, dict):
            continue
        agents.append(
            {
                "name": clean_label(agent.get("agent") or "unknown", limit=100),
                "total": as_int(agent.get("totalTokens")),
                "input": as_int(agent.get("inputTokens")),
                "output": as_int(agent.get("outputTokens")),
                "cacheRead": as_int(agent.get("cacheReadTokens")),
                "cacheWrite": as_int(agent.get("cacheCreationTokens")),
                "cost": as_float(agent.get("totalCost")),
                "models": compact_models(agent.get("modelBreakdowns")),
            }
        )
    return {
        "date": str(row.get("period") or ""),
        "total": as_int(row.get("totalTokens")),
        "input": as_int(row.get("inputTokens")),
        "output": as_int(row.get("outputTokens")),
        "cacheRead": as_int(row.get("cacheReadTokens")),
        "cacheWrite": as_int(row.get("cacheCreationTokens")),
        "cost": as_float(row.get("totalCost")),
        "agents": agents,
        "models": compact_models(row.get("modelBreakdowns")),
    }


def provider_label(provider_id):
    name = clean_label(provider_id or "unknown", limit=100)
    # older OpenCode builds stored a generated UUID as providerID; keep the
    # history visible under one readable bucket instead of raw ids
    if UUID_RE.match(name):
        return "legacy"
    return name


def opencode_db_path():
    override = os.environ.get("OPENCODE_DB")
    if override:
        return Path(override)
    data_dir = os.environ.get("OPENCODE_DATA_DIR")
    if data_dir:
        base = Path(data_dir)
    else:
        xdg = os.environ.get("XDG_DATA_HOME")
        base = (Path(xdg) if xdg else Path.home() / ".local" / "share") / "opencode"
    for name in ("opencode.db", "opencode-stable.db"):
        candidate = base / name
        if candidate.is_file():
            return candidate
    return base / "opencode.db"


def load_opencode_provider_usage():
    """Read OpenCode's SQLite database read-only for provider attribution.

    Returns {"days": {date: {model: {provider: {input, output, cacheRead,
    cacheWrite, reasoning}}}}, "rhythm": {provider: {tokens: [168],
    requests: [168]}}} or None when the database is unavailable or
    unreadable. Rhythm cells are indexed by local weekday (Monday = 0) * 24 +
    hour and tokens are input + output only. Only fixed SQL is used; no
    request data reaches the query.
    """
    path = opencode_db_path()
    if not path.is_file():
        return None
    try:
        con = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True, timeout=5)
    except sqlite3.Error:
        return None
    try:
        con.execute("PRAGMA query_only = ON")
        rows = con.execute(OPENCODE_QUERY).fetchall()
    except sqlite3.Error:
        return None
    finally:
        con.close()

    usage = {}
    rhythm = {}
    for provider, model, created, inp, out, reasoning, cache_read, cache_write in rows:
        try:
            created = int(created)
        except (TypeError, ValueError):
            continue
        if created <= 0:
            continue
        try:
            local = dt.datetime.fromtimestamp(created / 1000.0)
        except (OverflowError, OSError, ValueError):
            continue
        values = (
            as_int(inp),
            as_int(out),
            as_int(cache_read),
            as_int(cache_write),
            as_int(reasoning),
        )
        if not any(values):
            continue
        day = local.strftime("%Y-%m-%d")
        pid = provider_label(provider)
        model_map = usage.setdefault(day, {}).setdefault(clean_label(model or "unknown"), {})
        current = model_map.get(pid)
        if current is None:
            model_map[pid] = {
                "input": values[0],
                "output": values[1],
                "cacheRead": values[2],
                "cacheWrite": values[3],
                "reasoning": values[4],
            }
        else:
            for key, value in zip(
                ("input", "output", "cacheRead", "cacheWrite", "reasoning"), values
            ):
                current[key] += value

        rhythm_entry = rhythm.get(pid)
        if rhythm_entry is None:
            rhythm_entry = {"tokens": [0] * 168, "requests": [0] * 168}
            rhythm[pid] = rhythm_entry
        index = local.weekday() * 24 + local.hour
        rhythm_entry["tokens"][index] += values[0] + values[1]
        rhythm_entry["requests"][index] += 1
    return {"days": usage, "rhythm": rhythm}


def allocate_int(total, weights):
    """Split an integer by weights with exact sum (largest remainder)."""
    keys = list(weights)
    out = {key: 0 for key in keys}
    if total <= 0 or not keys:
        return out
    clean = {key: max(0, weights[key]) for key in keys}
    weight_sum = sum(clean.values())
    if weight_sum <= 0:
        return out
    raw = {key: total * clean[key] / weight_sum for key in keys}
    base = {key: int(math.floor(raw[key])) for key in keys}
    remainder = total - sum(base.values())
    order = sorted(
        keys,
        key=lambda key: (raw[key] - base[key], clean[key]),
        reverse=True,
    )
    for key in order[:remainder]:
        base[key] += 1
    return base


def provider_from_agent(agent):
    return {
        "name": agent["name"],
        "total": agent["total"],
        "input": agent["input"],
        "output": agent["output"],
        "cacheRead": agent["cacheRead"],
        "cacheWrite": agent["cacheWrite"],
        "cost": agent["cost"],
        "models": [dict(model) for model in agent.get("models") or []],
    }


def attribute_opencode(agent, db_day):
    """Split one ccusage OpenCode day across OpenCode providers.

    ccusage does not expose providerID, so the per-provider shares come from
    OpenCode's own database and are scaled to the ccusage model/category
    totals for the same local day. That keeps provider-filtered sums equal to
    the ccusage totals while preserving the provider distribution.
    """
    models = agent.get("models") or []
    if not models or not db_day:
        return None

    slices = {}
    reasoning_weights = {}
    mapped_any = False

    def slice_for(name):
        current = slices.get(name)
        if current is None:
            current = {
                "name": name,
                "total": 0,
                "input": 0,
                "output": 0,
                "cacheRead": 0,
                "cacheWrite": 0,
                "cost": 0.0,
                "models": [],
            }
            slices[name] = current
        return current

    for model in models:
        model_name = model["name"]
        db_models = db_day.get(model_name) or {}
        active = {
            provider: values
            for provider, values in db_models.items()
            if any(
                values[key] > 0
                for key in ("input", "output", "cacheRead", "cacheWrite", "reasoning")
            )
        }
        if not active or not any(
            model[key] > 0 for key in ("input", "output", "cacheRead", "cacheWrite")
        ):
            if any(model[key] > 0 for key in ("input", "output", "cacheRead", "cacheWrite")):
                target = slice_for("unknown")
                entry = {
                    "name": model_name,
                    "input": model["input"],
                    "output": model["output"],
                    "cacheRead": model["cacheRead"],
                    "cacheWrite": model["cacheWrite"],
                    "cost": model["cost"],
                    "missingPricing": model["missingPricing"],
                }
                target["models"].append(entry)
                for key in ("input", "output", "cacheRead", "cacheWrite"):
                    target[key] += model[key]
                    target["total"] += model[key]
                target["cost"] += model["cost"]
            continue

        mapped_any = True
        for provider, values in active.items():
            reasoning_weights[provider] = reasoning_weights.get(provider, 0) + as_int(
                values.get("reasoning")
            )

        allocated = {}
        for key in ("input", "output", "cacheRead", "cacheWrite"):
            weights = {provider: values[key] for provider, values in active.items()}
            allocated[key] = allocate_int(as_int(model[key]), weights)

        weights = {
            provider: sum(
                max(0, values[key])
                for key in ("input", "output", "cacheRead", "cacheWrite")
            )
            for provider, values in active.items()
        }
        weight_sum = sum(weights.values())
        costs = {provider: 0.0 for provider in active}
        if weight_sum > 0 and model["cost"]:
            for provider in active:
                costs[provider] = model["cost"] * weights[provider] / weight_sum

        for provider in active:
            allocated_tokens = {
                key: allocated[key].get(provider, 0)
                for key in ("input", "output", "cacheRead", "cacheWrite")
            }
            if not any(allocated_tokens.values()) and not costs[provider]:
                continue
            target = slice_for(provider)
            entry = {
                "name": model_name,
                "input": allocated_tokens["input"],
                "output": allocated_tokens["output"],
                "cacheRead": allocated_tokens["cacheRead"],
                "cacheWrite": allocated_tokens["cacheWrite"],
                "cost": costs[provider],
                "missingPricing": model["missingPricing"],
            }
            target["models"].append(entry)
            for key in ("input", "output", "cacheRead", "cacheWrite"):
                target[key] += allocated_tokens[key]
                target["total"] += allocated_tokens[key]
            target["cost"] += costs[provider]

    if not mapped_any or not slices:
        return None

    # ccusage totalTokens also carries reasoning tokens, which are not part of
    # model breakdown categories; put that difference on the providers that
    # produced it.
    categories_sum = sum(item["total"] for item in slices.values())
    extra = max(0, as_int(agent["total"]) - categories_sum)
    if extra > 0:
        weights = {
            name: reasoning_weights.get(name, 0) or item["total"]
            for name, item in slices.items()
        }
        allocation = allocate_int(extra, weights)
        for name, value in allocation.items():
            slices[name]["total"] += value

    return list(slices.values())


def build_providers_for_day(day, db_day):
    agents = day.get("agents") or []
    providers = []
    opencode_agent = next((a for a in agents if a["name"] == "opencode"), None)
    if opencode_agent is not None:
        attributed = attribute_opencode(opencode_agent, db_day)
        if attributed:
            providers.extend(attributed)
        else:
            providers.append(provider_from_agent(opencode_agent))
    for agent in agents:
        if agent["name"] == "opencode":
            continue
        providers.append(provider_from_agent(agent))
    return providers


def build_snapshot(raw, today):
    db_data = load_opencode_provider_usage() or {}
    db_usage = db_data.get("days") or {}
    rhythm = db_data.get("rhythm") or {}
    days = []
    for row in raw.get("daily") or []:
        if not isinstance(row, dict):
            continue
        period = row.get("period")
        if not isinstance(period, str) or not DATE_RE.match(period):
            continue
        day = compact_day(row)
        day["date"] = period
        day["providers"] = build_providers_for_day(day, db_usage.get(period))
        day.pop("agents", None)
        days.append(day)
    days.sort(key=lambda d: d["date"])
    totals = raw.get("totals") if isinstance(raw.get("totals"), dict) else {}
    unpriced = totals.get("unpricedModels")
    if not isinstance(unpriced, list):
        unpriced = []
    return {
        "today": today,
        "days": days,
        "unpricedModels": [clean_label(name) for name in unpriced],
        "rhythm": rhythm,
    }


class UsageCache:
    def __init__(self, ccusage, ttl):
        self._ccusage = ccusage
        self._ttl = float(ttl)
        self._lock = threading.Lock()
        self._snapshot = None
        self._fetched_mono = None
        self._fetched_wall = None

    def _run(self):
        # Fixed argv, no shell: request data never reaches the command line.
        cmd = [self._ccusage, "--json", "--all", "--by-agent"]
        env = os.environ.copy()
        env.setdefault("CCUSAGE_TELEMETRY_DISABLED", "1")
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=90,
                env=env,
                check=False,
            )
        except FileNotFoundError as exc:
            raise RuntimeError(
                f'ccusage not found: "{self._ccusage}". '
                "Install ccusage (npm install -g ccusage) or pass --ccusage /path/to/ccusage."
            ) from exc
        except PermissionError as exc:
            raise RuntimeError(f'ccusage is not executable: "{self._ccusage}"') from exc
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("ccusage timed out after 90 s") from exc
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout or "").strip().splitlines()
            tail = detail[-1] if detail else f"exit code {proc.returncode}"
            raise RuntimeError(f"ccusage failed: {tail[:300]}")
        try:
            raw = json.loads(proc.stdout)
        except json.JSONDecodeError as exc:
            raise RuntimeError(f"ccusage returned invalid JSON: {exc}") from exc
        if not isinstance(raw, dict) or "daily" not in raw:
            raise RuntimeError("ccusage output has no daily section")
        return raw

    def _body(self, cached, stale, error):
        age = max(0.0, time.monotonic() - self._fetched_mono)
        body = dict(self._snapshot)
        body.update(
            {
                "fetchedAt": int(self._fetched_wall * 1000),
                "cached": cached,
                "stale": stale,
                "error": error,
                "ageSeconds": int(age),
                "expiresIn": max(0, int(self._ttl - age)),
                "ttlSeconds": int(self._ttl),
            }
        )
        return body

    def get(self):
        with self._lock:
            now = time.monotonic()
            if self._snapshot is not None and now - self._fetched_mono < self._ttl:
                return self._body(cached=True, stale=False, error=None)
            error = None
            try:
                raw = self._run()
                snapshot = build_snapshot(raw, dt.date.today().isoformat())
                self._snapshot = snapshot
                self._fetched_mono = time.monotonic()
                self._fetched_wall = time.time()
                return self._body(cached=False, stale=False, error=None)
            except Exception as exc:  # noqa: BLE001 - report any ccusage failure
                error = str(exc) or exc.__class__.__name__
            if self._snapshot is None:
                raise RuntimeError(error)
            return self._body(cached=False, stale=True, error=error)


def host_name(header_value):
    """Extract the hostname from a Host header, including [IPv6]:port."""
    value = (header_value or "").strip().lower()
    if not value:
        return ""
    if value.startswith("["):
        end = value.find("]")
        return value[1:end] if end != -1 else ""
    if ":" in value:
        return value.rsplit(":", 1)[0]
    return value


class Handler(BaseHTTPRequestHandler):
    app_dir = Path(__file__).resolve().parent
    cache = None
    allowed_hosts = {"localhost", "127.0.0.1", "::1"}
    server_version = "ccusage-dashboard"
    sys_version = ""
    timeout = 15

    def version_string(self):
        return self.server_version

    def _host_allowed(self):
        return host_name(self.headers.get("Host")) in self.allowed_hosts

    def _send(self, status, content_type, payload, extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra_headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def _send_json(self, status, obj, extra_headers=None):
        payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send(status, "application/json; charset=utf-8", payload, extra_headers)

    def _handle(self):
        if not self._host_allowed():
            self._send_json(403, {"error": "host not allowed"})
            return
        path = urlsplit(self.path).path
        if path == "/api/usage":
            try:
                self._send_json(200, self.cache.get())
            except Exception as exc:  # noqa: BLE001
                self._send_json(502, {"error": str(exc)})
            return
        if path == "/healthz":
            self._send_json(200, {"ok": True})
            return
        entry = STATIC.get(path)
        if entry is None:
            self._send_json(404, {"error": "not found"})
            return
        name, content_type = entry
        try:
            payload = (self.app_dir / name).read_bytes()
        except OSError:
            self._send_json(500, {"error": f"missing asset: {name}"})
            return
        self._send(200, content_type, payload)

    def do_GET(self):
        self._handle()

    def do_HEAD(self):
        self._handle()

    def _method_not_allowed(self):
        self._send_json(
            405,
            {"error": "method not allowed"},
            {"Allow": "GET, HEAD"},
        )

    do_POST = _method_not_allowed
    do_PUT = _method_not_allowed
    do_PATCH = _method_not_allowed
    do_DELETE = _method_not_allowed
    do_OPTIONS = _method_not_allowed

    def log_message(self, fmt, *args):
        line = fmt % args
        line = CONTROL_RE.sub("?", line)[:300]
        sys.stderr.write("[ccusage-dashboard] %s %s\n" % (self.log_date_time_string(), line))


def env_default(name, fallback):
    value = os.environ.get(name)
    return value if value not in (None, "") else fallback


def main():
    parser = argparse.ArgumentParser(
        description="Serve a localhost usage dashboard on top of ccusage.",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--host", default=env_default("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(env_default("PORT", "11436")))
    parser.add_argument("--ccusage", default=env_default("CCUSAGE_BIN", "ccusage"))
    parser.add_argument(
        "--ttl-seconds",
        type=float,
        default=float(env_default("CACHE_TTL_SECONDS", "60")),
        help="seconds an in-memory ccusage snapshot stays fresh",
    )
    parser.add_argument(
        "--allowed-hosts",
        default=env_default("ALLOWED_HOSTS", ""),
        help="comma-separated extra Host header names (localhost, 127.0.0.1, ::1 are always allowed)",
    )
    parser.add_argument("--app-dir", default=str(Path(__file__).resolve().parent), help=argparse.SUPPRESS)
    args = parser.parse_args()

    host = args.host.strip().lower()
    allowed = {"localhost", "127.0.0.1", "::1"}
    if host and host not in {"0.0.0.0", "::"}:
        allowed.add(host)
    for item in str(args.allowed_hosts).split(","):
        name = item.strip().lower()
        if name:
            allowed.add(name)

    Handler.app_dir = Path(args.app_dir)
    Handler.cache = UsageCache(args.ccusage, args.ttl_seconds)
    Handler.allowed_hosts = allowed

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    sys.stderr.write(
        "[ccusage-dashboard] listening on http://%s:%d (allowed hosts: %s)\n"
        % (args.host, args.port, ", ".join(sorted(allowed)))
    )
    if args.host not in {"127.0.0.1", "::1", "localhost"}:
        sys.stderr.write(
            "[ccusage-dashboard] warning: non-loopback bind; "
            "put authentication and TLS in front of it before exposing it publicly\n"
        )
    sys.stderr.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
