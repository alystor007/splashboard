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
import plistlib
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
MACTOP_BIN = os.environ.get("MACTOP_BIN", "mactop")
MACTOP_PORT = int(os.environ.get("MACTOP_PROM_PORT", "2112"))
MACTOP_INTERVAL_MS = int(os.environ.get("MACTOP_INTERVAL_MS", "2000"))
MACTOP_ENABLED = os.environ.get("MACTOP", "1") == "1"
LOG_PATH = os.path.join(ROOT, "mactop.log")
ENERGY_PATH = os.path.join(ROOT, "energy.json")
ENERGY_INTERVAL_S = 2      # accumulator cadence (independent of browser polls)
ENERGY_GAP_S = 30          # max gap integrated — clamps sleep/wake/jank jumps

_proc = None
_owns_proc = False
_lock = threading.Lock()

# Energy accumulator state (shared with the sampler thread).
# energy.json persists it across serve.py restarts; the sampler clamps
# gaps so a long absence integrates nothing, not a phantom spike.
_energy = {}
_energy_lock = threading.Lock()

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


# ── splash engine control (LaunchAgent) ──────────────────────────────────────
# User-agnostic by discovery: the splash LaunchAgent is the one plist in
# ~/Library/LaunchAgents whose ProgramArguments start with the splash binary
# and `serve`. The launchd label is READ from that same file — never
# hardcoded, so no username or machine-specific path ever enters this code.
SPLASH_FLAGS = ("--model", "--port", "--max-memory", "--max-context")
_splash_lock = threading.Lock()
_splash_ver = None          # release version string, cached at startup


def _launch_agents_dir():
    d = os.path.join(os.path.expanduser("~"), "Library", "LaunchAgents")
    return d if os.path.isdir(d) else None


def _plist_of(path):
    with open(path, "rb") as f:
        return plistlib.load(f)


def find_splash_plist():
    """Path of the splash LaunchAgent plist, or None (not a splash Mac)."""
    d = _launch_agents_dir()
    if not d:
        return None
    for fn in sorted(os.listdir(d)):
        if not fn.endswith(".plist"):
            continue
        p = os.path.join(d, fn)
        try:
            pl = _plist_of(p)
        except Exception:
            continue
        argv = pl.get("ProgramArguments") or []
        if len(argv) >= 2 and "splash" in os.path.basename(argv[0]) \
                and argv[1] == "serve":
            return p
    return None


def splash_release_version():
    """splash release version from the install's release.json (what
    `splash --version` reads). Cached; None when splash is not installed."""
    global _splash_ver
    if _splash_ver is not None:
        return _splash_ver
    cands = []
    binpath = shutil.which("splash")
    if binpath:
        root = os.path.dirname(os.path.realpath(binpath))
        # app-style installs keep release.json next to the binary; the brew
        # Cellar layout puts it in the sibling libexec/ instead (splash/<ver>/bin
        # vs splash/<ver>/libexec) — check both.
        cands.append(os.path.join(root, "release.json"))
        cands.append(os.path.join(os.path.dirname(root), "libexec", "release.json"))
    # brew layout fallback (splash installed via the incoai tap)
    home = os.path.expanduser("~/Library/Application Support/Splash/app/current")
    cands.append(os.path.join(home, "release.json"))
    for p in cands:
        try:
            with open(p) as f:
                v = json.load(f).get("version")
            if v:
                _splash_ver = str(v)
                return _splash_ver
        except Exception:
            continue
    return None


def _active_profile_id(argv, profiles):
    """Which parked profile's model value sits in the live argv (or None)."""
    for i, a in enumerate(argv):
        if a == "--model" and i + 1 < len(argv):
            model = argv[i + 1]
            for pid, pa in profiles.items():
                if _profile_model(pa) == model:
                    return pid
            return None
    return None


def _profile_port(pa):
    """Port from a profile flag list, or None."""
    for i, a in enumerate(pa):
        if a == "--port" and i + 1 < len(pa):
            return pa[i + 1]
    return None


def _profile_model(pa):
    """Model value from a profile flag list, or None."""
    if pa and pa[0] == "--model" and len(pa) > 1:
        return pa[1]
    return None


