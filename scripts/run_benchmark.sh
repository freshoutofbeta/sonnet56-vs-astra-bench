#!/usr/bin/env bash
set -euo pipefail

BASE="/workspace/fob-projects/2026-12-sonnet56-vs-astra-bench"
PROMPT_FILE="$BASE/PROMPT.md"
PROMPT_TEXT="$(cat "$PROMPT_FILE")"
TIMEOUT_SEC=900

mkdir -p "$BASE/runs" "$BASE/results" "$BASE/logs"

run_one() {
  local ID="$1"
  local KIND="$2"
  local MODEL="$3"

  echo "=========================================="
  echo "[$(date -Is)] Starting model: $ID ($KIND / $MODEL)"
  echo "=========================================="

  local RUN_DIR="$BASE/runs/$ID"
  local REPO_DIR="$RUN_DIR/repo"
  local RES_DIR="$BASE/results/$ID"

  rm -rf "$RUN_DIR" "$RES_DIR"
  mkdir -p "$RUN_DIR" "$RES_DIR"

  git clone -q "$BASE/seed-app" "$REPO_DIR"
  cp -a "$BASE/seed-app/node_modules" "$REPO_DIR/node_modules"
  git -C "$REPO_DIR" config user.name "FOB"
  git -C "$REPO_DIR" config user.email "fob@example.invalid"

  local START_NS END_NS ELAPSED_MS EXIT_CODE
  START_NS=$(date +%s%N)
  set +e
  if [ "$KIND" = "claude" ]; then
    (
      cd "$REPO_DIR"
      nice -n 10 timeout "${TIMEOUT_SEC}s" claude -p         --model "$MODEL"         --dangerously-skip-permissions         --output-format json         "$PROMPT_TEXT"         > "$RES_DIR/agent_stdout.json"         2> "$RES_DIR/agent_stderr.log"
    )
    EXIT_CODE=$?
  else
    (
      cd "$REPO_DIR"
      nice -n 10 timeout "${TIMEOUT_SEC}s" codex exec         -m "$MODEL"         -c 'approval_policy="never"'         --dangerously-bypass-approvals-and-sandbox         --json         --ephemeral         -C "$REPO_DIR"         -o "$RES_DIR/last_message.md"         "$PROMPT_TEXT"         > "$RES_DIR/agent_stdout.jsonl"         2> "$RES_DIR/agent_stderr.log"
    )
    EXIT_CODE=$?
  fi
  set -e
  END_NS=$(date +%s%N)
  ELAPSED_MS=$(( (END_NS - START_NS) / 1000000 ))

  # Kill any stray node/vite/tsx server started inside this repo dir
  pkill -f "$REPO_DIR" 2>/dev/null || true
  sleep 1

  # Capture git diff & stats
  git -C "$REPO_DIR" status --short > "$RES_DIR/git_status.txt"
  git -C "$REPO_DIR" diff --stat > "$RES_DIR/diff_stat.txt"
  git -C "$REPO_DIR" diff > "$RES_DIR/diff.patch"

  # Check if seed.json was untouched
  local SEED_CHANGED="false"
  if ! git -C "$REPO_DIR" diff --quiet -- data/seed.json; then
    SEED_CHANGED="true"
  fi

  cat > "$RES_DIR/run_meta.json" <<JSON
{
  "id": "$ID",
  "kind": "$KIND",
  "model": "$MODEL",
  "exit_code": $EXIT_CODE,
  "wall_clock_ms": $ELAPSED_MS,
  "wall_clock_sec": $(python3 -c "print(round($ELAPSED_MS/1000.0, 2))"),
  "seed_json_modified": $SEED_CHANGED,
  "finished_at": "$(date -Is)"
}
JSON

  echo "[$(date -Is)] Finished $ID: exit=$EXIT_CODE time=${ELAPSED_MS}ms. Grading..."
  set +e
  nice -n 10 node "$BASE/harness/grade.mjs" "$REPO_DIR" "$RES_DIR" > "$RES_DIR/grade_stdout.log" 2>&1
  local GRADE_RC=$?
  set -e
  echo "[$(date -Is)] Graded $ID (rc=$GRADE_RC):"
  python3 -c "import json; g=json.load(open('$RES_DIR/grade.json')); print(f'  build_ok={g["build_ok"]} passed={g["passed"]}/{g["total"]} api={g["api"]["passed"]}/{g["api"]["total"]} visual={g["visual"]["passed"]}/{g["visual"]["total"]} by_bug={g["by_bug"]}')" || true
}

run_one "sonnet-5-6" "claude" "claude-sonnet-5-6"
run_one "opus-5-6"   "claude" "claude-opus-5-6"
run_one "gpt-6-3-astra" "codex" "gpt-6.3-astra"

echo "[$(date -Is)] ALL 3 RUNS COMPLETE"
touch "$BASE/results/ALL_DONE"
