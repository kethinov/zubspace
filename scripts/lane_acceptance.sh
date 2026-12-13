#!/usr/bin/env bash
# The browser lane acceptance runner (docs/browser-lanes.md).
#
# Runs the short single-claim lanes in tests/lanes/, in Chrome then Firefox,
# the same way as
# scripts/focused_acceptance.sh: it refuses a dirty tree, pins the head, keeps
# a per-lane log, and writes a result.json. The frozen matrix, focused
# acceptance and launch readiness lists are unchanged; the old bot lanes stay
# in focused acceptance.
#
# Usage:
#   scripts/lane_acceptance.sh                 # every lane, stop at the first failure
#   scripts/lane_acceptance.sh --list          # print the lanes and run nothing
#   scripts/lane_acceptance.sh --from 2 --to 4 # run a range (inclusive)
#   scripts/lane_acceptance.sh --keep-going    # run later lanes after one fails; still exits non-zero
#
# The motion measurement lane and the dogfight soak report numbers rather
# than pass or fail, so they are not here.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 2
source "$REPO_ROOT/scripts/acceptance_tree_guard.sh" || exit 2

# Lane commands, in order.
LANES=(
  "make test-lane-bomb"
  "make test-lane-bullet"
  "make test-lane-respawn"
  "make test-lane-counterfire"
  "make test-lane-roster"
  "make test-lane-bomb-firefox"
  "make test-lane-bullet-firefox"
  "make test-lane-respawn-firefox"
  "make test-lane-counterfire-firefox"
  "make test-lane-roster-firefox"
)

FROM=1
TO=${#LANES[@]}
KEEP_GOING=0
LIST_ONLY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --list) LIST_ONLY=1; shift ;;
    --keep-going) KEEP_GOING=1; shift ;;
    --from) [[ $# -ge 2 ]] || { echo "--from requires a value" >&2; exit 2; }; FROM="$2"; shift 2 ;;
    --to) [[ $# -ge 2 ]] || { echo "--to requires a value" >&2; exit 2; }; TO="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

acceptance_validate_range "$FROM" "$TO" "${#LANES[@]}" || exit 2

if [[ $LIST_ONLY -eq 1 ]]; then
  for i in "${!LANES[@]}"; do
    printf '%2d  %s\n' "$((i + 1))" "${LANES[$i]}"
  done
  exit 0
fi

HEAD="$(git rev-parse HEAD)" || exit 2
SHORT="${HEAD:0:7}"
if ! acceptance_assert_unchanged_tree "$HEAD"; then
  echo "lane acceptance refuses a dirty tree; commit or stash first, or the result would describe" >&2
  echo "state nobody can rebuild. Reported dirty paths:" >&2
  git status --porcelain | head -20 >&2
  exit 3
fi

DIR="${ZUBSPACE_LANE_ACCEPTANCE_DIR:-/tmp/zubspace-lane-acceptance-$(date -u +%Y%m%dT%H%M%SZ)-${SHORT}}"
mkdir -p "$DIR" || exit 2

echo "lane acceptance: head=$SHORT lanes=$((TO - FROM + 1)) of ${#LANES[@]} evidence=$DIR"

RESULT_LANES=""
FAILED=0
SOURCE_UNCHANGED=true
RUN_COUNT=0
for i in "${!LANES[@]}"; do
  lane=$((i + 1))
  if [[ $lane -lt $FROM || $lane -gt $TO ]]; then continue; fi
  name="${LANES[$i]}"
  log="$DIR/lane-$(printf '%02d' "$lane")-$(echo "$name" | tr -cs '[:alnum:]-' '-').log"
  started=$(date +%s)
  gate_code=null
  lane_source_unchanged=true
  if ! acceptance_assert_unchanged_tree "$HEAD" > "$log" 2>&1; then
    lane_source_unchanged=false
    SOURCE_UNCHANGED=false
    code=4
  else
    # Route headed browsers to the silent workspace when Hyprland is running, same as any other lane.
    if [[ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" && -x "$REPO_ROOT/scripts/e2e-hyprland-tools/run" ]]; then
      "$REPO_ROOT/scripts/e2e-hyprland-tools/run" -- bash -c "$name" > "$log" 2>&1
      code=$?
    else
      bash -c "$name" > "$log" 2>&1
      code=$?
    fi
    gate_code=$code
    if ! acceptance_assert_unchanged_tree "$HEAD" >> "$log" 2>&1; then
      lane_source_unchanged=false
      SOURCE_UNCHANGED=false
      code=4
    fi
  fi
  RUN_COUNT=$((RUN_COUNT + 1))
  elapsed=$(( $(date +%s) - started ))
  status=pass
  if [[ $code -ne 0 ]]; then status=fail; FAILED=1; fi
  printf 'lane %02d: %-48s %s exit=%d %ds log=%s\n' \
    "$lane" "$name" "$status" "$code" "$elapsed" "$(basename "$log")"
  RESULT_LANES="${RESULT_LANES}${RESULT_LANES:+,}{\"lane\":$lane,\"gate\":\"$name\",\"exit\":$code,\"seconds\":$elapsed,\"gateExit\":$gate_code,\"sourceUnchanged\":$lane_source_unchanged}"
  if [[ "$SOURCE_UNCHANGED" != true || ( $code -ne 0 && $KEEP_GOING -eq 0 ) ]]; then
    echo "lane acceptance stopped at lane $lane ($name); evidence=$DIR"
    break
  fi
done

if ! acceptance_assert_unchanged_tree "$HEAD" >> "$DIR/tree-guard.log" 2>&1; then
  SOURCE_UNCHANGED=false
  FAILED=1
fi

cat > "$DIR/result.json" <<JSON
{"kind":"lane-acceptance","head":"$HEAD","runLanes":$RUN_COUNT,"requestedLanes":$((${TO} - ${FROM} + 1)),"sourceUnchanged":$SOURCE_UNCHANGED,"totalLanes":${#LANES[@]},"from":$FROM,"to":$TO,"failed":$FAILED,"evidence":"$DIR","lanes":[$RESULT_LANES]}
JSON

if [[ $FAILED -ne 0 ]]; then
  echo "lane acceptance: RED (evidence=$DIR)"
  exit 1
fi
echo "lane acceptance: GREEN head=$SHORT (evidence=$DIR)"
