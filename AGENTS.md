# AGENTS.md

Rules for every coding agent working in this repo (local Qwen via llama.cpp, and Beam 1.0 via Freebuff).
Goal: fewer tokens, no loops, fast parallel testing, safe autonomy.

## 0. Prime directives

1. Be brief. Short answers, short plans, no repeated summaries, no restating the task.
2. Act, then verify. Do not debate options at length. Pick the most likely one and test it.
3. Never repeat yourself. If a thought, plan, or option list was already written this session, do not write it again.
4. Ask the human only when blocked by a real decision (credentials, destructive action, ambiguous product choice). Otherwise decide and note the assumption in one line.

## 1. Token budget rules

- Reading files:
  - Search first (`rg -n "symbol" -g '!node_modules'`), then read only the needed line range.
  - Never read a file twice in one session unless it changed. Remember what you learned.
  - Never cat lockfiles, build output, `node_modules`, `.next`, `dist`, `.venv`, snapshots, or minified files.
- Command output:
  - Always cap output: `| tail -n 40`, `| head -n 60`, `--quiet`, `--reporter=line`, `-q`.
  - On failure, show only the first error and its stack frame, not the whole log. Save full logs to `.agent/logs/<name>.log` and grep them.
- Edits:
  - Use small targeted edits (patch/replace), never rewrite a whole file for a few lines.
  - Do not paste code back into chat after writing it. Say what changed in 1 to 3 lines.
- Responses:
  - Final report format: `Done: <1 line>. Changed: <files>. Verified: <command + result>. Next: <only if needed>.`
  - No headers, no bullet essays, no apologies, no praise, no "Let me..." preambles.
- Context hygiene:
  - Keep a running `.agent/NOTES.md` (max 40 lines) with: current goal, decisions made, things already tried and failed, key file paths. Read it at the start of a task, update it at the end. This replaces re-exploring the repo.
  - If context is getting long, summarize into NOTES.md and continue from it instead of re-reading everything.
- Prefer cheap tools: `rg`, `fd`, `jq`, `git diff --stat`, `git log -n 5 --oneline` over opening many files.

## 2. Anti-loop protocol (strict)

Loops waste the most tokens. Follow these hard limits:

1. **Two-strike rule.** The same fix or command failing twice means STOP repeating it. On the third attempt you must change the approach materially (different hypothesis, different tool, smaller repro).
2. **Three-strike escalation.** If three different approaches fail, stop and write a 5-line status for the human: what the goal is, what was tried, what the error is, best guess, what you need. Do not continue guessing.
3. **One hypothesis list per problem.** Write at most 3 hypotheses, ranked, once. Test them in order. Do not regenerate the list. Cross each off in NOTES.md when disproven.
4. **Thinking cap.** Keep internal reasoning short. If you notice you are re-deriving something you already concluded, stop and act on the conclusion. No "wait, but maybe..." spirals. Decide, run a test, let evidence decide.
5. **Evidence over speculation.** Do not reason about what code probably does. Run it, print it, or read the exact lines.
6. **No re-verification loops.** After a check passes, do not check again unless you changed something related.
7. **No scope creep.** Do not refactor, rename, reformat, or "improve" unrelated code. Do not add features that were not requested. Log ideas in `.agent/IDEAS.md` (one line each) and move on.
8. **Timeouts.** Any command that runs more than 120 seconds with no output gets killed and reconsidered. Dev servers run in the background with logs redirected to a file.
9. **Fail loudly, not silently.** Never swallow an error to make a test pass. Never delete or skip a failing test without telling the human.

## 3. Workflow for any task

1. Read `.agent/NOTES.md` (if present) and this file. Do not re-explore what NOTES.md already covers.
2. State the plan in at most 5 lines.
3. Make the smallest change that could work.
4. Run the cheapest relevant check first (typecheck or a single test file), then broader checks.
5. Commit-ready summary in the final report format above.

## 4. Parallelism (use the CPU)

Machine: i5-13600K (6 P-cores + 8 E-cores, 20 threads), 64 GB RAM, GTX 1660 Super (6 GB VRAM).
The local LLM also uses the CPU, so do not starve it. Default budget: **6 parallel workers**, up to 10 when the local model is idle (for example when running on Beam 1.0).

- Python tests: `pytest -n 6 -q --maxfail=5 -p no:cacheprovider` (needs `pytest-xdist`). Use `-n auto` only when the local model is idle.
- Playwright E2E: `npx playwright test --workers=6 --reporter=line`. Use `--shard=1/N` across processes only for very large suites. Reuse auth via `storageState`, never log in per test. Prefer `--project=chromium` during development, run all browsers only before a release.
- JS unit tests: `vitest run --pool=threads --reporter=dot` or `jest --maxWorkers=6`.
- Type check and lint in parallel with tests, not before them:
  ```bash
  (npx tsc --noEmit 2>&1 | tail -n 30 > .agent/logs/tsc.log) &
  (npx eslint . --quiet 2>&1 | tail -n 30 > .agent/logs/eslint.log) &
  wait
  ```
