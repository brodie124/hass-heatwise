#!/bin/sh
# Entry point of the Playwright runner container (dev/e2e/docker-compose.yml, service `runner`).
# Arguments are passed to `npx playwright` (e.g. `test --project=m360-light`).
set -e
cd /repo/e2e

# Install the (Linux) dependencies into the container's own node_modules volume when the lockfile changed.
hash=$(sha256sum package-lock.json | cut -d' ' -f1)
if [ "$(cat node_modules/.lock-hash 2>/dev/null)" != "$hash" ]; then
  echo "[runner] npm ci"
  npm ci --no-audit --no-fund --loglevel=error
  echo "$hash" > node_modules/.lock-hash
fi

# localhost:<port> -> the HA container, so the origin matches native runs.
node runner/forward.mjs &

# Wait until HA answers through the forwarder.
i=0
until node -e "fetch('http://localhost:'+process.env.HW_E2E_PORT+'/manifest.json').then(()=>process.exit(0),()=>process.exit(1))" ; do
  i=$((i+1))
  if [ "$i" -gt 60 ]; then echo "[runner] Home Assistant is not reachable at localhost:$HW_E2E_PORT"; exit 1; fi
  sleep 1
done

exec npx playwright "$@"
