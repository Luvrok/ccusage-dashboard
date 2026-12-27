#!/usr/bin/env python3
"""Localhost dashboard for ccusage.

The page fetches /api/usage; the server runs ccusage at most once per TTL
(60 s by default) and keeps the snapshot in memory. This process writes
nothing to disk. ccusage itself maintains a fixed pricing cache under
~/.cache/ccusage (two files, rewritten in place).

The only extra reads are OpenCode's local SQLite database, opened read-only
with fixed SQL, and pi-agent session files, read field-by-field (only provider,
model, timestamp and usage are retained; message text is never
stored, returned, or logged), to split OpenCode and
pi usage by the service provider behind each request. If those sources are
unavailable the provider filter falls back to an "unknown" bucket.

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
UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I
)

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


def parse_jsonc(text):
    """Parse JSON with optional //, /* */ comments and trailing commas."""
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    out = []
    i = 0
    n = len(text)
    in_string = False
    escaped = False
    while i < n:
        char = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if in_string:
            out.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            i += 1
        elif char == '"':
            in_string = True
            out.append(char)
            i += 1
        elif char == "/" and nxt == "/":
            i += 2
            while i < n and text[i] not in "\r\n":
                i += 1
        elif char == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i += 2
        else:
            out.append(char)
            i += 1
    cleaned = re.sub(r",(\s*[}\]])", r"\1", "".join(out))
    return json.loads(cleaned)


def opencode_config_paths():
    env_path = os.environ.get("OPENCODE_CONFIG")
    if env_path:
        return [Path(env_path)]
    if os.environ.get("OPENCODE_CONFIG_DIR"):
        dirs = [Path(os.environ["OPENCODE_CONFIG_DIR"])]
    else:
        xdg = os.environ.get("XDG_CONFIG_HOME")
        dirs = [(Path(xdg) if xdg else Path.home() / ".config") / "opencode"]
    return [
        directory / name
        for directory in dirs
        for name in ("opencode.json", "opencode.jsonc", "config.json")
    ]


def pi_agent_dirs():
    """pi-agent directories from PI_AGENT_DIR (comma-separated) or ~/.pi/agent.

    PI_AGENT_DIR may point at an agent directory or at its sessions store;
    normalize to the agent directory when the parent holds models.json.
    """
    raw = os.environ.get("PI_AGENT_DIR", "")
    entries = [item.strip() for item in raw.split(",") if item.strip()] or [None]
    dirs = []
    for entry in entries:
        path = Path(entry).expanduser() if entry else Path.home() / ".pi" / "agent"
        if (
            not (path / "models.json").is_file()
            and (path.parent / "models.json").is_file()
        ):
            path = path.parent
        if path not in dirs:
            dirs.append(path)
    return dirs


def pi_models_paths():
    return [directory / "models.json" for directory in pi_agent_dirs()]


def pi_sessions_roots():
    """Sessions stores to scan: <agent>/sessions, or a sessions store itself.

    Never recursively scan an agent directory when its sessions store is
    missing: that would walk unrelated content (npm/, skills, ...). A path
    whose basename is "sessions", or a directory holding *.jsonl files
    directly and no models.json, is treated as a sessions store itself.
    """
    roots = []
    for directory in pi_agent_dirs():
        sessions = directory / "sessions"
        if sessions.is_dir():
            root = sessions
        elif (
            directory.is_dir()
            and not (directory / "models.json").is_file()
            and (directory.name == "sessions" or any(directory.glob("*.jsonl")))
        ):
            root = directory
        else:
            continue
        if root not in roots:
            roots.append(root)
    return roots


def is_local_base_url(value):
    if not isinstance(value, str) or not value.strip():
        return False
    try:
        host = (urlsplit(value.strip()).hostname or "").lower()
    except ValueError:
        return False
    if not host:
        return False
    if host in {"localhost", "127.0.0.1", "::1", "0.0.0.0", "host.docker.internal"}:
        return True
    return host.startswith("127.") or host.endswith(".local")


