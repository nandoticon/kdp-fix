---
name: loop-breaker
description: Stop repeated failing attempts and repeated reasoning. Use whenever a command, test, or fix fails more than once, when going in circles, or when a task is dragging on without progress.
---

# loop-breaker

## Trigger conditions (any one)
- The same command or fix has failed twice.
- You are about to write a hypothesis list you already wrote.
- You are re-reading a file you already read and nothing changed.
- You have spent more than about 10 tool calls without a new fact.
- You catch yourself thinking "wait, but maybe..." for the third time.

## Procedure
1. **Stop acting.** Do not run the same thing again.
2. **Open `.agent/NOTES.md`.** Read what was already tried. If it is not logged, log it now in one line each: `tried: <approach> -> <result>`.
3. **Name the single next fact you need** that you do not have yet (an error line, a version, a value, a file's real content).
4. **Get that fact with the cheapest command** (`rg`, a one-line print, `--help`, one log line). Do not read whole files or whole logs.
5. **Change the approach in a material way.** Examples: different tool, smaller repro, bisect with `git stash` or `git diff`, check the docs or `--help`, check the exact installed version, revert to the last working state and redo in smaller steps.
6. **Decide once and act.** Pick the most likely hypothesis, test it, let the result decide. Do not re-weigh options after a result is in.

## Hard limits
- 2 failures of the same approach: change approach.
- 3 different approaches failed: stop and send the STUCK status below. Do not keep guessing.
- A command with no output for 120 seconds: kill it and rethink.
- Do not retry flaky things more than once without evidence (run with `--repeat-each` or logs to confirm flakiness).

## Hypothesis discipline
- Write at most 3 hypotheses, ranked, once, in NOTES.md.
- Test in order. Mark each `disproven` or `confirmed` with the evidence (one line).
- If all three are disproven, gather new facts. Do not invent three more from the same information.

## Reasoning discipline (important for small local models)
- Keep thinking short. Decide, run a test, read the result.
- Prefer printing or running something over reasoning about what code probably does.
- Never restate the task, the plan, or earlier conclusions unless something changed.
- If context is long, write a 10-line summary into NOTES.md and continue from it.

## STUCK status (send this, then stop)
```
STUCK
Goal: <one line>
Tried: <1) approach -> result  2) approach -> result  3) approach -> result>
Error: <first error line only>
Best guess: <one line>
Need: <decision, credential, or info from the human>
```

## Never
- Never loosen or delete a test, silence an error, or disable a check to get unstuck.
- Never widen the scope ("while I am here, let me refactor"). Put ideas in `.agent/IDEAS.md`.
- Never claim success without running the check that proves it.
