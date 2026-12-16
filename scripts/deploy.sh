#!/usr/bin/env bash
# scripts/deploy.sh -- deploy prenup-backend on the server under pm2.
#
# GitHub Actions runs it over SSH on every push to main or dev, piping this file from
# the commit being deployed (see .github/workflows/backend-ci-cd.yml):
#
#   ssh deploy-user@server 'bash -s -- <commit-sha>' < scripts/deploy.sh
#
# It can also be run by hand on the server, as the user that owns pm2:
#
#   bash scripts/deploy.sh            # deploy the tip of origin/main
#   bash scripts/deploy.sh <sha>      # deploy that commit (must be on main)
#   bash scripts/deploy.sh --check    # check the server is ready; changes nothing
#
# Steps: fetch -> fast-forward to the commit -> yarn install -> build ->
# pm2 reload -> health check. If install or build fails, the code and dist/
# are put back and the running app is never touched. If the new build does not
# come up healthy, the previous commit and its dist/ are restored and reloaded.
#
# By hand for the development API, in /var/www/prenup-backend-dev:
#
#   APP_DIR=/var/www/prenup-backend-dev APP_NAME=prenup-backend-dev BRANCH=dev \
#     HEALTH_URL=http://127.0.0.1:5100/api bash scripts/deploy.sh
#
# Settings (environment variables, with their defaults, which are production's):
#   APP_DIR       /var/www/prenup-backend
#   APP_NAME      prenup-backend               the pm2 app in ecosystem.config.js
#   BRANCH        main
#   HEALTH_URL    http://127.0.0.1:5000/api    must answer 2xx once the app is up
#   HEALTH_TRIES  30                           attempts, two seconds apart
#   DOC_CHECK     warn                         warn | strict | off: run
#                                              scripts/doc-pipeline-check.js
#                                              (Chromium) before reloading

# Non-interactive SSH sessions do not read ~/.bashrc, so node, yarn and pm2
# installed through nvm are not on PATH yet. Loaded before `set -u`, which
# nvm.sh does not support.
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
fi
export PATH="$PATH:/usr/local/bin:$HOME/.yarn/bin:$HOME/.local/bin"

set -euo pipefail

APP_DIR="${APP_DIR:-/var/www/prenup-backend}"
APP_NAME="${APP_NAME:-prenup-backend}"
BRANCH="${BRANCH:-main}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:5000/api}"
DOC_CHECK="${DOC_CHECK:-warn}"
HEALTH_TRIES="${HEALTH_TRIES:-30}" # two seconds apart

# Never wait for a password prompt that nobody will answer.
export GIT_TERMINAL_PROMPT=0

log() { printf '\n==> %s\n' "$*"; }
warn() { printf '\n!!  %s\n' "$*" >&2; }
fail() {
  printf '\nDEPLOY FAILED: %s\n' "$*" >&2
  exit 1
}

MODE=deploy
TARGET=""
case "${1:-}" in
  --check) MODE=check ;;
  "") ;;
  -*) fail "unknown option $1 (use --check, a commit sha, or nothing)" ;;
  *) TARGET="$1" ;;
esac

# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------

healthy_once() { curl -fsS -o /dev/null --max-time 5 "$HEALTH_URL"; }

# Up and still up: pm2 restarts a process that dies within min_uptime (10s),
# so one good answer straight after a reload is not enough.
wait_healthy() {
  local i
  for ((i = 1; i <= HEALTH_TRIES; i++)); do
    if healthy_once; then
      sleep 12
      healthy_once && return 0
    fi
    sleep 2
  done
  return 1
}

pm2_reload() {
  mkdir -p "$APP_DIR/logs"
  pm2 startOrReload ecosystem.config.js --only "$APP_NAME" --update-env
  pm2 save >/dev/null
}

# --------------------------------------------------------------------------
# --check: report whether this server can be deployed to, change nothing
# --------------------------------------------------------------------------

if [ "$MODE" = check ]; then
  problems=0
  ok() { printf 'OK       %s\n' "$*"; }
  bad() {
    printf 'PROBLEM  %s\n' "$*"
    problems=$((problems + 1))
  }

  echo "user: $(whoami)   host: $(hostname)   app dir: $APP_DIR"
  for cmd in git node yarn pm2 curl flock; do
    if command -v "$cmd" >/dev/null 2>&1; then
      ok "$cmd $("$cmd" --version 2>/dev/null | head -1) ($(command -v "$cmd"))"
    else
      bad "$cmd is not on PATH for $(whoami) in a non-interactive shell"
    fi
  done

  if [ ! -d "$APP_DIR/.git" ]; then
    bad "$APP_DIR is not a git checkout"
  else
    cd "$APP_DIR"
    current="$(git rev-parse --abbrev-ref HEAD)"
    [ "$current" = "$BRANCH" ] && ok "on branch $BRANCH at $(git log -1 --format='%h %s')" ||
      bad "checked out branch is '$current', expected '$BRANCH'"
    [ -z "$(git status --porcelain --untracked-files=no)" ] && ok "no uncommitted changes to tracked files" ||
      bad "uncommitted changes to tracked files (a deploy refuses to run over them): $(git status --porcelain --untracked-files=no | tr '\n' ' ')"
    if git fetch --quiet origin "$BRANCH" 2>/dev/null; then
      ok "git fetch from origin works without a prompt"
      if git merge-base --is-ancestor HEAD "origin/$BRANCH"; then
        ok "origin/$BRANCH can be fast-forwarded to ($(git rev-list --count "HEAD..origin/$BRANCH") new commits)"
      else
        bad "local $BRANCH has commits that are not on origin/$BRANCH, so it cannot be fast-forwarded"
      fi
    else
      bad "git fetch from origin fails non-interactively (the server needs read access to the repo, e.g. a deploy key)"
    fi
    [ -f .env ] && ok ".env present" || bad ".env missing in $APP_DIR"
    grep -q "cwd: \"$APP_DIR\"" ecosystem.config.js && ok "ecosystem.config.js cwd is $APP_DIR" ||
      bad "ecosystem.config.js cwd is not $APP_DIR"
  fi

  if command -v pm2 >/dev/null 2>&1; then
    pm2 describe "$APP_NAME" >/dev/null 2>&1 && ok "pm2 (as $(whoami)) runs '$APP_NAME'" ||
      bad "pm2 for user $(whoami) has no app named '$APP_NAME' (pm2 is per user: deploy as the user that runs it)"
  fi
  healthy_once && ok "health check $HEALTH_URL answers" || bad "health check $HEALTH_URL does not answer 2xx"

  echo
  [ "$problems" -eq 0 ] && echo "Ready to deploy." || echo "$problems problem(s) to fix before deploying."
  exit "$((problems > 0))"
