#!/usr/bin/env python3
"""
splashboard sidecar — serves the static page plus /sys (host metrics).

Replaces `python3 -m http.server 8123` on the splash Mac. One process, one port:

  * static files: index.html, mockup.html, logo/ ...
  * /sys         : host metrics JSON, sourced from mactop's built-in Prometheus
                   exporter (mactop --headless --count 0 -p 2112). mactop samples
                   on its own 2 s clock; every dashboard poll is a cache read of
                   that exporter, never a fresh sweep. Stdlib only.

Environment overrides:
  MACTOP=0                  disable telemetry (plain static server)
  MACTOP_BIN=mactop         path to the mactop binary
  MACTOP_PROM_PORT=2112     mactop exporter port
  MACTOP_INTERVAL_MS=2000   mactop sample cadence

Usage:  python3 serve.py [port]     (default 8123)
"""
import http.server
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
MACTOP_BIN = os.environ.get("MACTOP_BIN", "mactop")
MACTOP_PORT = int(os.environ.get("MACTOP_PROM_PORT", "2112"))
MACTOP_INTERVAL_MS = int(os.environ.get("MACTOP_INTERVAL_MS", "2000"))
MACTOP_ENABLED = os.environ.get("MACTOP", "1") == "1"
LOG_PATH = os.path.join(ROOT, "mactop.log")

_proc = None
_owns_proc = False
_lock = threading.Lock()

# Latest ANE fields from the headless JSON stream (soc_metrics). The
# Prometheus exporter has no ANE % (power watts are pinned 0 on M5 Max);
# the stream carries the ane_active on/off signal mactop's own TUI uses.
_ane = {}


def log(msg):
    sys.stderr.write("[serve] %s %s\n" % (time.strftime("%H:%M:%S"), msg))
    sys.stderr.flush()


def _exporter_url():
    return "http://127.0.0.1:%d/metrics" % MACTOP_PORT


