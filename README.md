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

**Engine control** — on a Mac where the splash LaunchAgent is found (its
plist carries a `profiles` dict of parked model/port/memory/context sets),
**profile chips** switch models: clicking a parked chip swaps the plist
and restarts the engine on the new port; **`⟳ restart`** (red on purpose —
it kills running requests) relaunches the current one. The collapsible
**ENGINE** label at the bottom carries the **splash engine version**
(from the install's `release.json`).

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
python3 /path/to/splashboard/serve.py 8123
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

Plist: `~/Library/LaunchAgents/com.splashboard.plist`

```sh
launchctl bootstrap gui/$UID ~/Library/LaunchAgents/com.splashboard.plist  # start
launchctl bootout   gui/$UID/com.splashboard                               # stop
tail -f /tmp/splashboard.log                                               # logs
```

To create it from scratch, save this as
`~/Library/LaunchAgents/com.splashboard.plist`, then `bootstrap` it:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>com.splashboard</string>
	<key>ProgramArguments</key>
	<array>
		<string>/usr/bin/python3</string>
		<string>/path/to/splashboard/serve.py</string>
		<string>8123</string>
	</array>
	<key>WorkingDirectory</key>
	<string>/path/to/splashboard</string>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
		<key>HOME</key>
		<string>/path/to/home</string>
		<key>PYTHONPATH</key>
		<string></string>
	</dict>
	<key>StandardOutPath</key>
	<string>/tmp/splashboard.log</string>
	<key>StandardErrorPath</key>
	<string>/tmp/splashboard.log</string>
</dict>
</plist>
```

## 5. Modify parameters

| what | where |
|---|---|
| dashboard port | last arg of `serve.py` (plist `ProgramArguments`); default 8123 |
| splash on another port | URL `?engine=127.0.0.1:8001` (pins it; profile switches then don't re-point), or `engineBase()` in `index.html` (one place) |
| system tiles off | plist `EnvironmentVariables` → `MACTOP` = `0` (static page, `/sys` → 503; the splash control block still works) |
| mactop binary path | `MACTOP_BIN` (default `mactop`) |
| mactop exporter port | `MACTOP_PROM_PORT` (default 2112) |
| mactop sample cadence | `MACTOP_INTERVAL_MS` (default `2000`) |
| logs | `StandardOutPath` + `StandardErrorPath` in the plist (default `/tmp/splashboard.log`) |

All plist env vars go in the `EnvironmentVariables` dict, then `bootout`
+ `bootstrap` to reload.

### Engine control (splash LaunchAgent on this Mac)

When the sidecar finds the splash LaunchAgent in
`~/Library/LaunchAgents` (signature: `ProgramArguments` = splash binary +
`serve`; the label is read from the plist itself — nothing hardcoded),
`/sys` carries a `splash` block: `version` (from the install's
`release.json`), the active `port`/`model`, and `profiles` — one entry
per parked profile (and the active one under its deterministic key). The
header renders those as chips + a `⟳ restart` button.

- **Restart** — `POST /control {"action":"restart"}` →
  `launchctl kickstart -k gui/<uid>/<label>`. Same model, no file edit.
- **Switch** — `POST /control {"action":"switch","profile":KEY}` →
  the model-specific argv (`--model --port --max-memory
  --max-context`) is moved into the plist's `profiles` dict under the
  outgoing model's key, the target profile's flags are spliced into
  `ProgramArguments`, then `bootout` + `bootstrap` (launchd re-reads the
  file; `kickstart` alone would keep the old args). The page re-points
  its `/status` endpoint at the new port from `/sys` — no reload.

Safety: the previous plist content is copied to `<plist>.bak` before any
edit and restored if either launchctl step fails; the new argv must
parse and contain exactly one of each profile flag or the switch is
refused before anything is written. A `.bak` left on disk means a
failed switch needs a look. Control is unauthenticated by design
(trusted LAN) — don't expose this port beyond it.

Adding a profile: park it under `profiles` in the splash plist (a 4-flag
array, same shape as the existing one); it appears as a chip
automatically.

Reference shape of the splash LaunchAgent plist (placeholders — no real
usernames, hosts or IPs). Whether splash's installer or your own hands
put it in `~/Library/LaunchAgents`, discovery reads whatever is on disk.
The switch **owns the four marked flags at runtime** — it moves them
between `ProgramArguments` and `profiles` on every model swap (a `.bak`
guards every edit). Park new profiles by hand while splash is stopped.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>com.splash</string> <!-- free-form: discovery reads the label from the file -->
	<key>ProgramArguments</key>
	<array>
		<string>/opt/homebrew/bin/splash</string>
		<string>serve</string>
		<string>--max-cache-disk</string>
		<string>32G</string>
		<string>--idle-release</string>
		<string>off</string>
		<string>--max-concurrent-requests</string>
		<string>2</string>
		<string>--host</string>
		<string>0.0.0.0</string>
		<string>--allowed-origin</string>
		<string>http://&lt;mac-ip&gt;:8123</string>
		<!-- the four flags the switch moves: -->
		<string>--model</string>
		<string>&lt;model-id&gt;</string>
		<string>--port</string>
		<string>&lt;port&gt;</string>
		<string>--max-memory</string>
		<string>&lt;e.g. 48G&gt;</string>
		<string>--max-context</string>
		<string>&lt;e.g. 256K&gt;</string>
	</array>
	<key>profiles</key>
	<dict>
		<key>&lt;parked-model-id&gt;</key>
		<array>
			<string>--model</string>
			<string>&lt;parked-model-id&gt;</string>
			<string>--port</string>
			<string>&lt;parked-port&gt;</string>
			<string>--max-memory</string>
			<string>&lt;e.g. 48G&gt;</string>
			<string>--max-context</string>
			<string>&lt;e.g. 256K&gt;</string>
		</array>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>StandardOutPath</key>
	<string>/tmp/splash.log</string>
	<key>StandardErrorPath</key>
	<string>/tmp/splash.log</string>
</dict>
</plist>
```

### API key (splash running with `--api-key`)

**Pending** — splash running with `--api-key` is not supported yet
(engine section shows "engine offline").

**Stopgap (trusted loopback/LAN only):** in `index.html`, add
`const KEY = "paste-key";` after the `const POLL_MS` line, and in the
`tick()` function replace

```js
const r=await fetch(engineBase()+"/status",{cache:"no-store"});
```

with

```js
const r=await fetch(engineBase()+"/status",{cache:"no-store",headers:{Authorization:"***"+KEY}});
```

The key is readable from page source and the network tab by anyone who
can open the page.

### Reach it from another machine on the LAN

Open `http://<mac-ip>:8123` — the page derives the engine host from its
own address. Only change needed: add
`--allowed-origin http://<mac-ip>:8123` to splash's plist
`ProgramArguments`. (`/sys` is same-origin, no CORS needed.)
