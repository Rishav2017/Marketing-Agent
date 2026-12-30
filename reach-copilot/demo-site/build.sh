#!/usr/bin/env bash
# Puts together what each of the two Vercel projects gets: build.sh <folder>
set -euo pipefail
cd "$(dirname "$0")/.."
out=$1
mkdir -p "$out/api" "$out/web"
rsync -a --delete --exclude __pycache__ src/reach_copilot/ "$out/api/reach_copilot/"
cp demo-site/app.py demo-site/read_source.py demo-site/search.py demo-site/vercel.json scripts/e2e_ai.py scripts/e2e_website.py "$out/api/"
uv export --quiet --locked --no-dev --no-emit-project --no-hashes --format requirements-txt >"$out/api/requirements.txt"
echo 'fakeredis[lua]==2.42.1' >>"$out/api/requirements.txt"
echo '3.12' >"$out/api/.python-version"
rsync -a --delete --exclude node_modules --exclude .next --exclude test-results --exclude '.env*' \
  --exclude .vercel --exclude .gitignore --exclude e2e --exclude performance --exclude 'playwright*' --exclude '*.tsbuildinfo' frontend/ "$out/web/"
cp demo-site/web.vercel.json "$out/web/vercel.json"
echo 'NEXT_PUBLIC_DEMO_SITE=1' >"$out/web/.env.production"
