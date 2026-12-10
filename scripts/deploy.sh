#!/bin/bash
# Run every minute from cron on the server: pulls new commits from origin/main and redeploys.
# Skips quietly when nothing changed or when a deploy is already running.
cd "$(dirname "$0")/.." || exit 1
exec 9>.deploy.lock && flock -n 9 || exit 0
{
  git fetch -q origin main || exit 1
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] && exit 0
  echo "$(date -Is) deploying $(git rev-parse --short origin/main)"
  if git merge -q --ff-only origin/main && docker compose up -d --build 2>&1 | tail -n 3; then echo "$(date -Is) done"; else echo "$(date -Is) FAILED"; fi
  exit
}
