#!/bin/sh
set -e
cd /opt/data/home/splashboard
git add -A
git commit -q -m "LAN viewing: derive engine host from page location + ?engine= override

- engineBase(): page served from the Mac (loopback or LAN IP) now fetches
  <same-host>:8000 automatically; ?engine=HOST:PORT overrides (non-default port)
- README: LAN section corrected — verified splash 403s any cross-origin /status
  (Origin checked server-side), so the ONLY Mac-side change is adding
  --allowed-origin to the splash plist ProgramArguments + reload
- smoke harness updated for host derivation (still green: agg math, per-req rate, ledger)"
TOK=$(cat /opt/data/home/.nas_gitea_token)
git remote set-url origin "https://alystor:${TOK}@192.168.1.105:30008/alystor/splashboard.git"
GIT_SSL_NO_VERIFY=1 timeout 60 git push origin master 2>&1
git remote set-url origin "https://192.168.1.105:30008/alystor/splashboard.git"
echo "PUSHED: $(git rev-parse --short HEAD)"
