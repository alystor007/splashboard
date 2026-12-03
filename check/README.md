# check/

Headless verification — no browser needed.

```sh
npm install                # once; pulls @napi-rs/canvas
node serve-smoke.js        # serve.py end-to-end (fake mactop exporter)
node index-smoke.js        # live dashboard logic (engine + sys tiles)
node mockup-smoke.js       # mockup sim (spawn/drain, states, ledger)
node raster.mjs && node small.mjs   # re-render logo contact sheets
```

The raster step re-pulls geometry from `logo/generate.py`, so it
double-checks the mark at 16/32/64px after any logo edit.

## Push to NAS Gitea

Mirror: `https://192.168.1.105:30008/alystor/splashboard.git`
(branch `master`).

- `splashboard-push.sh` — one-shot: create repo + push + verify
  (ls-remote).
- `splashboard-push2.sh` — plain commit + push.

Both read the token from `/opt/data/home/.nas_gitea_token` and never
echo it.

The NAS cert is expired: push with `git -c http.sslVerify=false` —
the `GIT_SSL_NO_VERIFY` env var is ignored by this box's git.