def exporter_alive(timeout=2.0):
    try:
        with urllib.request.urlopen(_exporter_url(), timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def spawn_mactop():
    global _proc, _owns_proc
    try:
        logf = open(LOG_PATH, "ab")
    except OSError:
        logf = subprocess.DEVNULL
    _proc = subprocess.Popen(
        [MACTOP_BIN, "--headless", "--count", "0",
         "--interval", str(MACTOP_INTERVAL_MS), "-p", str(MACTOP_PORT)],
        # headless streams one JSON sample to stdout per interval (unbuffered
        # writes to a pipe). The reader thread captures the ANE fields we can't
        # get from the exporter and drains the pipe so mactop never blocks.
        stdout=subprocess.PIPE,
        stderr=logf,
        stdin=subprocess.DEVNULL)
    threading.Thread(target=ane_stream_reader, args=(_proc,), daemon=True).start()
    _owns_proc = True
    log("mactop exporter started (pid %d, port %d, %d ms)"
        % (_proc.pid, MACTOP_PORT, MACTOP_INTERVAL_MS))


def ane_stream_reader(proc):
    """Drain the mactop headless stdout; keep only soc_metrics ANE fields.
    readline(): one JSON sample per line per interval — blocks per line,
    EOF when the process exits. (read(N) on a blocking pipe would wait for
    N bytes, not a line.)"""
    global _ane
    try:
        for raw in proc.stdout:
            line = raw.strip()
            if line.endswith(b","):      # array separators in --count 0 output
                line = line.rstrip(b",")
            if not line.startswith(b"{"):
                continue  # array brackets or noise
            try:
                sm = json.loads(line).get("soc_metrics", {})
            except Exception:
                continue
            a = sm.get("ane_active")
            b = sm.get("ane_bw_combined_gbs")
            if a is None and b is None:
                continue
            _ane = {
                "active": a if a is not None else 0,
                "gbs": b if b is not None else 0,
            }
    except (ValueError, OSError):
        pass  # pipe closed


def kill_mactop():
    global _proc
    if _proc and _proc.poll() is None:
        _proc.terminate()
        try:
            _proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            _proc.kill()
    log("mactop exporter stopped")


def ensure_exporter():
    global _proc
    with _lock:
        if not MACTOP_ENABLED:
            return
        if exporter_alive():
            log("reusing existing mactop exporter on port %d" % MACTOP_PORT)
            return
        try:
            spawn_mactop()
        except FileNotFoundError:
            _owns_proc = False
            log("mactop binary not found — telemetry disabled "
                "(set MACTOP_BIN if it is not on PATH)")


def watchdog():
    while True:
        time.sleep(5)
        if not MACTOP_ENABLED:
            return
        with _lock:
            dead = _proc is None or _proc.poll() is not None
            owns = _owns_proc
        if not dead:
            continue
        with _lock:
            if exporter_alive():
                log("external exporter on %d serving; not starting our own"
                    % MACTOP_PORT)
                continue
            try:
                spawn_mactop()
            except FileNotFoundError:
                log("mactop binary not found — stopping respawn attempts")
                return


# ── Prometheus text exposition → flat series dict ──────────────────────────
LINE_RE = re.compile(
    r"^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})? "
    r"(-?[\d.]+(?:[eE][-+]?\d+)?|NaN|[-+]?Inf(?:inity)?)$")


def parse_prom(text):
    """Parse Prometheus text into {series_key: float}.
    series_key = name, or name{k=v,k=v} with labels sorted, unquoted."""
    series = {}
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        m = LINE_RE.match(line)
        if not m:
            continue
        name, lb, val = m.groups()
        try:
            v = float(val)
        except ValueError:
            continue
        labels = {}
        if lb:
            for part in lb.split(","):
                k, _, vv = part.partition("=")
                labels[k.strip()] = vv.strip().strip('"')
        key = (name if not labels else
               name + "{" + ",".join(
                   "%s=%s" % (k, labels[k]) for k in sorted(labels)) + "}")
        series[key] = v
    return series


def g(series, name, **want):
    """Value of `name`; with `want`, the label set must contain every pair.
    Returns None when absent."""
    fallback = None
    for key, v in series.items():
        if key.split("{", 1)[0] != name:
            continue
        if not want:
            return v
        labels = {}
        if "{" in key:
            for part in key.split("{", 1)[1].rstrip("}").split(","):
                k, _, vv = part.partition("=")
                labels[k] = vv
        if all(labels.get(k) == str(w) for k, w in want.items()):
            return v
        if fallback is None:
            fallback = v
    return fallback


def _labels_of(key):
    out = {}
    if "{" in key:
        for part in key.split("{", 1)[1].rstrip("}").split(","):
            k, _, vv = part.partition("=")
            out[k] = vv
    return out


def build_sys():
    if not MACTOP_ENABLED:
        return {"ok": False, "reason": "telemetry disabled (MACTOP=0)"}
    try:
        with urllib.request.urlopen(_exporter_url(), timeout=2.5) as r:
            series = parse_prom(r.read().decode("utf-8", "replace"))
    except Exception as e:
        return {"ok": False, "reason": str(e).strip()[:120]}
    if not series:
        return {"ok": False, "reason": "empty metrics"}

    cores = []
    for key, v in series.items():
        if key.startswith("mactop_cpu_core_usage_percent{"):
            lb = _labels_of(key)
            if lb.get("core", "").isdigit():
                cores.append({"i": int(lb["core"]),
                              "t": lb.get("type", "?"), "p": v})
    cores.sort(key=lambda c: c["i"])

    sysinfo = None
    for key in series:
        if key.startswith("mactop_system_info{"):
            sysinfo = _labels_of(key)
            break

    fans = []
    for key, v in series.items():
        if key.startswith("mactop_fan_rpm{"):
            lb = _labels_of(key)
            if lb.get("fan_id", "").isdigit():
                fans.append({"id": int(lb["fan_id"]),
                             "name": lb.get("fan_name", ""),
                             "rpm": v if v >= 0 else None})

    def mem(t):
        return g(series, "mactop_memory_gb", type=t)

    def pw(c):
        return g(series, "mactop_power_watts", component=c)

    def bw(direction):
        return g(series, "mactop_dram_bandwidth_gbs", direction=direction)

    return {
        "ok": True,
        "ts": round(time.time(), 3),
        "cpu": {
            "percent": g(series, "mactop_cpu_usage_percent"),
            "p": g(series, "mactop_pcore_usage_percent"),
            "s": g(series, "mactop_score_usage_percent"),
            "e": g(series, "mactop_ecore_usage_percent"),
            "cores": cores,
        },
        "gpu": {
            "percent": g(series, "mactop_gpu_usage_percent"),
            "freq_mhz": g(series, "mactop_gpu_freq_mhz"),
        },
        "mem": {
            "used_gb": mem("used"),
            "total_gb": mem("total"),
            "swap_used_gb": mem("swap_used"),
            "swap_total_gb": mem("swap_total"),
            "compressed_gb": mem("compressed"),
            "pressure_level": g(series, "mactop_memory_pressure_level"),
            "pressure_approx": g(series, "mactop_memory_pressure_approx"),
        },
        "dram": {
            "read_gbs": bw("read"),
            "write_gbs": bw("write"),
            "combined_gbs": bw("combined"),
        },
        "power": {
            "total_w": pw("total"),
            "gpu_w": pw("gpu"),
            "cpu_w": pw("cpu"),
            "dram_w": pw("dram"),
            "ane_w": pw("ane"),
            "system_w": pw("system"),
        },
        "temp": {
            "soc_c": g(series, "mactop_soc_temp_celsius"),
            "gpu_c": g(series, "mactop_gpu_temp_celsius"),
            "thermal": g(series, "mactop_thermal_state"),
        },
        "fans": fans,
        "ane": dict(_ane) if _ane else None,
        "system": sysinfo,
    }


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def do_GET(self):
        if self.path.split("?", 1)[0] == "/sys":
            body = build_sys()
            data = json.dumps(body).encode()
            self.send_response(200 if body.get("ok") else 503)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def end_headers(self):
        # Revalidate static pages on every load (pairs with Last-Modified ->
        # cheap 304s) so a `git pull` actually reaches phone/LAN viewers on
        # their next refresh instead of the cached copy.
        p = self.path.split("?", 1)[0]
        if p == "/" or p.endswith(".html"):
            self.send_header("Cache-Control", "no-cache, must-revalidate")
        super().end_headers()

    def log_message(self, format, *args):
        pass  # keep the job log quiet


def main():
    ensure_exporter()
    if MACTOP_ENABLED:
        threading.Thread(target=watchdog, daemon=True).start()

    httpd = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)

    def shutdown(signum, frame):
        log("shutting down (signal %d)" % signum)
        if _owns_proc:
            kill_mactop()
        httpd.server_close()
        sys.exit(0)

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    log("serving %s on :%d (mactop telemetry %s)"
        % (ROOT, PORT, "on" if MACTOP_ENABLED else "off"))
    try:
        httpd.serve_forever()
    finally:
        if _owns_proc:
            kill_mactop()


if __name__ == "__main__":
    main()