def detect_local_providers(extra=None):
    """Provider IDs that are served locally (loopback endpoints or "(local)").

    Local providers have no real API cost, even if a model name happens to
    match a priced model in LiteLLM. IDs can be forced with --local-providers
    / LOCAL_PROVIDERS in addition to OpenCode's config and pi's
    models.json.
    """
    names = set()
    if extra is None:
        raw = os.environ.get("LOCAL_PROVIDERS", "")
    elif isinstance(extra, (list, tuple, set)):
        raw = ",".join(str(item) for item in extra)
    else:
        raw = str(extra)
    for item in re.split(r"[,\s]+", raw):
        if item.strip():
            names.add(clean_label(item.strip(), limit=100))

    for path in opencode_config_paths():
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
            data = parse_jsonc(text)
        except (OSError, ValueError, json.JSONDecodeError):
            continue
        if not isinstance(data, dict):
            continue
        providers = data.get("providers") or data.get("provider") or {}
        if not isinstance(providers, dict):
            continue
        for provider_id, entry in providers.items():
            if not isinstance(entry, dict):
                continue
            url = None
            for key in ("settings", "options"):
                container = entry.get(key)
                if isinstance(container, dict):
                    url = (
                        container.get("baseURL")
                        or container.get("baseUrl")
                        or container.get("base_url")
                        or url
                    )
            if not url:
                url = (
                    entry.get("baseURL")
                    or entry.get("baseUrl")
                    or entry.get("base_url")
                )
            name = entry.get("name")
            is_local = is_local_base_url(url) or (
                isinstance(name, str) and "(local)" in name.lower()
            )
            if is_local:
                names.add(clean_label(provider_id, limit=100))

    for path in pi_models_paths():
        if not path.is_file():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        providers = data.get("providers") if isinstance(data, dict) else None
        if not isinstance(providers, dict):
            continue
        for provider_id, entry in providers.items():
            if not isinstance(entry, dict):
                continue
            url = None
            for key in ("settings", "options"):
                container = entry.get(key)
                if isinstance(container, dict):
                    url = (
                        container.get("baseURL")
                        or container.get("baseUrl")
                        or container.get("base_url")
                        or url
                    )
            if not url:
                url = (
                    entry.get("baseURL")
                    or entry.get("baseUrl")
                    or entry.get("base_url")
                )
            name = entry.get("name")
            if is_local_base_url(url) or (
                isinstance(name, str) and "(local)" in name.lower()
            ):
                names.add(clean_label(provider_id, limit=100))
    return names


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


def normalize_model_key(name):
    """Presentation key for a model name, stripped of client markers only.

    Clients add their own markers to model names (`[pi] ` prefix, `:pi` /
    `:Thinking` suffixes); the underlying alias stays the user's. This is
    generic (no alias list), so `[pi] qwen`, `qwen:pi` and `Qwen` group
    together while genuinely different aliases stay separate. Attribution
    still matches on raw names; this is used only for display and stacking.
    Returns (display, key): display keeps the original spelling minus
    markers, key is the lowercased display.
    """
    display = str(name or "unknown").strip()
    if display.lower().startswith("[pi] "):
        display = display[5:].lstrip()
    while True:
        lowered = display.lower()
        if lowered.endswith(":pi") or lowered.endswith(":thinking"):
            display = display[
                : -len(":pi") if lowered.endswith(":pi") else -len(":thinking")
            ].rstrip()
        else:
            break
    return display or "unknown", (display or "unknown").lower()


def record_provider_usage(store, provider, model, local, values):
    """Accumulate one request into days/rhythm/hourly by provider."""
    usage, rhythm, hourly = store["days"], store["rhythm"], store["hourly"]
    day = local.strftime("%Y-%m-%d")
    pid = provider_label(provider)
    model_map = usage.setdefault(day, {}).setdefault(
        clean_label(model or "unknown"), {}
    )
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

    hour_entry = hourly.setdefault(day, {}).get(pid)
    if hour_entry is None:
        hour_entry = {
            "input": [0] * 24,
            "output": [0] * 24,
            "cacheRead": [0] * 24,
            "cacheWrite": [0] * 24,
            "requests": [0] * 24,
        }
        hourly.setdefault(day, {})[pid] = hour_entry
    hour_entry["input"][local.hour] += values[0]
    hour_entry["output"][local.hour] += values[1]
    hour_entry["cacheRead"][local.hour] += values[2]
    hour_entry["cacheWrite"][local.hour] += values[3]
    hour_entry["requests"][local.hour] += 1
    # per-model hourly buckets for the single-provider chart stack
    display, key = normalize_model_key(model)
    models = hour_entry.setdefault("models", {})
    model_entry = models.get(key)
    if model_entry is None:
        model_entry = {
            "name": display,
            "input": [0] * 24,
            "output": [0] * 24,
            "cacheRead": [0] * 24,
            "cacheWrite": [0] * 24,
            "requests": [0] * 24,
        }
        models[key] = model_entry
    model_entry["input"][local.hour] += values[0]
    model_entry["output"][local.hour] += values[1]
    model_entry["cacheRead"][local.hour] += values[2]
    model_entry["cacheWrite"][local.hour] += values[3]
    model_entry["requests"][local.hour] += 1