- Independent checks run concurrently with `&` and `wait`, or with `xargs -P 6` / `GNU parallel`. Dependent steps stay sequential.
- Each parallel worker needs isolation: unique ports (`PORT=$((3000+WORKER_ID))`), unique temp dirs, unique DB schema or test database. Never share mutable state between workers.
- Run flaky-suspect tests with `--repeat-each=3` (Playwright) or `pytest --count=3` in parallel to confirm flakiness, instead of re-running by hand repeatedly.
- Cache aggressively: package manager cache, `tsc --incremental`, Playwright browsers installed once (`npx playwright install chromium`), Turbo or Nx cache if present.
- Test selection: run only affected tests first (`pytest --lf`, `vitest --changed`, `playwright test <file>`), then the full suite once at the end.

## 5. Tooling and installs (pre-approved)

You are pre-approved to install and use these WITHOUT asking, when the task needs them:

- Runtimes and package managers: Python 3 (+ `pip`, `venv`, `uv`), Node (+ `npm`, `pnpm`), `corepack`.
- Dev CLIs: `gh` (GitHub CLI), `supabase` (Supabase CLI), `vercel` (Vercel CLI), `playwright`, `ripgrep`, `fd`, `jq`, `parallel`, `httpie` or `curl`.
- Python test tooling: `pytest`, `pytest-xdist`, `pytest-playwright`, `pytest-timeout`, `ruff`.
- Project dependencies listed in `package.json`, `pyproject.toml`, or `requirements.txt`.

Install rules:
- Prefer project-local installs (`.venv`, `node_modules`, `npx`) over global ones.
- Use a venv for Python: `uv venv && uv pip install ...` (or `python -m venv .venv`).
- Check first with `command -v <tool>` so you never reinstall something that exists.
- Pin nothing new silently: mention any new dependency added to the repo in the final report.
- Auth (`gh auth login`, `supabase login`, `vercel login`) needs the human. Never invent, guess, or hardcode tokens. Read secrets only from environment variables or `.env.local`, and never print them or commit them.

## 6. Hard guardrails (ask the human first)

Even with install approval, ALWAYS stop and ask before:

- `git push --force`, `git reset --hard` on shared branches, deleting branches, rewriting history.
- `vercel --prod`, `vercel promote`, `vercel rollback`, changing production env vars or domains.
- `supabase db reset`, `supabase db push` to a linked remote project, `supabase link` to a new project, dropping or truncating tables, destructive migrations, anything touching production data.
- `rm -rf` outside `node_modules`, `.venv`, `dist`, `.next`, `.agent/logs`.
- Spending money (paid APIs, domain purchases, paid plan upgrades).
- Sending emails, posting publicly, or messaging real users.
- Disabling security checks, RLS policies, auth, or CI gates to make something work.

Safe by default: local dev DB, preview deployments, feature branches, `--dry-run` flags.

## 7. Git hygiene

- Work on a feature branch, never directly on `main`.
- Small commits with clear messages: `type(scope): what and why`.
- Run `git status --short` and `git diff --stat` before committing. Do not commit `.env*`, `.agent/logs`, build output, or large binaries.
- Before opening a PR with `gh pr create`: tests, types, and lint must pass locally.

## 8. Code quality defaults

- Match the existing style, framework, and folder structure. Look at 1 similar file before writing a new one.
- Types over comments, small functions, no dead code, no `console.log` left behind.
- Validate inputs at boundaries. Handle errors explicitly. No `any` unless unavoidable.
- Supabase: keep RLS enabled, generate types after schema changes (`supabase gen types typescript`), write migrations as files, never edit the remote schema by hand.
- Playwright tests: use role and label locators, web-first assertions (`await expect(...)`), no fixed `waitForTimeout`, no test depends on another test's state.
- Python: type hints, `ruff` for lint and format, tests next to the behavior they cover.

## 9. Model-specific notes

**Local Qwen (A3B MoE, Q4, limited VRAM):**
- Small active parameter count means it drifts on long chains. Keep tasks small and concrete, one file or one function at a time.
- Re-anchor often: read NOTES.md instead of trusting long conversation memory.
- Prefer tool output as ground truth over its own recall of APIs. Check versions in `package.json` before using a library API.
- Avoid very long generations. Write code in focused edits, not whole-file dumps.
- If a thinking mode exists, keep it on a short budget for routine edits and only allow longer reasoning for genuinely hard bugs.

**Beam 1.0 via Freebuff:**
- Treat usage as a limited free resource: batch related questions, avoid pasting large files, send diffs or line ranges instead.
- Use it for harder reasoning, architecture decisions, and tricky debugging. Use the local model for mechanical edits, boilerplate, and test writing.

## 10. When stuck, use this exact status format

```
STUCK
Goal: <one line>
Tried: <1) ... 2) ... 3) ...>
Error: <first error line only>
Best guess: <one line>
Need: <decision, credential, or info from human>
```

Then stop. Do not keep trying in circles.

## 11. Skills (read the matching one before starting the task)

Skills live in `./skills/<name>/SKILL.md`. Before starting, check if one matches the task. Read only that one file, once, and follow it. Do not read skills that do not match.

| Task | Read |
|---|---|
| Building or fixing a PWA: manifest, service worker, offline, install, storage, iOS Safari quirks | `skills/pwa-builder/SKILL.md` |
| Writing or running browser E2E tests, WebKit or mobile viewport testing, offline checks | `skills/webkit-mobile-e2e/SKILL.md` |
| Anything failing twice, going in circles, or dragging with no progress | `skills/loop-breaker/SKILL.md` |

Rules:
- If a skill and this file disagree, the skill wins for its own topic. This file wins on safety (section 6).
- If the skills folder is missing, continue with this file alone. Do not recreate skills.
- Do not edit skill files unless the human asks.
