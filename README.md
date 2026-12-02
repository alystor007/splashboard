# splashboard

Live dashboard for the incoai **splash** engine (`splash serve`) on Apple
Silicon, plus a **system** section for the host machine. Two self-contained
pages + one tiny stdlib sidecar. No framework, no build step.

![splashboard — mockup, simulated data](media/mockup.gif)

## What it shows

### Engine (from splash `GET /status`, cross-origin, 1 s poll)
- **decode · aggregate** — engine total tok/s (delta of the cumulative decode
  counter, so it is exact, not a sum of estimates) + sparkline + peak.
- **lanes · queue** — active lanes vs planned, waiting requests, oldest wait.
- **kv cache** — active KV vs capacity, prompt-token hit rate, Metal memory
  used vs the `--max-memory` cap.
- **latency** — TTFT + inter-token p50, memory-pressure / thermal warnings.
- **sessions** — one card per *in-flight request*: live tok/s, phase,
  prompt/gen/max, age. Auto-named S1, S2, … — **click a name to rename it**
  (e.g. `CASE`, `tars`). Finished-request ledger (avg tok/s, tokens) below.
- **engine** (collapsed) — p95s, draft acceptance, request totals,
  scheduler/admission, disk cache, restarts.

### System (from mactop, via the sidecar's `/sys`, 2 s poll)
- **GPU** — %, MHz, watts.
- **CPU** — total %, P-core / S-core split, per-core grid.
- **RAM** — used/total, swap, memory pressure.
- **mem bandwidth** — combined GB/s + read/write split.
- **power** — total watts + cpu/gpu/dram split.
- **ane** — powered / idle (from `soc_metrics.ane_active` in mactop's headless
  JSON stream — the exporter's ANE watts channel is pinned 0 on M5 Max;
  no data or 0 renders `IDLE`) + fabric GB/s.
- **thermals & fans** (collapsed) — SoC/GPU temps, thermal state, fan RPMs.

Honest limit: the engine API has no client identity. Cards are per-request
(exact); per-session is inferred from start order + your rename labels.

## Files

