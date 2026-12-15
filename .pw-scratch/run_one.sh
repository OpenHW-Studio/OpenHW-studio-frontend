#!/bin/bash
set -u
LABEL="$1"; SPEC="$2"; shift 2
cd "/home/danish1075/Documents/simulator/wt-stm32f4"
OUT="/tmp/opencode/f4fe-verify"
LOG="$OUT/${LABEL}.log"
VERDICT="$OUT/${LABEL}.verdict"
export PW_BASE_URL="http://localhost:5219"
echo "START $(date -Is) spec=$SPEC args=$*" > "$VERDICT"
flock -w 900 "/home/danish1075/Documents/stm32 F4/.pw-scratch/browser.lock" -c "npx playwright test $SPEC --workers=1 --reporter=list $*" > "$LOG" 2>&1
code=$?
echo "EXIT=$code $(date -Is)" >> "$VERDICT"
tail -n 60 "$LOG" >> "$VERDICT"
echo "done label=$LABEL exit=$code"