def empty_provider_store():
    return {"days": {}, "rhythm": {}, "hourly": {}}


def load_opencode_provider_usage():
    """Read OpenCode's SQLite database read-only for provider attribution.

    Returns {"days": {date: {model: {provider: {input, output, cacheRead,
    cacheWrite, reasoning}}}}, "rhythm": {provider: {tokens: [168],
    requests: [168]}}, "hourly": {date: {provider: {input: [24],
    output: [24], cacheRead: [24], cacheWrite: [24], requests: [24]}}}} or
    None when the database is unavailable or unreadable. Rhythm cells are
    indexed by local weekday (Monday = 0) * 24 + hour and tokens are input +
    output only. Hourly buckets are local hours of each day and keep the
    token categories separate for the chart. Only fixed SQL is used; no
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

    store = empty_provider_store()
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
        record_provider_usage(store, provider, model, local, values)
    return store


def load_pi_provider_usage():
    """Read pi-agent session files read-only for provider attribution.

    Only assistant messages' provider, model, timestamp and usage numbers are
    used; message text is never stored, returned, or logged. Models are keyed as
    ccusage names it ("[pi] <model>") so they match pi's modelBreakdowns.
    Returns the same store shape as load_opencode_provider_usage, or None
    when no sessions store is readable.
    """
    roots = pi_sessions_roots()
    if not roots:
        return None
    store = empty_provider_store()
    found = False
    for root in roots:
        try:
            files = sorted(root.rglob("*.jsonl"))
        except OSError:
            continue
        for path in files:
            try:
                handle = path.open(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            with handle:
                try:
                    for line in handle:
                        try:
                            entry = json.loads(line)
                        except ValueError:
                            continue
                        if (
                            not isinstance(entry, dict)
                            or entry.get("type") != "message"
                        ):
                            continue
                        message = entry.get("message")
                        if (
                            not isinstance(message, dict)
                            or message.get("role") != "assistant"
                        ):
                            continue
                        usage = message.get("usage")
                        if not isinstance(usage, dict):
                            continue
                        values = (
                            as_int(usage.get("input")),
                            as_int(usage.get("output")),
                            as_int(usage.get("cacheRead")),
                            as_int(usage.get("cacheWrite")),
                            as_int(usage.get("reasoning")),
                        )
                        if not any(values):
                            continue
                        # Prefer the entry (completion) timestamp: ccusage buckets
                        # pi usage by it, so hourly/daily day boundaries agree.
                        # Fall back to the message (request start) timestamp.
                        local = None
                        try:
                            local = dt.datetime.fromisoformat(
                                str(entry.get("timestamp") or "").replace("Z", "+00:00")
                            ).astimezone()
                        except ValueError:
                            pass
                        if local is None:
                            try:
                                stamp = int(message.get("timestamp"))
                            except (TypeError, ValueError):
                                continue
                            if stamp <= 1_000_000_000_000:
                                continue
                            try:
                                local = dt.datetime.fromtimestamp(stamp / 1000.0)
                            except (OverflowError, OSError, ValueError):
                                continue
                        found = True
                        record_provider_usage(
                            store,
                            message.get("provider"),
                            "[pi] " + str(message.get("model") or "unknown"),
                            local,
                            values,
                        )
                except OSError:
                    # file vanished or became unreadable mid-read: skip it
                    continue
    return store if found else None


def merge_provider_stores(base, extra):
    """Merge rhythm/hourly of two provider stores (days stay separate)."""
    if not extra:
        return base
    for provider, entry in (extra.get("rhythm") or {}).items():
        current = base.setdefault("rhythm", {}).setdefault(
            provider, {"tokens": [0] * 168, "requests": [0] * 168}
        )
        for key in ("tokens", "requests"):
            for i, value in enumerate(entry.get(key) or []):
                if i < len(current[key]):
                    current[key][i] += as_int(value)
    for day, providers in (extra.get("hourly") or {}).items():
        for provider, entry in providers.items():
            current = (
                base.setdefault("hourly", {})
                .setdefault(day, {})
                .setdefault(
                    provider,
                    {
                        "input": [0] * 24,
                        "output": [0] * 24,
                        "cacheRead": [0] * 24,
                        "cacheWrite": [0] * 24,
                        "requests": [0] * 24,
                    },
                )
            )
            for key in ("input", "output", "cacheRead", "cacheWrite", "requests"):
                for i, value in enumerate(entry.get(key) or []):
                    if i < len(current[key]):
                        current[key][i] += as_int(value)
            for key, model_entry in (entry.get("models") or {}).items():
                current_models = current.setdefault("models", {})
                target = current_models.get(key)
                if target is None:
                    target = {
                        "name": model_entry.get("name") or key,
                        "input": [0] * 24,
                        "output": [0] * 24,
                        "cacheRead": [0] * 24,
                        "cacheWrite": [0] * 24,
                        "requests": [0] * 24,
                    }
                    current_models[key] = target
                for k in ("input", "output", "cacheRead", "cacheWrite", "requests"):
                    for i, value in enumerate(model_entry.get(k) or []):
                        if i < len(target[k]):
                            target[k][i] += as_int(value)
    return base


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


def attribute_by_db(agent, db_day, local_providers=None):
    """Split one ccusage agent day across the providers behind its models.

    ccusage only exposes the client (opencode, pi, ...), so the per-provider
    shares come from the client's own records (OpenCode's database or pi's
    session files) and are scaled to the ccusage model/category totals for
    the same local day. That keeps provider-filtered sums equal to the
    ccusage totals while preserving the provider distribution. Models with no
    provider record go to an "unknown" slice.

    Local providers (loopback endpoints) never get a cost: their model share is
    marked unpriced, and if a model is served only locally its ccusage cost is
    removed from the day totals. Returns (slices, removed_costs_by_model).
    """
    models = agent.get("models") or []
    if not models or not db_day:
        return None
    local_providers = set(local_providers or ())

    slices = {}
    reasoning_weights = {}
    removed_costs = {}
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
            if any(
                model[key] > 0 for key in ("input", "output", "cacheRead", "cacheWrite")
            ):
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

        paid_active = {
            provider: values
            for provider, values in active.items()
            if provider not in local_providers
        }
        costs = {provider: 0.0 for provider in active}
        if model["cost"]:
            if paid_active:
                weights = {
                    provider: sum(
                        max(0, values[key])
                        for key in (
                            "input",
                            "output",
                            "cacheRead",
                            "cacheWrite",
                            "reasoning",
                        )
                    )
                    for provider, values in paid_active.items()
                }
                weight_sum = sum(weights.values())
                if weight_sum <= 0:
                    weights = {provider: 1.0 for provider in paid_active}
                    weight_sum = float(len(paid_active))
                for provider in paid_active:
                    costs[provider] = model["cost"] * weights[provider] / weight_sum
            else:
                removed_costs[model_name] = (
                    removed_costs.get(model_name, 0.0) + model["cost"]
                )

        for provider in active:
            allocated_tokens = {
                key: allocated[key].get(provider, 0)
                for key in ("input", "output", "cacheRead", "cacheWrite")
            }
            is_local = provider in local_providers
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
                "missingPricing": True if is_local else model["missingPricing"],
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

    return list(slices.values()), removed_costs


def build_providers_for_day(
    day, opencode_db_day=None, pi_db_day=None, local_providers=None
):
    """Split every agent of one day into service-provider slices.

    opencode and pi are clients, not providers: their days are split by the
    provider behind each model. Any agent without provider records (or any
    model with none) lands in a single merged "unknown" slice.
    """
    agents = day.get("agents") or []
    providers = []
    unknown = None

    def add_unknown(agent):
        nonlocal unknown
        if unknown is None:
            unknown = provider_from_agent(agent)
            unknown["name"] = "unknown"
        else:
            for key in ("total", "input", "output", "cacheRead", "cacheWrite", "cost"):
                unknown[key] += (
                    agent.get(key, 0) if key != "cost" else as_float(agent.get(key))
                )
            unknown["models"].extend(dict(model) for model in agent.get("models") or [])

    for agent in agents:
        if agent["name"] == "opencode":
            db_day = opencode_db_day
        elif agent["name"] == "pi":
            db_day = pi_db_day
        else:
            db_day = None
        attributed = attribute_by_db(agent, db_day, local_providers) if db_day else None
        if attributed:
            attributed_slices, removed_costs = attributed
            providers.extend(attributed_slices)
            if removed_costs:
                models_by_name = {
                    item["name"]: item for item in day.get("models") or []
                }
                removed_sum = 0.0
                for name, amount in removed_costs.items():
                    entry = models_by_name.get(name)
                    if entry is not None:
                        entry["cost"] = max(0.0, as_float(entry.get("cost")) - amount)
                        entry["missingPricing"] = True
                    removed_sum += amount
                day["cost"] = max(0.0, as_float(day.get("cost")) - removed_sum)
        else:
            add_unknown(agent)
    if unknown is not None:
        providers.append(unknown)
    # the same provider can serve several clients on one day; merge those
    # slices so the filter and chart stacks see one entry per provider
    merged = []
    by_name = {}
    for item in providers:
        current = by_name.get(item["name"])
        if current is None:
            current = dict(item)
            current["models"] = list(item.get("models") or [])
            by_name[item["name"]] = current
            merged.append(current)
        else:
            for key in ("total", "input", "output", "cacheRead", "cacheWrite"):
                current[key] += item.get(key, 0)
            current["cost"] += as_float(item.get("cost"))
            current["models"].extend(item.get("models") or [])
    # group each provider's models by normalized key so the same model seen
    # via different clients (or marker suffixes) is one entry for display
    for item in merged:
        by_key = {}
        for model in item.get("models") or []:
            display, key = normalize_model_key(model.get("name"))
            current = by_key.get(key)
            if current is None:
                current = {
                    "name": display,
                    "input": 0,
                    "output": 0,
                    "cacheRead": 0,
                    "cacheWrite": 0,
                    "cost": 0.0,
                    "missingPricing": bool(model.get("missingPricing")),
                }
                by_key[key] = current
            for k in ("input", "output", "cacheRead", "cacheWrite"):
                current[k] += as_int(model.get(k))
            current["cost"] += as_float(model.get("cost"))
            current["missingPricing"] = current["missingPricing"] or bool(
                model.get("missingPricing")
            )
        item["models"] = list(by_key.values())
    return merged


def build_snapshot(raw, today, extra_local_providers=None):
    local_providers = detect_local_providers(extra_local_providers)
    db_data = load_opencode_provider_usage() or empty_provider_store()
    pi_data = load_pi_provider_usage() or empty_provider_store()
    merged = merge_provider_stores(db_data, pi_data)
    db_usage = db_data.get("days") or {}
    pi_usage = pi_data.get("days") or {}
    rhythm = merged.get("rhythm") or {}
    # keep hourly buckets for every day with timestamps (OpenCode or pi) so
    # the calendar picker can open any recorded day/hour
    hourly = {
        day: providers
        for day, providers in (merged.get("hourly") or {}).items()
        if isinstance(day, str)
    }
    days = []
    for row in raw.get("daily") or []:
        if not isinstance(row, dict):
            continue
        period = row.get("period")
        if not isinstance(period, str) or not DATE_RE.match(period):
            continue
        day = compact_day(row)
        day["date"] = period
        day["providers"] = build_providers_for_day(
            day, db_usage.get(period), pi_usage.get(period), local_providers
        )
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
        "hourly": hourly,
    }


class UsageCache:
    def __init__(self, ccusage, ttl, local_providers=""):
        self._ccusage = ccusage
        self._ttl = float(ttl)
        self._local_providers = local_providers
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
                snapshot = build_snapshot(
                    raw, dt.date.today().isoformat(), self._local_providers
                )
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
        self.send_header(
            "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
        )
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
        sys.stderr.write(
            "[ccusage-dashboard] %s %s\n" % (self.log_date_time_string(), line)
        )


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
    parser.add_argument(
        "--local-providers",
        default=env_default("LOCAL_PROVIDERS", ""),
        help="comma-separated provider IDs treated as local/free, in addition to OpenCode config loopback providers",
    )
    parser.add_argument(
        "--app-dir",
        default=str(Path(__file__).resolve().parent),
        help=argparse.SUPPRESS,
    )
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
    Handler.cache = UsageCache(args.ccusage, args.ttl_seconds, args.local_providers)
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