| file | what |
|---|---|
| `index.html` | The live dashboard (engine + system). |
| `mockup.html` | "Direction A — instrument / engine room" concept. Fake data only, demo bar drives engine states. System section simulated off real M5 Max numbers. |
| `serve.py` | The sidecar (stdlib only). Serves the static files **and** `/sys`. Runs `mactop --headless --count 0 -p 2112` as a child, reads mactop's built-in Prometheus exporter on `127.0.0.1:2112` for every tile, and captures the headless JSON stream on the child's stdout for the ANE signal (`soc_metrics.ane_active` + `ane_bw_combined_gbs` — the exporter's watts channel is pinned 0 on M5 Max). Each browser poll is a cache read of mactop's own 2 s sampling clock — no per-request sweeps, no second mactop process. Reuses an existing exporter on the port if one is already up. |
| `logo/` | `generate.py` (parametric SVG mark), `logo.svg`, `icon-uri.txt` (base64 favicon data URI). |
| `check/` | Headless verification (see below). |

## Deploy (the splash Mac)

Replaces `python3 -m http.server 8123`. One process, one port, one launchd entry:

```sh
python3 /path/to/splashboard/serve.py 8123
# open http://127.0.0.1:8123
```

launchd plist: `ProgramArguments` → `python3 <repo>/serve.py 8123`, then
reload (`launchctl bootout`/`bootstrap` or `kickstart -k`). The old
`http.server` line goes away.

Requirements on the Mac: `mactop` on `PATH` (brew), and splash's
`--allowed-origin http://localhost:8123` (still required for the
cross-origin `/status` fetch — see below).

### If splash listens on another port
`http://127.0.0.1:8123/?engine=127.0.0.1:8001` — or edit `engineBase()` in
`index.html` (one place).

### If splash runs with an API key
splash's `--api-key` keys **every route but the chat page, `/health` and
`/ready`** — including `/status`. The engine section reads `/status`
cross-origin with no auth header, so with a key set it degrades to "engine
offline" (the system section is unaffected).

Do not put the key in `index.html`: a browser fetch would have to carry it
as a header, and anyone who opens the dashboard can read it from page source
or the network tab. Two ways to make it work:

- **Sidecar proxy (recommended):** `serve.py` fetches
  `http://127.0.0.1:8000/status` server-side with `Authorization: Bearer <key>`
  and exposes it same-origin as `/status`; point `engineBase()` in `index.html`
  at the page's own origin. The key lives in the LaunchAgent's
  `EnvironmentVariables` and never reaches the browser.
- **Inline (trusted loopback/LAN only):** add the key to the `/status` fetch
  in `index.html` (`headers: { Authorization: "***" + KEY }`).
  It works, but the key is visible to anyone who can open the page — treat
  the dashboard as unauthenticated for that key.

### Reach it from another machine on the LAN
The page derives the engine host from its own address, so open
`http://<mac-ip>:8123` and it fetches `http://<mac-ip>:8000/status`
automatically. The required Mac-side change is unchanged: splash refuses
cross-origin `/status` until the page's origin is allowed — add
`--allowed-origin http://<origin>:8123` to splash's plist `ProgramArguments`.
(`/sys` is same-origin, so it needs no CORS.)

### Run it as a service
```sh
sudo launchctl submit -l local.splashboard -- /usr/bin/python3 /path/to/splashboard/serve.py 8123
```

### Sidecar knobs (env vars on the launchd job)
| var | default | meaning |
|---|---|---|
| `MACTOP` | `1` | `0` = plain static server; `/sys` → 503 "telemetry disabled" |
| `MACTOP_BIN` | `mactop` | binary path if not on `PATH` |
| `MACTOP_PROM_PORT` | `2112` | mactop exporter port |
| `MACTOP_INTERVAL_MS` | `2000` | mactop sample cadence |

### `/sys` JSON contract (null-safe on the page)
`{ok, ts, system{model,core_count,...}, cpu{percent,p,s,e,cores[{i,t,p}]},
gpu{percent,freq_mhz}, mem{used_gb,total_gb,swap_used_gb,swap_total_gb,
compressed_gb,pressure_level,pressure_approx},
dram{read_gbs,write_gbs,combined_gbs}, power{total_w,gpu_w,cpu_w,dram_w,
ane_w,system_w}, temp{soc_c,gpu_c,thermal}, fans[{id,name,rpm}],
ane{active,gbs} | null}`
`ane` is sourced from the headless JSON stream (not the exporter); `null` until
the first sample arrives (the page gates no-data to `IDLE`).
`ok:false` → HTTP 503; page shows "mactop offline".

## Logo + favicon
`logo/` holds the oscilloscope-pulse mark ("engine fires"): `logo.svg` is the
source, `logo/generate.py` the parametric generator. The favicon is inlined
as a `data:` URI in both pages — single-file, zero external asset requests.

## Checks (no browser needed)
```sh
cd check && npm install          # once; pulls @napi-rs/canvas
node serve-smoke.js              # serve.py end-to-end (fake mactop exporter)
node index-smoke.js              # live-dashboard logic (engine + sys tiles)
node mockup-smoke.js             # mockup sim (spawn/drain, states, ledger)
node raster.mjs && node small.mjs  # re-render logo contact sheets
```
The raster step re-pulls geometry from `logo/generate.py`, so it double-checks
the mark at 16/32/64px after any logo edit.

## Mirror
NAS Gitea `alystor/splashboard`, branch `master`
(`https://192.168.1.105:30008/alystor/splashboard.git`). Push with
`git -c http.sslVerify=false` (expired NAS cert; the `GIT_SSL_NO_VERIFY` env
var is ignored by this box's git).
