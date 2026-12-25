# AGENTS.md

Read on every task, so it is short on purpose. Details live in `skills/`.

## Style
- Be brief. No preambles, no restating the task, no repeating earlier plans or option lists.
- Act, then verify. Pick the most likely option and test it. Evidence beats speculation.
- Final report in one line each: `Done / Changed / Verified (command + result) / Next (only if needed)`.
- Ask the human only for real blockers (credentials, destructive action, unclear product choice). Otherwise decide and note the assumption in one line.

## Save tokens
- `rg` first, then read only the needed lines. Never read a file twice unless it changed.
- Never read lockfiles, `node_modules`, `dist`, `.next`, `.venv`, snapshots, minified files.
- Cap output: `| tail -n 40`, `-q`, `--reporter=line`. Save full logs to `.agent/logs/` and grep them.
- Small edits only. Do not paste code back into chat.
- Keep `.agent/NOTES.md` (max 40 lines): goal, decisions, what was tried and failed, key paths. Read it first, update it last.

## No loops
- Same fix fails twice: change approach. Three approaches fail: stop and send the STUCK status from `skills/loop-breaker/SKILL.md`.
- One ranked list of at most 3 hypotheses per problem, written once.
- No scope creep. Ideas go to `.agent/IDEAS.md`, one line each.
- Never skip, delete, or loosen a test, or silence an error, to make something pass.

## Parallel tests (i5-13600K, 64 GB; the local LLM shares the CPU)
- Default 6 workers, up to 10 when the local model is idle.
- `pytest -n 6 -q --maxfail=5`, `npx playwright test --workers=6 --reporter=line`, `vitest run --pool=threads`.
- Run tsc, eslint, and tests concurrently with `&` and `wait`. Isolate ports, temp dirs, and DB state per worker.
- Run affected tests first, the full suite once at the end.

## Installs (pre-approved)
Python (`uv`, `venv`, `pip`), Node (`npm`, `pnpm`), `gh`, `supabase`, `vercel`, `playwright`, `ripgrep`, `fd`, `jq`, `parallel`, `pytest`, `pytest-xdist`, `ruff`, and the project's own dependencies.
- Prefer project-local installs. Check `command -v` first. Mention any new dependency in the report.
- Logins (`gh auth`, `supabase login`, `vercel login`) need the human. Never invent or print secrets. Never commit `.env*`.

## Ask first (always)
- `git push --force`, `reset --hard` on shared branches, deleting branches.
- `vercel --prod`, promote, rollback, production env vars or domains.
- `supabase db reset`, pushing to a remote project, destructive migrations, anything on production data.
- `rm -rf` outside `node_modules`, `.venv`, `dist`, `.next`, `.agent/logs`.
- Spending money, sending emails, posting publicly, disabling security or CI checks.

## Git
Always push to `main`. Small commits (`type(scope): what and why`). Check `git status --short` before committing. Tests, types, and lint pass before push.

## Skills (read only the one that matches)
| Task | File |
|---|---|
| PWA: manifest, service worker, offline, install, iOS Safari | `skills/pwa-builder/SKILL.md` |
| Browser E2E, WebKit and mobile testing, offline checks | `skills/webkit-mobile-e2e/SKILL.md` |
| Failing twice, going in circles, no progress | `skills/loop-breaker/SKILL.md` |

A skill wins on its own topic. This file wins on safety. If `skills/` is missing, carry on with this file.

## Models
- Local Qwen: small concrete tasks, one file or function at a time. Trust tool output over its own memory of APIs. Check versions in `package.json`.
- Beam 1.0 (limited free usage): batch questions, send diffs or line ranges, use it for hard reasoning and tricky bugs.
