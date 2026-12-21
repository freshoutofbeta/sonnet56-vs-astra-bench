# Sonnet 5.6 vs Opus 5.6 vs GPT-6.3 Astra — Real-Repo Bug-Fix & Visual-Verification Benchmark

Reproducible benchmark testing **Claude Sonnet 5.6**, **Claude Opus 5.6**, and **GPT-6.3 Astra** on a realistic full-stack TypeScript/React + Node/Express dashboard (**PulseBoard**) with 6 cross-file bugs (4 backend/full-stack + 2 frontend visual/layout bugs that unit tests miss and headless Playwright catches).

See [`BENCHMARK_SUMMARY.md`](./BENCHMARK_SUMMARY.md) for the complete measured results table, per-bug breakdown, and honest verdict.

## Repo Layout

- `seed-app/` — PulseBoard v1.4.0 with 6 realistic bugs documented as user-reported symptoms in `seed-app/ISSUE.md`.
- `harness/` — Held-out 24-check grading suite (`grade.mjs`: 18 API/logic checks + 6 Playwright Chromium visual/DOM checks + 4 PNG screenshots).
- `PROMPT.md` — Exact prompt given verbatim to all 3 models.
- `scripts/run_benchmark.sh` — Sequential head-to-head runner script.
- `results/` — Verified `grade.json`, `run_meta.json`, `diff_stat.txt`, `diff.patch`, and Playwright screenshots for `baseline`, `sonnet-5-6`, `opus-5-6`, and `gpt-6-3-astra`.

## Quick Run

```bash
cd seed-app && npm install && cd ../harness && npm install && cd ..
node harness/grade.mjs seed-app results/baseline
./scripts/run_benchmark.sh
```
