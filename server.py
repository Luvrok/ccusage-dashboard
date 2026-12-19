#!/usr/bin/env python3
"""Localhost dashboard for ccusage.

The page fetches /api/usage; the server runs ccusage at most once per TTL
(60 s by default) and keeps the snapshot in memory. This process writes
nothing to disk. ccusage itself maintains a fixed pricing cache under
~/.cache/ccusage (two files, rewritten in place).

Security model: read-only GET/HEAD server, fixed static file allowlist, fixed
ccusage argv without a shell, in-memory TTL cache, Host header validation,
and no authentication. Run it on loopback or behind an authenticating reverse
proxy. See SECURITY.md.
"""

import argparse
import datetime as dt
import json
import os
import re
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


def build_snapshot(raw, today):
    days = []
    for row in raw.get("daily") or []:
        if not isinstance(row, dict):
            continue
        period = row.get("period")
        if not isinstance(period, str) or not DATE_RE.match(period):
            continue
        day = compact_day(row)
        day["date"] = period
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
