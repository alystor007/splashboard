# check/

Headless verification — no browser needed.

```sh
npm install                # once; pulls @napi-rs/canvas
node serve-smoke.js        # serve.py end-to-end (fake mactop exporter)
node index-smoke.js        # live dashboard logic (engine + sys tiles)
node mockup-smoke.js       # mockup sim (spawn/drain, states, ledger)
python3 control-smoke.py   # splash control: discovery, switch round-trip,
                           #   backup/restore, guard rails (fake HOME, no Mac needed)
python3 energy-smoke.py    # energy accumulator: trapezoid, gap clamp,
                           #   silence, window reset, persistence (no sleeps)
node raster.mjs && node small.mjs   # re-render logo contact sheets
```

The raster step re-pulls geometry from `logo/generate.py`, so it
double-checks the mark at 16/32/64px after any logo edit.

One exception to "no browser": `node mockup-gif.mjs` regenerates the
README hero gif from the live `index.html` (fake trio-scenario data,
scripted model-switch + restart beats). Needs a Chrome/Chromium binary
and ffmpeg; frames are captured at a pinned viewport height because
ffmpeg's image demuxer stops at the first dimension change.

## Push to NAS Gitea

- `splashboard-push.sh` — one-shot: create repo + push + verify
  (ls-remote).
- `splashboard-push2.sh` — plain commit + push.

Both hardcode the mirror URL and read the Gitea token from a local
file (never echo it). The mirror's TLS cert is expired, so they push
with verification disabled — if you push by hand, use
`git -c http.sslVerify=false` (the `GIT_SSL_NO_VERIFY` env var is
ignored by this box's git).
