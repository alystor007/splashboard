# splashboard — reference

The deep stuff the README doesn't need: engine tile mechanics, the `/sys`
contract, and the ANE/exporter caveats.

## Engine section

From splash `GET /status` (cross-origin, 1 s poll).

- **decode · aggregate** — engine total tok/s. Computed as the *delta of
  the cumulative decode counter* between polls, so it is exact rather than
  a sum of per-request estimates. Sparkline + peak.
- **lanes · queue** — active lanes vs planned, waiting requests, oldest
  wait.
- **kv cache** — active KV vs capacity, prompt-token hit rate, Metal
  memory used vs the `--max-memory` cap.
- **latency** — TTFT + inter-token p50, memory-pressure / thermal
  warnings.
- **sessions** — one card per *in-flight request*: live tok/s, phase,
  prompt/gen/max, age. Auto-named S1, S2, …; click a name to rename it
  (e.g. `CASE`, `tars`). Finished-request ledger (avg tok/s, tokens)
  below.
- **engine** (collapsed) — p95s, draft acceptance, request totals,
  scheduler/admission, disk cache, restarts.

Honest limit: the engine API has no client identity. Cards are per-request
(exact); per-session is inferred from start order + rename labels.

## System section

From mactop, via the sidecar's `/sys` (2 s poll).

- **GPU** — %, MHz, watts.
- **CPU** — total %, P-core / S-core split, per-core grid.
- **RAM** — used/total, swap, memory pressure.
- **mem bandwidth** — combined GB/s + read/write split.
- **power** — total watts + cpu/gpu/dram split.
- **energy** — Wh since the engine's last start + window age, avg W, and
  Wh per 1k tokens (see below).
- **ane** — powered / idle + fabric GB/s.
- **thermals & fans** (collapsed) — SoC/GPU temps, thermal state, fan RPMs.

## `/sys` JSON contract

Null-safe on the page.

```
{ok, ts,
 system{model, core_count, ...},
 cpu{percent, p, s, e, cores[{i,t,p}]},
 gpu{percent, freq_mhz},
 mem{used_gb, total_gb, swap_used_gb, swap_total_gb, compressed_gb,
     pressure_level, pressure_approx},
 dram{read_gbs, write_gbs, combined_gbs},
 power{total_w, gpu_w, cpu_w, dram_w, ane_w, system_w},
 temp{soc_c, gpu_c, thermal},
 fans[{id, name, rpm}],
 ane{active, gbs} | null,
 splash{version, port, model, active, up,
        profiles{key: {model, port}}}   ← only when the splash
                                          LaunchAgent is found,
 energy{wh, age_s, avg_w, last_w, wh_per_1k_tok, since} | null}
```

- `ane` is sourced from the headless JSON stream (not the exporter);
  `null` until the first sample arrives — the page gates no-data to
  `IDLE`.
- `ok:false` → HTTP 503; the page shows "mactop offline".

## How serve.py gets system data

- Spawns `mactop --headless --count 0 -p 2112` as a child (reuses an
  existing exporter on the port if one is already up).
- Reads mactop's built-in Prometheus exporter on `127.0.0.1:2112` for
  every tile.
- Captures the headless JSON stream on the child's stdout for the ANE
  signal (`soc_metrics.ane_active` + `ane_bw_combined_gbs`).
- Each browser poll is a cache read of mactop's own 2 s sampling clock —
  no per-request sweeps, no second mactop process.

### Energy card — how the Wh is computed

mactop exports **instantaneous** watts (`mactop_power_watts{component=
"total"}`), not a cumulative counter, so serve.py integrates on its own
2 s clock:

- A **daemon thread** (not request-time) samples every 2 s, so the Wh
  keeps growing while nobody has the page open.
- Integration is the **trapezoid** over the total-watts signal —
  `(w_prev + w_now)/2 × dt`. 2 s over a slow thermal signal is plenty.
- **Gap clamp** (`ENERGY_GAP_S = 30 s`): a jump bigger than 30 s between
  samples (sleep/wake, exporter hiccup, long jank) integrates only 30 s
  — a phantom spike would be worse than the hole.
- The **window resets** when the engine's `instance.started_at` changes
  (restart, profile switch, upgrade), so the card always reads
  "since *this* engine run". serve.py reads the engine's `/status`
  server-side — no `Origin` header, which splash's origin policy admits
  (it only checks browsers), and loopback is an allowed host.
- State persists to `energy.json` (gitignored) across serve.py restarts;
  the engine-down case keeps integrating — the machine still draws.
- `wh_per_1k_tok` = window Wh ÷ (decode-output tokens since the window
  baseline), i.e. the cost of **inference**, not of the box idling. The
  baseline is the counter at the first sample of the window, so a
  serve.py restart mid-window can't poison the ratio.
- `energy` is present on `/sys` even when telemetry is off (503), like
  the `splash` block; `null` until the first sample lands.

### The ANE caveat (M5 Max)

The exporter's ANE watts channel is pinned 0 on M5 Max, so ANE watts are
not used; powered/idle comes from `soc_metrics.ane_active` in the headless
stream, and no data or 0 renders `IDLE`.

## Logo + favicon

`logo/` holds the oscilloscope-pulse mark ("engine fires"): `logo.svg` is
the source, `logo/generate.py` the parametric generator. The favicon is
inlined as a `data:` URI in both pages — single file, zero external asset
requests.