def _profile_key(model):
    """Deterministic parked key for a model value (owner stripped)."""
    return model.split("/", 1)[-1]


def _split_argv(argv):
    """argv -> (shared flag/value list, outgoing model-specific list)."""
    shared, ms = [], []
    i = 2
    while i < len(argv) - 1:
        if argv[i] in SPLASH_FLAGS:
            ms.extend(argv[i:i + 2]); i += 2
        else:
            shared.extend(argv[i:i + 2]); i += 2
    return shared, ms


def _write_plist(path, data):
    # atomic: parse-validate, write to a temp file, fsync, replace
    blob = plistlib.dumps(data, sort_keys=False)
    plistlib.loads(blob)  # refuse to write something that won't re-parse
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".plist.tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(blob)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def splash_state():
    """Full picture for /control: plist, label, active + parked profiles,
    engine liveness on the active port. Same keys on every return; None
    where not applicable. Never raises."""
    base = {
        "ok": False, "available": False,
        "plist": None, "label": None, "active": None,
        "model": None, "port": None, "engine_up": False,
        "profiles": {"active": [], "parked": {}},
        "version": None,
    }
    try:
        path = find_splash_plist()
        if not path:
            base["ok"] = True  # function worked; splash just isn't installed
            return base
        pl = _plist_of(path)
        argv = pl.get("ProgramArguments") or []
        profiles = pl.get("profiles") or {}
        shared, ms = _split_argv(argv)
        port = None
        for i, a in enumerate(argv):
            if a == "--port" and i + 1 < len(argv):
                try:
                    port = int(argv[i + 1])
                except ValueError:
                    port = None
        active_id = _active_profile_id(argv, profiles)
        model = None
        for i, a in enumerate(argv):
            if a == "--model" and i + 1 < len(argv):
                model = argv[i + 1]
        live = _engine_alive(port) if port else False
        base.update({
            "ok": True, "available": True,
            "plist": path,
            "label": pl.get("Label"),
            "active": active_id,
            "model": model,
            "port": port,
            "engine_up": live,
            "profiles": {
                "active": ms,
                "parked": profiles,
            },
            "version": splash_release_version(),
        })
        return base
    except Exception as e:
        base["error"] = str(e)[:200]
        return base


