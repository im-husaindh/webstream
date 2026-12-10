#!/bin/bash
# Run every minute from cron on the server: tests new commits from origin/main, and deploys them only if the tests pass.
# Skips quietly when nothing changed, when a deploy is already running, or when this commit already failed.
cd "$(dirname "$0")/.." || exit 1
exec 9>.deploy.lock && flock -n 9 || exit 0
{
  git fetch -q origin main || exit 1
  new=$(git rev-parse origin/main)
  [ "$(git rev-parse HEAD)" = "$new" ] && exit 0
  [ "$(cat .deploy.failed 2>/dev/null)" = "$new" ] && exit 0
  echo "$(date -Is) testing ${new:0:7}"
  dir=$(mktemp -d) && git archive "$new" | tar -x -C "$dir"
  if out=$(docker run --rm -v "$dir:/app:ro" -w /app node:22-slim sh -c 'node --test test/*.test.js' 2>&1); then
    rm -rf "$dir"
    echo "$(date -Is) tests passed, deploying"
    if git merge -q --ff-only "$new" && docker compose up -d --build 2>&1 | tail -n 3; then echo "$(date -Is) done"; else echo "$(date -Is) FAILED to deploy"; fi
  else
    rm -rf "$dir"
    echo "$new" > .deploy.failed
    echo "$(date -Is) TESTS FAILED, not deployed (fix and push again)"
    echo "$out" | tail -n 25
  fi
  exit
}