fi

# --------------------------------------------------------------------------
# Deploy
# --------------------------------------------------------------------------

for cmd in git node yarn pm2 curl flock; do
  command -v "$cmd" >/dev/null 2>&1 ||
    fail "$cmd is not on PATH for $(whoami) in a non-interactive shell (run with --check)"
done

cd "$APP_DIR" || fail "$APP_DIR does not exist"
[ -d .git ] || fail "$APP_DIR is not a git checkout"

# One deploy at a time, whether from CI or by hand.
exec 9>"/tmp/${APP_NAME}-deploy.lock"
flock -n 9 || fail "another deploy is already running"

[ "$(git rev-parse --abbrev-ref HEAD)" = "$BRANCH" ] ||
  fail "the server checkout is on '$(git rev-parse --abbrev-ref HEAD)', not '$BRANCH'"
[ -z "$(git status --porcelain --untracked-files=no)" ] ||
  fail "the server checkout has uncommitted changes; commit or remove them first:
$(git status --short --untracked-files=no)"

log "Fetching origin/$BRANCH"
git fetch --prune origin "$BRANCH"
TARGET="${TARGET:-$(git rev-parse "origin/$BRANCH")}"
TARGET="$(git rev-parse --verify "$TARGET^{commit}")" || fail "unknown commit $TARGET"
git merge-base --is-ancestor "$TARGET" "origin/$BRANCH" ||
  fail "commit $TARGET is not on origin/$BRANCH"

PREV="$(git rev-parse HEAD)"
if [ "$TARGET" != "$PREV" ] && git merge-base --is-ancestor "$TARGET" "$PREV"; then
  log "A newer commit ($(git log -1 --format='%h %s')) is already deployed; nothing to do."
  exit 0
fi

echo "running:   $(git log -1 --format='%h %s' "$PREV")"
echo "deploying: $(git log -1 --format='%h %s' "$TARGET")"

RELOADED=0
rollback() {
  warn "Rolling back to $(git log -1 --format='%h %s' "$PREV")"
  git reset --hard --quiet "$PREV"
  yarn install --frozen-lockfile --non-interactive || warn "yarn install during rollback failed"
  if [ -d dist.prev ]; then
    rm -rf dist
    mv dist.prev dist
  fi
  if [ "$RELOADED" = 1 ]; then
    pm2_reload
    if wait_healthy; then warn "Rolled back; the previous version is running."; else warn "Rolled back, but the previous version is not answering either. Check: pm2 logs $APP_NAME"; fi
  else
    warn "Rolled back; the running app was not touched."
  fi
}

log "Updating the checkout"
git merge --ff-only --quiet "$TARGET"

log "Installing dependencies"
yarn install --frozen-lockfile --non-interactive || {
  rollback
  fail "yarn install failed"
}

log "Building"
rm -rf dist.prev
[ -d dist ] && cp -a dist dist.prev
yarn build || {
  rollback
  fail "build failed"
}
[ -f dist/main.js ] || {
  rollback
  fail "build produced no dist/main.js"
}

if [ "$DOC_CHECK" != off ]; then
  log "Checking document generation (Chromium)"
  if ! node scripts/doc-pipeline-check.js --out "${TMPDIR:-/tmp}"; then
    if [ "$DOC_CHECK" = strict ]; then
      rollback
      fail "document generation check failed (see docs/DOCUMENT_GENERATION_RUNBOOK.md)"
    fi
    warn "Document generation check failed; deploying anyway. PDFs may be missing: see docs/DOCUMENT_GENERATION_RUNBOOK.md"
  fi
fi

log "Reloading pm2 app '$APP_NAME'"
RELOADED=1
pm2_reload

log "Waiting for $HEALTH_URL"
if ! wait_healthy; then
  pm2 logs "$APP_NAME" --lines 40 --nostream || true
  rollback
  fail "the new version did not come up healthy"
fi

log "Deployed $(git log -1 --format='%h %s')"
pm2 describe "$APP_NAME" | grep -E "status|uptime|restarts" || true
