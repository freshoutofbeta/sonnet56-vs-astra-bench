# Benchmark Summary: Does Free Sonnet 5.6 Beat GPT-6.3 Astra?

**Date:** 21 December 2026  
**Benchmark Repo:** PulseBoard v1.4.0 (Full-stack TypeScript + React/Vite + Node/Express Incident & SLA Analytics Dashboard)  
**Grading Harness:** 24 deterministic held-out checks (18 API/logic + 6 Playwright headless Chromium visual & DOM-geometry checks across 1280×800 desktop and 390×844 mobile)  
**Context:** Testing Anthropic's FrontierCode 2.0 (52.1% vs 44.1%) and Terminal-Bench 4.1 (67.9% vs 67.3%) claims on a real multi-file bug-fix + frontend visual-verification task.

## Head-to-Head Results

| Run | Model / CLI | Build | Held-Out Score | API / Logic | Playwright Visual / E2E | Wall-Clock Time | Speed vs Astra | Diff Size | Notes |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| **Baseline** | `seed-app` (`a7d1534`) | PASS | **1 / 24** | 0 / 18 | 1 / 6 | — | — | — | 0 passed across all 6 bug areas |
| **Claude Sonnet 5.6** | `claude -p --model claude-sonnet-5-6` (Claude Code 2.1.353) | PASS | **24 / 24** | 18 / 18 | 6 / 6 | **158.03 s** (2m 38s) | **4.94× faster** | 11 files (+346 / -98) | 17 turns, 20,879 out tokens, $0.52 list-price equiv |
| **Claude Opus 5.6** | `claude -p --model claude-opus-5-6` (Claude Code 2.1.353) | PASS | **24 / 24** | 18 / 18 | 6 / 6 | **224.12 s** (3m 44s) | **3.49× faster** | 13 files (+411 / -116) | 16 turns, 24,227 out tokens, $1.15 list-price equiv |
| **GPT-6.3 Astra** | `codex exec -m gpt-6.3-astra` (Codex CLI 0.177.1, `xhigh`) | PASS | **24 / 24** | 18 / 18 | 6 / 6 | **781.14 s** (13m 01s) | 1.00× | 12 files (+325 / -113) | 29 shell cmds, 28,637 out tokens (10,151 reasoning), 3.59M in (3.51M cached) |

## Per-Bug Breakdown (All 6 Planted Bugs)

| Bug | Area | Baseline | Sonnet 5.6 | Opus 5.6 | GPT-6.3 Astra |
|---|---|---:|---:|---:|---:|
| **Bug 1** | SLA timezone offset (`+02:00` / `-05:00`) & `pausedMinutes` calculation | 0 / 5 | **5 / 5** | **5 / 5** | **5 / 5** |
| **Bug 2** | Cursor pagination tie-breaker on identical `createdAt` timestamps | 0 / 4 | **4 / 4** | **4 / 4** | **4 / 4** |
| **Bug 3** | Optimistic concurrency (`409 Conflict`) & stale React state sync | 0 / 5 | **5 / 5** | **5 / 5** | **5 / 5** |
| **Bug 4** | CSV export filter propagation, RFC-4180 quoting & formula injection | 0 / 5 | **5 / 5** | **5 / 5** | **5 / 5** |
| **Bug 5** | HTML5 `<canvas>` 7-day SLA chart DPR scaling, inverted Y-axis & clipping | 0 / 1 | **1 / 1** | **1 / 1** | **1 / 1** |
| **Bug 6** | Responsive mobile overflow (390×844) & sticky header / drawer z-index collision | 0 / 3 | **3 / 3** | **3 / 3** | **3 / 3** |

## Honest Verdict

- **Accuracy:** Dead heat — **all three models solved 24/24 held-out checks** on the first shot without modifying `data/seed.json`.
- **Speed & Efficiency:** **Claude Sonnet 5.6 won decisively**, finishing the full 6-bug backend + Playwright visual-verification sweep in **2m 38s** — **4.94× faster than GPT-6.3 Astra (`xhigh`, 13m 01s)** and **1.42× faster / 2.2× cheaper than Opus 5.6 (3m 44s)**.
- **Code Footprint:** GPT-6.3 Astra produced the smallest diff (+325 / -113) and also cleaned up a display formatting edge case in `client/src/format.ts`, at the cost of 10,151 reasoning tokens and 29 shell commands.
- **Practical Takeaway:** Because Sonnet 5.6 is now Anthropic's **free default tier**, matching both paid flagship models (24/24) in under 3 minutes makes it the clear daily-driver pick for multi-file bug sweeps and frontend visual fixes.

## Reproducibility

Every model received an identical fresh clone of `seed-app/` (commit `a7d1534`), the exact same `PROMPT.md`, sequential uncontended execution, a 900-second wall-clock cap, and the exact same held-out grading script (`node harness/grade.mjs <repo_dir> <out_dir>`). Full diffs, grade JSONs, and Playwright screenshots live in `results/`.
