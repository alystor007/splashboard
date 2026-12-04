#!/usr/bin/env python3
"""Headless check for serve.py's splash control logic — no Mac needed.

Uses a fake HOME with a fake LaunchAgents dir + the real plist shape
(27b active, q4-35b parked under profiles). launchctl does not exist on
this box, so the REAL code path exercises the failure/restore branch; the
success branch is tested by monkeypatching _launchctl.

Run:  python3 check/control-smoke.py
"""
import os
import plistlib
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import serve  # noqa: E402

# exact plist from the 2026-12-04 design (Alex verified the shape)
PLIST_XML = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>com.alystor.splash</string>
\t<key>ProgramArguments</key>
\t<array>
\t  <string>/opt/homebrew/bin/splash</string>
\t  <string>serve</string>
\t  <string>--max-cache-disk</string>
\t  <string>32G</string>
\t  <string>--idle-release</string>
\t  <string>off</string>
\t  <string>--max-concurrent-requests</string>
\t  <string>2</string>
\t  <string>--host</string>
\t  <string>0.0.0.0</string>
\t  <string>--allowed-origin</string>
\t  <string>http://192.168.1.37:8123</string>
\t  <!-- profile: 27b-q6 (active) -->
\t  <string>--model</string>
\t  <string>unsloth/Qwen3.8-27B-GGUF:UD-Q6_K</string>
\t  <string>--port</string>
\t  <string>8000</string>
\t  <string>--max-memory</string>
\t  <string>48G</string>
\t  <string>--max-context</string>
\t  <string>256K</string>
\t  <!-- /profile: 27b-q6 -->
\t  </array>
\t<key>profiles</key>
\t<dict>
\t  <key>q4-35b</key>
\t  <array>
\t    <string>--model</string>
\t    <string>unsloth/Qwen4-35B-A3B-GGUF:UD-Q6_K</string>
\t    <string>--port</string>
\t    <string>8001</string>
\t    <string>--max-memory</string>
\t    <string>48G</string>
\t    <string>--max-context</string>
\t    <string>320K</string>
\t  </array>
\t</dict>
\t<key>WorkingDirectory</key>
\t<string>/Users/alystor</string>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>StandardOutPath</key>
\t<string>/Users/alystor/logs/splash.log</string>
\t<key>StandardErrorPath</key>
\t<string>/Users/alystor/logs/splash.log</string>
</dict>
</plist>
"""

failures = 0


def check(name, cond, extra=""):
    global failures
    if cond:
        print("ok   " + name)
    else:
        failures += 1
        print("FAIL " + name + (("  [" + extra + "]") if extra else ""))


def main():
    tmp = tempfile.mkdtemp(prefix="splashboard-ctl-")
    home = os.path.join(tmp, "home")
    la = os.path.join(home, "Library", "LaunchAgents")
    os.makedirs(la)
    other = os.path.join(la, "com.other.plist")
    with open(other, "wb") as f:
        f.write(b'<?xml version="1.0"?><plist version="1.0"><dict>'
                b'<key>ProgramArguments</key><array>'
                b'<string>/usr/local/bin/other</string><string>run</string>'
                b'</array></dict></plist>')
    plist_path = os.path.join(la, "com.alystor.splash.plist")
    with open(plist_path, "wb") as f:
        f.write(PLIST_XML.encode())
    original = open(plist_path, "rb").read()

    # point serve at the fake home (discovery is expanduser-based)
    os.environ["HOME"] = home
    serve._splash_ver = None

    # ── discovery ──
    check("discovers the splash plist by signature", serve.find_splash_plist() == plist_path,
          str(serve.find_splash_plist()))

    # ── splash_state ──
    st = serve.splash_state()
    check("state: available + label", st["available"] and st["label"] == "com.alystor.splash")
    check("state: active port 8000", st["port"] == 8000)
    check("state: active profile None (27b not parked, is the live one)", st["active"] is None)
    check("state: model", st["model"] == "unsloth/Qwen3.8-27B-GGUF:UD-Q6_K")
    check("state: parked q4-35b", "q4-35b" in st["profiles"]["parked"])
    check("state: engine_up False (nothing listening)", st["engine_up"] is False)

    # ── real launchctl absent (Linux) → switch must fail AND restore ──
    r = serve.splash_switch("q4-35b")
    check("switch fails cleanly without launchctl", r["ok"] is False and "bootout" in r.get("error", ""), str(r))
    check("plist restored byte-equivalent after failed switch",
          plistlib.loads(open(plist_path, "rb").read()) == plistlib.loads(original))
    check("no stray .bak after failed switch", not os.path.exists(plist_path + ".bak"))

    # ── monkeypatched launchctl → full success path ──
    calls = []

    def fake_launchctl(args, timeout=30):
        calls.append(args)
        return 0, ""

    real = serve._launchctl
    serve._launchctl = fake_launchctl
    r = None
    try:
        r = serve.splash_switch("q4-35b")
    finally:
        serve._launchctl = real

    check("switch ok", r["ok"] is True and r["active"] == "q4-35b" and r["port"] == "8001", str(r))
    check("launchctl order: bootout then bootstrap",
          [c[0] for c in calls] == ["bootout", "bootstrap"] and calls[1][2] == plist_path, str(calls))
    check("bootstrap uses gui domain", calls[1][1].startswith("gui/"))

    d = plistlib.loads(open(plist_path, "rb").read())
    argv = d["ProgramArguments"]
    check("q4 flags spliced after shared (in profile order)",
          argv[-8:] == ["--model", "unsloth/Qwen4-35B-A3B-GGUF:UD-Q6_K",
                        "--port", "8001",
                        "--max-memory", "48G", "--max-context", "320K"], str(argv))
    check("shared flags intact", argv[:2] == ["/opt/homebrew/bin/splash", "serve"]
          and "--max-cache-disk" in argv and argv[argv.index("--allowed-origin") + 1] == "http://192.168.1.37:8123")
    # parked keys are deterministic (model, owner stripped) — plist comments
    # don't survive a rewrite, so the server-derived key is the contract
    K27 = "Qwen3.8-27B-GGUF:UD-Q6_K"
    KQ4 = "Qwen4-35B-A3B-GGUF:UD-Q6_K"
    check("27b parked under deterministic key", d["profiles"].get(K27) ==
          ["--model", "unsloth/Qwen3.8-27B-GGUF:UD-Q6_K", "--port", "8000",
           "--max-memory", "48G", "--max-context", "256K"])
    check("q4 no longer parked", KQ4 not in d["profiles"])
    check("no .bak after success", not os.path.exists(plist_path + ".bak"))

    # ── round trip back (target = deterministic key, as /sys reports) ──
    calls.clear()
    serve._launchctl = fake_launchctl
    r = None
    try:
        r = serve.splash_switch(K27)
    finally:
        serve._launchctl = real
    check("round trip ok", r["ok"] is True and r["port"] == "8000", str(r))
    d2 = plistlib.loads(open(plist_path, "rb").read())
    check("round trip argv restored", d2["ProgramArguments"] == plistlib.loads(original)["ProgramArguments"])
    check("round trip q4 parked again", KQ4 in d2["profiles"] and K27 not in d2["profiles"])

    # ── bootstrap race: EIO on the first attempts, success later ──
    # launchd tears the label down asynchronously after bootout, so the very
    # next bootstrap can fail with "5: Input/output error" (2026-12-04: the
    # engine was left dead). The retry loop must ride it out, and a bootstrap
    # that never lands must still restore the previous plist.
    calls.clear()
    attempts = {"n": 0}

    def flaky_launchctl(args, timeout=30):
        calls.append(args)
        if args[0] == "bootstrap":
            attempts["n"] += 1
            if attempts["n"] <= 2:
                return 1, "Bootstrap failed: 5: Input/output error"
        return 0, ""

    serve._launchctl = flaky_launchctl
    r = None
    try:
        # after the round trip the parked key is the deterministic one, not
        # the hand-written "q4-35b" (server-derived key is the contract)
        r = serve.splash_switch(KQ4)
    finally:
        serve._launchctl = real
    check("switch survives the bootstrap EIO race",
          r["ok"] is True and r["active"] == KQ4 and r["port"] == "8001", str(r))
    check("bootstrap retried until it landed",
          [c[0] for c in calls] == ["bootout", "bootstrap", "bootstrap", "bootstrap"], str(calls))
    check("no .bak after retried success", not os.path.exists(plist_path + ".bak"))
    post_race = open(plist_path, "rb").read()  # q4 active now

    calls.clear()
    serve._launchctl = lambda args, timeout=30: (
        (0, "") if args[0] == "bootout" else (1, "Bootstrap failed: 5: Input/output error"))
    r = None
    try:
        r = serve.splash_switch(K27)
    finally:
        serve._launchctl = real
    check("persistent bootstrap failure aborts + restores the plist",
          r["ok"] is False and "bootstrap" in r.get("error", "")
          and plistlib.loads(open(plist_path, "rb").read()) == plistlib.loads(post_race), str(r))
    check("no stray .bak after persistent failure", not os.path.exists(plist_path + ".bak"))
    with open(plist_path, "wb") as f:
        f.write(original)  # restore for the guard-rails section

    # ── guard rails ──
    # "already active": a parked profile whose model == the live model
    # (only reachable via hand-edited plist; the UI hides the active chip)
    dup = dict(plistlib.loads(open(plist_path, "rb").read()))
    dup["profiles"]["dup-27b"] = ["--model", "unsloth/Qwen3.8-27B-GGUF:UD-Q6_K",
                                  "--port", "8999",
                                  "--max-memory", "48G", "--max-context", "256K"]
    with open(plist_path, "wb") as f:
        f.write(plistlib.dumps(dup, sort_keys=False))
    r = serve.splash_switch("dup-27b")
    check("switch to the live model refused", r["ok"] is False and "already active" in r.get("error", ""), str(r))
    with open(plist_path, "wb") as f:
        f.write(original)  # restore for later sections
    r = serve.splash_switch("nope")
    check("unknown profile refused", r["ok"] is False and "unknown" in r.get("error", ""), str(r))
    r = serve.splash_restart()
    check("restart returns structured result", isinstance(r, dict) and "ok" in r)

    # ── no splash at all (empty LaunchAgents) ──
    os.remove(plist_path)
    st = serve.splash_state()
    check("no plist → available False, no raise", st["available"] is False and st["ok"] is True)
    r = serve.splash_switch("q4-35b")
    check("switch with no plist refused", r["ok"] is False and "not found" in r.get("error", ""), str(r))

    # ── release version: fake splash install layout ──
    bindir = os.path.join(tmp, "bin")
    install = os.path.join(tmp, "splash-install")
    os.makedirs(install)
    with open(os.path.join(install, "release.json"), "w") as f:
        f.write('{"version": "1.7.6"}')
    splash_stub = os.path.join(install, "splash")
    with open(splash_stub, "w") as f:
        f.write("#!/bin/sh\n")
    os.chmod(splash_stub, 0o755)
    os.makedirs(bindir)
    os.symlink(splash_stub, os.path.join(bindir, "splash"))
    os.environ["PATH"] = bindir + os.pathsep + os.environ["PATH"]
    serve._splash_ver = None
    check("release version found via splash binary (symlink resolved)",
          serve.splash_release_version() == "1.7.6", str(serve.splash_release_version()))

    # ── /sys splash block shape ──
    os.environ.pop("HOME", None)
    print()
    print("FAILURES: %d" % failures if failures else "ALL PASS")
    shutil.rmtree(tmp, ignore_errors=True)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