def _engine_alive(port, timeout=2.0):
    try:
        with urllib.request.urlopen(
                "http://127.0.0.1:%d/status" % int(port), timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def _launchctl(args, timeout=30):
    try:
        r = subprocess.run(["launchctl"] + args, capture_output=True, text=True,
                           timeout=timeout)
    except FileNotFoundError:
        return 127, "launchctl not found (not a Mac session?)"
    except subprocess.TimeoutExpired:
        return 124, "launchctl timed out"
    return r.returncode, (r.stdout + r.stderr).strip()[:300]


def _uid_domain(label):
    return "gui/%d/%s" % (os.getuid(), label)


def splash_restart():
    """Relaunch the running engine with its CURRENT args (no plist edit)."""
    with _splash_lock:
        st = splash_state()
        if not st.get("available"):
            return {"ok": False, "error": "splash LaunchAgent not found"}
        code, out = _launchctl(["kickstart", "-k", _uid_domain(st["label"])])
        log("kickstart %s -> %d (%s)" % (st["label"], code, out or "ok"))
        return {"ok": code == 0, "code": code, "detail": out}


def splash_switch(target):
    """Swap the active profile: park the outgoing model-specific argv under
    profiles[<outgoing id>], splice in profiles[target], then bootout +
    bootstrap so launchd re-reads ProgramArguments.

    Refuses on any doubt: no plist, unknown target, target == active, or a
    new argv without exactly one of each profile flag. The previous plist
    content is backed up (atomic temp+replace) before anything is touched,
    and restored if bootstrap fails — the engine never ends up with a
    half-wired plist. launchctl steps run outside the lock (up to 60 s).
    """
    backup = None
    with _splash_lock:
        st = splash_state()
        if not st.get("available"):
            return {"ok": False, "error": "splash LaunchAgent not found"}
        path = st["plist"]
        parked = st["profiles"]["parked"]
        if target not in parked:
            return {"ok": False, "error": "unknown profile: %s" % target}
        # "already active" = the live argv IS the target profile's flags
        live_model = st.get("model")
        if live_model == _profile_model(list(parked[target])):
            return {"ok": False, "error": "already active: %s" % target}

        pl = _plist_of(path)
        argv = pl.get("ProgramArguments") or []
        shared, outgoing = _split_argv(argv)
        target_profile = list(parked[target])
        new_argv = argv[:2] + shared + target_profile
        # exactly one of each profile flag
        for f in SPLASH_FLAGS:
            if new_argv.count(f) != 1:
                return {"ok": False,
                        "error": "refusing: %s not unique in new argv" % f}
        profiles = dict(pl.get("profiles") or {})
        if outgoing:  # park the outgoing profile under its deterministic key
            profiles[_profile_key(outgoing[1])] = outgoing
        profiles.pop(target, None)
        pl["profiles"] = profiles
        pl["ProgramArguments"] = new_argv

        backup = path + ".bak"
        shutil.copy2(path, backup)          # restore point
        _write_plist(path, pl)               # parses before it writes
        label = st["label"]

    # launchctl (no lock: bootout/bootstrap take seconds). bootout returns
    # while launchd is still tearing the label down; an immediate bootstrap
    # of the same label then fails with errno 5 (Input/output error) —
    # observed 2026-12-04, it left the engine dead. A failed bootstrap is a
    # no-op, so retry with a short backoff until launchd's teardown loses.
    code, out = _launchctl(["bootout", _uid_domain(label)])
    if code != 0:
        _restore_plist(path, backup)
        log("switch aborted — bootout failed (%s), previous profile restored" % out)
        return {"ok": False, "error": "bootout: %s" % out}
    tries = 5
    for attempt in range(1, tries + 1):
        code, out = _launchctl(["bootstrap", "gui/%d" % os.getuid(), path])
        if code == 0 or attempt == tries:
            break
        log("bootstrap attempt %d/%d failed (%s), retrying" % (attempt, tries, out))
        time.sleep(1.0)
    if code != 0:
        _restore_plist(path, backup)
        log("switch aborted — bootstrap failed after %d tries (%s), previous profile restored" % (tries, out))
        return {"ok": False, "error": "bootstrap: %s" % out}
    try:
        os.unlink(backup)
    except OSError:
        pass
    port = _profile_port(target_profile)
    log("switched splash profile -> %s (port %s)" % (target, port))
    return {"ok": True, "active": target, "port": port}


def _restore_plist(path, backup):
    try:
        shutil.copy2(backup, path)
        os.unlink(backup)
    except OSError as e:
        log("PLIST RESTORE FAILED — %s still on disk, fix by hand: %s" % (backup, e))


# ── energy: Wh since the engine last started ────────────────────────────────
# mactop exports instantaneous watts, not a cumulative counter, so serve.py
# integrates them on its own 2 s clock (trapezoid over a slow signal — fine).
# A dedicated thread (not /sys request time) means the number keeps growing
# while nobody has the page open. State persists to energy.json across
# serve.py restarts; gaps longer than ENERGY_GAP_S integrate nothing (sleep,
# long jank, exporter hiccup — a phantom spike would be worse than the hole).
# The window resets when the ENGINE's instance.started_at changes — restart,
# profile switch, upgrade — so the card always reads "since this engine run".
# Wh/1k tok uses the engine's CUMULATIVE decode counter: it is the cost of
# inference, not the cost of the machine sitting there, and it survives
# engine restarts (counter resets when the engine process does).

def _engine_status(port, timeout=2.0):
    """GET /status from the engine, or None. No Origin header is sent, which
    splash's origin policy admits (browsers are the ones that get checked);
    loopback is an allowed host, so no extra plist flag is needed."""
    try:
        req = urllib.request.Request("http://127.0.0.1:%d/status" % int(port))
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except Exception:
        return None


def _energy_load():
    global _energy
    try:
        with open(ENERGY_PATH) as f:
            st = json.load(f)
        if isinstance(st, dict) and isinstance(st.get("wh"), (int, float)):
            _energy = st
            return True
    except Exception:
        pass
    return False


def _energy_save():
    tmp = None
    try:
        blob = json.dumps(_energy)
        path = ENERGY_PATH
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path) or ".",
                                   prefix=".energy-", suffix=".json.tmp")
        with os.fdopen(fd, "w") as f:
            f.write(blob)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        tmp = None
    except OSError:
        pass  # energy state is best-effort; never take the server down
    finally:
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass


