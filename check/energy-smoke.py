#!/usr/bin/env python3
"""Headless check for the energy accumulator (serve.py) — drives
energy_tick() with explicit time (no sleeps, no Mac, no exporter).

Covers: record-only first sample, trapezoid integration, sleep-gap
clamping, exporter silence (no phantom energy), window reset on engine
restart, persistence across process state, engine-down integration, and
the /sys card payload math.

Run:  python3 check/energy-smoke.py
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
os.environ["HOME"] = os.path.join(tempfile.gettempdir(), "no-home-xyz")  # no LaunchAgents
import serve  # noqa: E402

# point state at a scratch dir (never the repo)
tmp = tempfile.mkdtemp(prefix="splashboard-energy-")
serve.ENERGY_PATH = os.path.join(tmp, "energy.json")
serve._energy = {}

failures = 0


def check(name, cond, extra=None):
    global failures
    if cond:
        print("ok   " + name)
    else:
        failures += 1
        print("FAIL " + name + (("  [" + str(extra) + "]") if extra is not None else ""))


T0 = 1_000_000.0
ENG = T0 - 3600          # engine started 1 h before the first sample
EPS = 1e-9

# 1. first tick: record only (no interval yet)
st = serve.energy_tick(now=T0, watts=100.0, started_at=ENG, decode_tok=0)
check("first tick record-only (wh=0, w, last_ts set)",
      st["wh"] == 0.0 and st["w"] == 100.0 and st["last_ts"] == T0)

# 2. 1799 intervals of 2 s @ 100 W = 3598 s
for i in range(2, 1801):
    st = serve.energy_tick(now=T0 + (i - 1) * 2, watts=100.0,
                           started_at=ENG, decode_tok=1000 * (i - 1))
exp2 = 100.0 * 3598 / 3600.0
check("100 W x 3598 s", abs(st["wh"] - exp2) < EPS, st["wh"])

# 3. trapezoid: 100 -> 200 W over 2 s (avg 150)
st = serve.energy_tick(now=T0 + 3600, watts=200.0, started_at=ENG, decode_tok=1_800_000)
exp3 = exp2 + 150.0 * 2 / 3600.0
check("trapezoid 100->200 W over 2 s", abs(st["wh"] - exp3) < EPS, st["wh"])

# 4. sleep gap: 1000 s jump integrates only ENERGY_GAP_S (30 s) @ 200 W
st = serve.energy_tick(now=T0 + 4600, watts=200.0, started_at=ENG, decode_tok=1_810_000)
exp4 = exp3 + 200.0 * serve.ENERGY_GAP_S / 3600.0
check("sleep gap clamps to 30 s", abs(st["wh"] - exp4) < EPS, st["wh"])

# 5. exporter silence: no interval, no phantom energy
st = serve.energy_tick(now=T0 + 5100, watts=None, started_at=ENG, decode_tok=1_810_000)
check("exporter silence adds nothing", abs(st["wh"] - exp4) < EPS, st["wh"])

# 6. engine restart (new started_at) -> window resets; same tick's watts
#    is the new window's record-only first sample
st = serve.energy_tick(now=T0 + 99999, watts=90.0, started_at=T0 + 99999, decode_tok=1500)
check("engine restart resets the window",
      st["wh"] == 0.0 and st["engine_started_at"] == T0 + 99999 and st["w"] == 90.0)

# 7. persistence: state on disk, reload works
check("state persisted", os.path.exists(serve.ENERGY_PATH))
serve._energy = {}
check("reload from disk",
      serve._energy_load() and serve._energy["engine_started_at"] == T0 + 99999)

# 8. card: payload shape + wh/1k math (delta vs window baseline 1500 ->
#    0 tokens so far -> None; age/avg use real time, presence only).
serve.energy_tick(now=T0 + 99999 + 20, watts=92.0, started_at=T0 + 99999, decode_tok=1500)
card = serve.energy_card()
assert card is not None
exp_wh = round((90.0 + 92.0) / 2.0 * 20 / 3600.0, 2)
check("card payload after reset+samples",
      card["wh"] == exp_wh and card["age_s"] is not None
      and "avg_w" in card and card["last_w"] == 92.0, card)
check("no tokens since baseline -> wh_per_1k_tok None", card["wh_per_1k_tok"] is None)
# tokens flowing: 5 Wh accumulated (synthetic), 1500 -> 6500 delta = 5k
serve._energy["wh"] = 5.0
serve._energy["decode_tok"] = 6500
card = serve.energy_card()
assert card is not None
check("wh_per_1k_tok = wh / (delta/1000)", card["wh_per_1k_tok"] == 1.0, card["wh_per_1k_tok"])

# 9. engine down (started_at None) with existing state: the machine keeps
#    drawing, so integration continues (60 ticks x 2 s @ 80 W = 120 s)
serve._energy = {}
serve.energy_tick(now=T0, watts=80.0, started_at=T0 - 100, decode_tok=10)
for i in range(1, 61):
    serve.energy_tick(now=T0 + i * 2, watts=80.0, started_at=None, decode_tok=10 + 100 * i)
st = serve._energy
check("engine-down still integrates",
      abs(st["wh"] - 80.0 * 120 / 3600.0) < EPS, st["wh"])

# 10. card math on a known state: wh/(delta/1000), rounded to 3 decimals
serve._energy = {"engine_started_at": T0 - 60, "wh": 0.0833, "w": 100.0,
                 "last_ts": T0 + 1000000, "decode_tok": 1234, "decode_tok0": 0}
card = serve.energy_card()
assert card is not None
check("wh_per_1k_tok = wh/(delta/1000) rounded",
      card["wh_per_1k_tok"] == round(0.0833 / (1234 / 1000.0), 3), card["wh_per_1k_tok"])

# 11. no baseline (state predating decode_tok0) -> wh_per_1k_tok None
serve._energy = {"engine_started_at": T0 - 60, "wh": 0.0833, "w": 100.0,
                 "last_ts": T0 + 1000000, "decode_tok": 1234}
card = serve.energy_card()
assert card is not None
check("no baseline -> wh_per_1k_tok None", card["wh_per_1k_tok"] is None)

# 12. no state at all -> card is None (tiles render dashes)
serve._energy = {}
check("empty state -> card None", serve.energy_card() is None)

print()
print("FAILURES: %d" % failures if failures else "ALL PASS")
import shutil
shutil.rmtree(tmp, ignore_errors=True)
sys.exit(1 if failures else 0)
