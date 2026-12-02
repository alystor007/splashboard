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

Pass it in the page URL — `http://127.0.0.1:8123/?engine=127.0.0.1:8001` —
or edit the `engineBase()` default in `index.html` (one place).

### Reach it from another machine on the LAN

The page already derives the engine host from its own address, so just open
`http://<mac-ip>:8123` from the cube — it will fetch
`http://<mac-ip>:8000/status` automatically.

The one required change is on the Mac: splash refuses cross-origin `/status`
(403, `Origin` checked server-side) until the page's origin is allowed.
Add to the splash launchd plist `ProgramArguments` (then `bootout` +
`bootstrap`, or `launchctl kickstart -k`):

```
--allowed-origin  http://<cube-host>:8123
```

(Use the port your page actually runs on; `--allowed-origin 'http://<cube-ip>:8123'`
also works if you use a fixed IP.) The engine stays keyless on loopback; the
flag only admits that one origin for the browser fetch.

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

## Logo + favicon

`logo/` holds the oscilloscope-pulse mark (the "engine fires" metaphor):
`logo.svg` is the source, `logo/generate.py` the parametric generator
(edit the constants at the top, re-run to re-emit + regenerate the data URI
in `logo/icon-uri.txt`). The favicon is inlined as a `data:` URI in both
`index.html` and `mockup.html` so the page stays a single file with zero
external asset requests.

`mockup.html` is the "Direction A — instrument / engine room" redesign
concept (fake data + a demo bar to drive the states). It is NOT the live
dashboard — `index.html` is.

## Checks (no browser needed)

`check/` is the headless verification suite — it proves logic, not pixels.
After any edit, run from `check/`:

```sh
cd check && npm install          # once; pulls @napi-rs/canvas
node index-smoke.js              # live-dashboard logic (fetch math, cards, ledger)
node mockup-smoke.js             # mockup sim (spawn/drain, states, ledger)
node raster.mjs && node small.mjs  # re-render logo contact sheets (sheet.png, small-zoom.png)
```

The raster step re-pulls the real geometry from `logo/generate.py`, so it
double-checks the mark at 16/32/64px after any logo edit.