def _energy_reset(now, started_at, decode_tok):
    with _energy_lock:
        _energy.clear()
        _energy.update({
            "engine_started_at": started_at,
            "wh": 0.0,
            "w": None,              # last watts (for the trapezoid + avg)
            "last_ts": None,        # None -> next sample is record-only
            "decode_tok": decode_tok,
            "decode_tok0": decode_tok,  # baseline for the per-token math
        })
        _energy_save()
        log("energy window reset (engine started_at %s)" % started_at)


def energy_tick(now=None, watts=None, started_at=None, decode_tok=None):
    """One integration step — the whole accumulator, made pure so tests can
    drive it with explicit values (no sleeps, no I/O):
      * watts: system watts this tick (None = exporter silent)
      * started_at: the engine's instance.started_at (None = engine down)
      * decode_tok: the engine's cumulative decode-output counter
    Resets the window when the engine's identity changes; integrates a
    trapezoid over dt clamped to ENERGY_GAP_S so sleep/jank adds no phantom
    energy. The first sample of a window is record-only (no interval yet).
    Returns a copy of the state (for tests)."""
    if now is None:
        now = time.time()
    with _energy_lock:
        have_state = bool(_energy)
        anchored = _energy.get("engine_started_at")
    if started_at is not None:
        if anchored != started_at:
            _energy_reset(now, started_at, decode_tok)
    elif not have_state:
        return dict(_energy)   # no engine seen yet: nothing to track
    if watts is None:
        return dict(_energy)   # exporter silent: no interval, no phantom
    with _energy_lock:
        if _energy.get("last_ts") is None:
            _energy["w"] = watts
            _energy["last_ts"] = now
            if decode_tok is not None:
                _energy["decode_tok"] = decode_tok
                _energy["decode_tok0"] = decode_tok  # first counter reading anchors the window
            _energy_save()
        else:
            dt = min(now - _energy["last_ts"], ENERGY_GAP_S)
            if dt > 0:
                prev = _energy.get("w")
                add = ((watts + prev) / 2.0 * dt / 3600.0) if prev is not None \
                      else (watts * dt / 3600.0)
                _energy["wh"] = float(_energy.get("wh") or 0.0) + add
                _energy["w"] = watts
                _energy["last_ts"] = now
                if decode_tok is not None:
                    _energy["decode_tok"] = decode_tok
                _energy_save()
        return dict(_energy)


def energy_sampler():
    """2 s loop: gather watts (mactop exporter) + engine identity (the
    engine's /status, read server-side — no Origin header, which splash
    admits) and hand them to energy_tick. Runs in a daemon thread so the
    Wh keeps growing while nobody has the page open."""
    if not MACTOP_ENABLED:
        return
    if not _energy_load():
        log("no energy state file — starting a fresh window")
    silence = 0
    while True:
        time.sleep(ENERGY_INTERVAL_S)
        watts = None
        try:
            with urllib.request.urlopen(_exporter_url(), timeout=2.0) as r:
                watts = g(parse_prom(r.read().decode("utf-8", "replace")),
                          "mactop_power_watts", component="total")
        except Exception:
            pass
        started_at = None
        decode_tok = None
        st = splash_state()
        port = st.get("port")
        es = _engine_status(port) if port else None
        if es:
            if isinstance(es.get("instance"), dict):
                started_at = es["instance"].get("started_at")
            if isinstance(es.get("metrics"), dict):
                decode_tok = es["metrics"].get("decode_output_tokens")
        energy_tick(watts=watts, started_at=started_at, decode_tok=decode_tok)
        silence = 0 if watts is not None else silence + 1
        if silence == 15:  # ~30 s of exporter silence
            log("energy: no watts from the exporter for 30 s — "
                "window paused (no phantom energy)")
            silence = 0


