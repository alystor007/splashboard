# splashboard

Live dashboard for the incoai **splash** engine on Apple Silicon
(`splash serve`) plus a host **system** monitor. Two static pages + one
Python sidecar (stdlib only). No framework, no build step, nothing to
install.

![splashboard — mockup, simulated data](media/mockup.gif)

**Engine** — decode tok/s, lanes/queue, KV cache, latency, one card per
in-flight request (click a name to rename it). From splash `GET /status`,
1 s poll. The engine API has no client identity — per-request is exact,
per-session is inferred from start order + your labels.

**System** — GPU/CPU/RAM, memory bandwidth, power, ANE, thermals & fans.
From `mactop` via the sidecar's `/sys`, 2 s poll.

## 1. Prerequisites (on the Mac running splash)

| needed | why | check |
|---|---|---|
| `python3` | runs the sidecar; stdlib only | `python3 --version` |
| `mactop` on PATH | system tiles (`brew install mactop`, or set `MACTOP_BIN`) | `which mactop` |
| splash started with `--allowed-origin http://localhost:8123` | the page fetches `/status` cross-origin; without it the engine section shows offline | — |

If splash runs with an API key, read **API key** in section 5 first.

## 2. Run it (manual test)

```sh
python3 /Users/alystor/Gitea/splashboard/serve.py 8123
# open http://127.0.0.1:8123
```

One process: static files + mactop child + `/sys`. Replaces the old
`python3 -m http.server 8123`.

## 3. File structure

```
splashboard/
├── index.html          # the dashboard (engine + system)
├── mockup.html         # design concept, fake data
├── serve.py            # sidecar: static files + /sys + mactop child
├── logo/               # logo source: generate.py, logo.svg, icon-uri.txt
├── media/              # mockup gif
├── check/              # headless smoke tests (dev only, see check/README.md)
└── docs/reference.md   # /sys contract, engine internals, ANE caveats
```

## 4. Run as a service (LaunchAgent)

Plist: `~/Library/LaunchAgents/com.alystor.splashboard.plist`

```sh
launchctl bootstrap gui/$UID ~/Library/LaunchAgents/com.alystor.splashboard.plist  # start
launchctl bootout   gui/$UID/com.alystor.splashboard                               # stop
tail -f /Users/alystor/logs/splashboard.log                                        # logs
```

To create it from scratch, save this as
`~/Library/LaunchAgents/com.alystor.splashboard.plist`, then `bootstrap` it:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>com.alystor.splashboard</string>
	<key>ProgramArguments</key>
	<array>
		<string>/usr/bin/python3</string>
		<string>/Users/alystor/Gitea/splashboard/serve.py</string>
		<string>8123</string>
	</array>
	<key>WorkingDirectory</key>
	<string>/Users/alystor/Gitea/splashboard</string>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
		<key>HOME</key>
		<string>/Users/alystor</string>
		<key>PYTHONPATH</key>
		<string></string>
	</dict>
	<key>StandardOutPath</key>
	<string>/Users/alystor/logs/splashboard.log</string>
	<key>StandardErrorPath</key>
	<string>/Users/alystor/logs/splashboard.log</string>
</dict>
</plist>
```

## 5. Modify parameters

| what | where |
|---|---|
| dashboard port | last arg of `serve.py` (plist `ProgramArguments`); default 8123 |
| splash on another port | URL `?engine=127.0.0.1:8001`, or `engineBase()` in `index.html` (one place) |
| system tiles off | plist `EnvironmentVariables` → `MACTOP` = `0` (static page, `/sys` → 503) |
| mactop binary path | `MACTOP_BIN` (default `mactop`) |
| mactop exporter port | `MACTOP_PROM_PORT` (default 2112) |
| mactop sample cadence | `MACTOP_INTERVAL_MS` (default 2000) |

All plist env vars go in the `EnvironmentVariables` dict, then `bootout`
+ `bootstrap` to reload.

### API key (splash running with `--api-key`)

`--api-key` keys every route but the chat page, `/health` and `/ready` —
including `/status`. With a key set the engine section degrades to
"engine offline" (system section unaffected).

Do **not** put the key in `index.html`: a browser fetch carries it as a
header, visible in page source and the network tab to anyone who opens
the dashboard. Two options:

1. **Sidecar proxy (recommended, not yet implemented)** — `serve.py`
   fetches `/status` server-side with `Authorization: Bearer *** and
   re-exposes it same-origin; the page points `engineBase()` at its own
   origin. Key lives in the plist `EnvironmentVariables`
   (`SPLASH_API_KEY`), never reaches the browser. Needs a small addition
   to `serve.py` before it works.
2. **Inline (trusted loopback/LAN only)** — add
   `headers: { Authorization: "***" + KEY }` to the `/status` fetch in
   `index.html`. Works, but anyone who can open the page has the key —
   treat the dashboard as unauthenticated for it.

### Reach it from another machine on the LAN

Open `http://<mac-ip>:8123` — the page derives the engine host from its
own address. Only change needed: add
`--allowed-origin http://<mac-ip>:8123` to splash's plist
`ProgramArguments`. (`/sys` is same-origin, no CORS needed.)
