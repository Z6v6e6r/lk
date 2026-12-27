#!/usr/bin/env bash
set -euo pipefail
umask 027

RUN_KIND=${1:-}
INSTALL_ROOT=${RATING_WORKER_INSTALL_ROOT:-/opt/padlhub-rating-worker}
LOG_DIR=${RATING_WORKER_LOG_DIR:-/var/log/padlhub-rating-worker}
# Whole-run scheduling is separate from the short canonical data phases.
LOCK_FILE=${RATING_WORKER_SCHEDULE_LOCK_FILE:-/var/lock/padlhub-rating-schedule.lock}
if [[ "$LOCK_FILE" == "${RATING_WORKER_LOCK_FILE:-/var/lock/padlhub-rating-worker.lock}" ]]; then
  echo "Schedule and personal-rating data locks must use distinct paths" >&2
  exit 64
fi

case "$RUN_KIND" in
  game-results)
    LOG_FILE="$LOG_DIR/game-results.log"
    HARD_TIMEOUT_SECONDS=${RATING_WORKER_GAME_RESULTS_HARD_TIMEOUT_SECONDS:-55}
    WORKER_ARGS=(--game-results-only)
    ;;
  incremental)
    LOG_FILE="$LOG_DIR/incremental.log"
    HARD_TIMEOUT_SECONDS=${RATING_WORKER_INCREMENTAL_HARD_TIMEOUT_SECONDS:-780}
    WORKER_ARGS=(--mode incremental)
    ;;
  full)
    LOG_FILE="$LOG_DIR/full.log"
    HARD_TIMEOUT_SECONDS=${RATING_WORKER_FULL_HARD_TIMEOUT_SECONDS:-780}
    WORKER_ARGS=(--mode full)
    ;;
  monthly)
    LOG_FILE="$LOG_DIR/monthly.log"
    HARD_TIMEOUT_SECONDS=${RATING_WORKER_MONTHLY_HARD_TIMEOUT_SECONDS:-780}
    WORKER_ARGS=(--monthly-only)
    ;;
  *)
    echo "Usage: run-with-watchdog.sh <game-results|incremental|full|monthly>" >&2
    exit 64
    ;;
esac

if [[ ! "$HARD_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "Invalid hard timeout for $RUN_KIND: $HARD_TIMEOUT_SECONDS" >&2
  exit 64
fi

LOCK_ARGS=(-n)
if [[ "$RUN_KIND" == incremental || "$RUN_KIND" == full ]]; then
  # Full starts at 03:17 while the 03:15 incremental pass can still hold fd 9.
  # Waiting happens before the watchdog starts and before acquiring a Mongo lease.
  DEFAULT_LOCK_WAIT=120
  if [[ "$RUN_KIND" == full ]]; then DEFAULT_LOCK_WAIT=360; fi
  LOCK_WAIT_SECONDS=${RATING_WORKER_LOCK_WAIT_SECONDS:-$DEFAULT_LOCK_WAIT}
  if [[ ! "$LOCK_WAIT_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
    echo "Invalid lock wait for $RUN_KIND: $LOCK_WAIT_SECONDS" >&2
    exit 64
  fi
  LOCK_ARGS=(-w "$LOCK_WAIT_SECONDS")
fi

mkdir -p "$LOG_DIR" "$(dirname "$LOCK_FILE")"

{
  for dependency in flock timeout; do
    if ! command -v "$dependency" >/dev/null 2>&1; then
      printf '{"event":"rating_worker_dependency_missing","runKind":"%s","dependency":"%s","at":"%s"}\n' \
        "$RUN_KIND" "$dependency" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      exit 69
    fi
  done

  if [[ "$RUN_KIND" == monthly ]]; then
    # Wait rather than lose a 05:00/14:00 run to the 15-minute safety job.
    if ! flock -w 840 9; then
      printf '{"event":"community_monthly_lock_timeout"}\n'
      exit 75
    fi
  elif ! flock "${LOCK_ARGS[@]}" 9; then
    if [[ "$RUN_KIND" == incremental || "$RUN_KIND" == full ]]; then
      printf '{"event":"rating_worker_lock_timeout","runKind":"%s","waitSeconds":%s,"at":"%s"}\n' \
        "$RUN_KIND" "$LOCK_WAIT_SECONDS" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      exit 75
    fi
    printf '{"event":"rating_worker_lock_skipped","runKind":"%s","at":"%s"}\n' \
      "$RUN_KIND" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    exit 0
  fi

  set +e
  timeout --signal=TERM --kill-after=30s "${HARD_TIMEOUT_SECONDS}s" \
    /usr/bin/env RATING_WORKER_SHARED_LOCK_HELD=1 node \
    "$INSTALL_ROOT/current/scripts/run_rating_worker_147.mjs" \
    "${WORKER_ARGS[@]}"
  status=$?
  set -e

  case "$status" in
    124|137)
      printf '{"event":"rating_worker_watchdog_timeout","runKind":"%s","timeoutSeconds":%s,"exitCode":%s,"at":"%s"}\n' \
        "$RUN_KIND" "$HARD_TIMEOUT_SECONDS" "$status" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      ;;
  esac
  exit "$status"
} 9>"$LOCK_FILE" >> "$LOG_FILE" 2>&1
