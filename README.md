# splashboard

One-file live dashboard for the incoai **splash** engine (`splash serve`).
No build, no server, no dependencies: a single `index.html` that polls the
engine's `GET /status` once per second and renders it.

## What it shows (only what matters)

- **decode · aggregate** — engine total tok/s (from the cumulative decode
  counter, so it is exact, not a sum of estimates) + 3-minute sparkline + peak.
- **lanes · queue** — active lanes vs the planned lane count (green dots),
  waiting requests and how long the oldest has waited.
- **kv cache** — active KV GB vs capacity (bar), prompt-token cache hit rate,
  Metal memory used vs the `--max-memory` cap.
- **latency** — TTFT and inter-token p50, plus memory-pressure / thermal
  warnings.
- **sessions** — one card per *in-flight request*: live per-request tok/s
  (delta of `generated_tokens`), phase, prompt size, generated/max, age.
  Each request is auto-named S1, S2, … in start order — **click a name to
  rename it** (e.g. `CASE`, `tars`) so you can see which session is which.
  A finished-request ledger (avg tok/s, total tokens) sits below.
- **engine** (collapsed) — p95s, draft acceptance, request totals,
  scheduler/admission counts, disk cache use, engine restarts.

Honest limit: the engine's API has no client identity. Cards are per-request
(exact); per-session is inferred from start order + your rename labels.

## Deploy (on the Mac that runs splash)

```sh
git clone https://192.168.1.105:30008/alystor/splashboard.git   # -k if the cert is self-signed
cd splashboard
python3 -m http.server 8123
# open http://127.0.0.1:8123 in the Mac's browser
```

That's it. The page talks to `http://127.0.0.1:8000/status` (splash default
port). No API key needed — the page is served from the same machine.

### If splash listens on another port

```sh
python3 -c "import re,io; p=io.open('index.html').read(); io.open('index.html','w').write(p.replace('127.0.0.1:8000','127.0.0.1:8001'))"
```
(one place in the file, the fetch base)

### Reach it from another machine on the LAN

splash serves a browser page only when you allow its origin — add to the
splash plist `ProgramArguments` (then bootout + bootstrap):

```
--allowed-origin  http://cube-host:8123
```

and point the page at the Mac's IP instead of `127.0.0.1` (same `sed`-style
replace as above).

### Run it as a service (optional)

```sh
sudo launchctl submit -l local.splashboard -- /usr/bin/python3 -m http.server 8123 --bind 127.0.0.1 --directory /path/to/splashboard
```

## Fields used

All from `GET /status` (schema_version 8): `active_requests[]`
(`id`, `phase`, `prompt_tokens`, `generated_tokens`, `max_new_tokens`,
`age_ms`), `state.active_lanes`, `memory_plan.budget.maximum_batch_width` /
`kv_capacity_bytes` / `hard_budget_bytes`, `kv.active_bytes`, `metrics`
(`decode_output_tokens`, `decode_wall_ms`, `ttft_ms`, `itl_ms`,
`draft_acceptance_rate`), `admission`, `scheduler`, `cache.token_hit_rate`,
`memory_actual`, `memory_pressure`, `thermal_state`, `transport`,
`instance`.
