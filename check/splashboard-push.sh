#!/bin/sh
# one-shot: create Gitea repo + push splashboard + verify. token read from file, never echoed.
set -e
GITEA=https://192.168.1.105:30008
TOK=$(cat /opt/data/home/.nas_gitea_token)
[ -n "$TOK" ] || { echo "NO TOKEN in file"; exit 2; }

echo "== 1) create repo"
code=$(curl -sk --max-time 30 -o /tmp/gh_create.json -w "%{http_code}" -X POST \
  -H "Authorization: token $TOK" -H "Content-Type: application/json" \
  -d '{"name":"splashboard","private":true,"auto_init":false}' \
  "$GITEA/api/v1/user/repos")
echo "create http=$code"
case "$code" in
  201|409) : ;;   # created, or already existed from a prior attempt
  *) echo "create FAILED:"; head -c 300 /tmp/gh_create.json; echo; exit 3 ;;
esac

echo "== 2) push"
cd /opt/data/home/splashboard
BR=$(git rev-parse --abbrev-ref HEAD)
echo "branch=$BR"
git remote remove origin 2>/dev/null || true
git remote add origin "https://alystor:${TOK}@192.168.1.105:30008/alystor/splashboard.git"
GIT_SSL_NO_VERIFY=1 timeout 60 git push -u origin "$BR"
git remote set-url origin "https://192.168.1.105:30008/alystor/splashboard.git"   # token out of local config

echo "== 3) verify (ls-remote)"
timeout 30 git ls-remote origin | head -5
echo "PUSH DONE"
