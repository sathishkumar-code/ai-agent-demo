# AGENTS.md

This repository is designed for long-running coding-agent work. The goal is not to maximize raw code output, but to leave the repo in a state where the next session can continue without guessing.

## Startup Workflow / Clock-In (session start)

1. Read `PROGRESS.md` — current state, blockers, numbered next steps.
2. Read `DECISIONS.md` — do not reverse prior choices.
3. Run `make check` to confirm the repo is consistent.
4. Resume from the "Next Steps" list in `PROGRESS.md`.

## End Of Session / Clock-Out (session end, or at ~60% context)

1. Update `PROGRESS.md`.
2. Run `make check` and record the pass/fail counts.
3. Commit completed work with an atomic, descriptive message.

## Hard Constraints (non-negotiable)

- Always use parameterized queries for DB access.
- All component files use PascalCase.
- *(Add your project-specific hard constraints here, maximum ~15)*

## Working Rules

- Work on exactly one feature at a time.
- Do not start feature B — or "drive-by refactor" an unrelated module — while feature A is unfinished.
- A task is complete only when its verification command passes.

## Definition Of Done

Feature complete = end-to-end verification passed, not "code is written."
Do not advance a layer until the one below is green. No refactoring or "cleanup" until all three pass.

1. **Static**: lint + type-check pass
2. **Runtime**: app starts, unit + integration tests pass
3. **System**: full end-to-end flow passes (required for any cross-component change)

## Verification Commands

- Tests:        `make test`
- Type check:   `make type-check`
- Lint:         `make lint`
- Full check:   `make check`   # runs all of the above

## Where to Look (read on demand)

- API request/response patterns → `docs/api-patterns.md`
- Database rules & migrations   → `docs/database-rules.md`
- Auth & session model          → `src/auth/ARCHITECTURE.md`
