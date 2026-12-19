#!/usr/bin/env python3
"""Localhost usage dashboard for ccusage.

The page fetches /api/usage; the server runs ccusage at most once per TTL
(60 s by default) and keeps the snapshot in memory. No state is written by
this process. ccusage itself keeps a fixed pricing cache under
~/.cache/ccusage (two files, rewritten in place) and npx its package cache.
"""

import argparse
import datetime as dt
import json
import os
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
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
}

CSP = (
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)


def compact_models(breakdowns):
    models = []
    for m in breakdowns or []:
        models.append(
            {
                "name": m.get("modelName") or "unknown",
                "input": int(m.get("inputTokens") or 0),
                "output": int(m.get("outputTokens") or 0),
                "cacheRead": int(m.get("cacheReadTokens") or 0),
                "cacheWrite": int(m.get("cacheCreationTokens") or 0),
                "cost": float(m.get("cost") or 0.0),
                "missingPricing": bool(m.get("missingPricing", False)),
            }
        )
    return models


def compact_day(row):
    agents = []
    for a in row.get("agents") or []:
        agents.append(
            {
                "name": a.get("agent") or "unknown",
                "total": int(a.get("totalTokens") or 0),
                "input": int(a.get("inputTokens") or 0),
                "output": int(a.get("outputTokens") or 0),
                "cacheRead": int(a.get("cacheReadTokens") or 0),
                "cacheWrite": int(a.get("cacheCreationTokens") or 0),
                "cost": float(a.get("totalCost") or 0.0),
                "models": compact_models(a.get("modelBreakdowns")),
            }
        )
    return {
        "date": row.get("period"),
        "total": int(row.get("totalTokens") or 0),
        "input": int(row.get("inputTokens") or 0),
        "output": int(row.get("outputTokens") or 0),
        "cacheRead": int(row.get("cacheReadTokens") or 0),
        "cacheWrite": int(row.get("cacheCreationTokens") or 0),
        "cost": float(row.get("totalCost") or 0.0),
        "agents": agents,
        "models": compact_models(row.get("modelBreakdowns")),
    }


def build_snapshot(raw, today):
    days = [compact_day(row) for row in raw.get("daily") or [] if row.get("period")]
    days.sort(key=lambda d: d["date"])
    totals = raw.get("totals") or {}
    return {
        "today": today,
        "days": days,
        "unpricedModels": totals.get("unpricedModels") or [],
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
            )
        except FileNotFoundError as exc:
            raise RuntimeError(f"ccusage not found: {self._ccusage}") from exc
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("ccusage timed out after 90 s") from exc
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout or "").strip().splitlines()
            tail = detail[-1] if detail else f"exit code {proc.returncode}"
            raise RuntimeError(tail)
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


class Handler(BaseHTTPRequestHandler):
    app_dir = Path(__file__).resolve().parent
    cache = None
    server_version = "ccusage-dashboard"

    def _send(self, status, content_type, payload, extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra_headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(payload)

    def _send_json(self, status, obj):
        payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send(status, "application/json; charset=utf-8", payload)

    def do_GET(self):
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

    def log_message(self, fmt, *args):
        sys.stderr.write(
            "[ccusage-dashboard] %s %s\n" % (self.log_date_time_string(), fmt % args)
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=11436)
    parser.add_argument("--ccusage", default="ccusage")
    parser.add_argument("--ttl-seconds", type=float, default=60.0)
    parser.add_argument(
        "--app-dir",
        default=str(Path(__file__).resolve().parent),
        help=argparse.SUPPRESS,
    )
    args = parser.parse_args()

    Handler.app_dir = Path(args.app_dir)
    Handler.cache = UsageCache(args.ccusage, args.ttl_seconds)

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    sys.stderr.write(
        "[ccusage-dashboard] listening on http://%s:%d\n" % (args.host, args.port)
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