def energy_card():
    """The /sys `energy` payload: Wh + window age + avg W + Wh/1k tokens.
    Nulls when the accumulator has no data yet (first 2 s / telemetry off)."""
    with _energy_lock:
        cur = dict(_energy)
    if cur.get("last_ts") is None:
        return None
    now = time.time()
    wh = float(cur.get("wh") or 0.0)
    started = cur.get("engine_started_at")
    age_s = (now - started) if isinstance(started, (int, float)) else None
    # avg W over the window (Wh -> J / age_s)
    avg_w = (wh * 3600.0 / age_s) if (age_s and age_s > 10) else None
    # Wh per 1k tokens — the cost of inference, not of idling. Delta vs the
    # window baseline, so a serve.py restart mid-window (engine counter
    # keeps climbing) can't poison the ratio.
    per_tok = None
    cur_dt = cur.get("decode_tok")
    tok0 = cur.get("decode_tok0")
    if isinstance(cur_dt, (int, float)) and isinstance(tok0, (int, float)):
        delta = cur_dt - tok0
        if delta > 0:
            per_tok = wh / (delta / 1000.0)
    return {
        "wh": round(wh, 2),
        "age_s": round(age_s) if age_s is not None else None,
        "avg_w": round(avg_w, 1) if avg_w is not None else None,
        "last_w": cur.get("w"),
        "wh_per_1k_tok": round(per_tok, 3) if per_tok is not None else None,
        "since": started,
    }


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

    out = {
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
    return out


def splash_block():
    """The /sys `splash` control block — independent of mactop telemetry
    (controls must work even when /sys is 503). Empty dict when there is
    no splash LaunchAgent on this box. Same-origin, so LAN viewers get it
    too. port drives the page's engine endpoint after a profile switch;
    profiles (key -> model/port) feeds the header chips; the ACTIVE model
    is reported under its deterministic key so the page can mark its chip."""
    try:
        st = splash_state()
        if not st.get("available"):
            return {}
        profiles = {}
        for pid, pa in (st["profiles"]["parked"] or {}).items():
            pa = list(pa)
            profiles[pid] = {"model": _profile_model(pa),
                             "port": _profile_port(pa)}
        if st.get("model"):
            profiles[_profile_key(st["model"])] = {
                "model": st["model"],
                "port": _profile_port(list(st["profiles"]["active"])),
            }
        return {
            "version": st.get("version"),
            "port": st.get("port"),
            "model": st.get("model"),
            "active": st.get("active"),
            "up": st.get("engine_up"),
            "profiles": profiles,
        }
    except Exception:
        return {}  # control features degrade silently


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def do_GET(self):
        if self.path.split("?", 1)[0] == "/sys":
            body = build_sys()
            splash = splash_block()
            if splash:
                body["splash"] = splash   # also on 503 — controls don't need telemetry
            energy = energy_card()
            if energy:
                body["energy"] = energy   # same: the card lives on /sys too
            data = json.dumps(body).encode()
            self.send_response(200 if body.get("ok") else 503)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def _json(self, body, code=200):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        # /control — engine control (trusted LAN by design; no auth yet).
        #   {"action":"restart"}            kickstart -k, current args
        #   {"action":"switch","profile":X} plist swap + bootout/bootstrap
        # Anything else -> 400/404. Control work runs in a thread: bootout +
        # bootstrap + model load can take a while; the HTTP answer is just
        # "command dispatched" — the page watches the engine come back via
        # /status on the new port and /sys (splash.port) the whole time.
        p = self.path.split("?", 1)[0]
        if p != "/control":
            self._json({"ok": False, "error": "unknown control path"}, 404)
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            req = json.loads(self.rfile.read(n).decode() or "{}")
        except Exception:
            self._json({"ok": False, "error": "bad json body"}, 400)
            return
        action = req.get("action")
        if action == "restart":
            job = splash_restart
        elif action == "switch":
            profile = req.get("profile")
            if not isinstance(profile, str) or not profile:
                self._json({"ok": False, "error": "profile required"}, 400)
                return
            job = lambda: splash_switch(profile)
        else:
            self._json({"ok": False, "error": "unknown action"}, 400)
            return
        def run():
            try:
                job()
            except Exception as e:
                log("control %s failed: %s" % (action, e))
        threading.Thread(target=run, daemon=True).start()
        self._json({"ok": True, "action": action,
                    "detail": "dispatched — engine restarts asynchronously"})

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
        threading.Thread(target=energy_sampler, daemon=True).start()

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
