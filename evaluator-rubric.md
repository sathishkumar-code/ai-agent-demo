# Evaluator Rubric — TransportCare

Use this rubric after each feature is implemented and before marking it as passing.

| Category | Question | Score (0-2) | Notes |
|----------|----------|-------------|-------|
| Correctness | Does the implemented behavior match the `user_visible_behavior` spec in feature_list.json? | | |
| Verification | Did every verification step in feature_list.json actually run, with evidence recorded? | | |
| API Contract | Do all API endpoints return the specified status codes, response shapes, and error messages? | | |
| Scope discipline | Did the session stay inside the chosen feature's scope? No drive-by refactors? | | |
| Security | Are passwords hashed? Are JWTs validated? Is facility scoping enforced? No SQL/NoSQL injection? | | |
| Role enforcement | Do role-based access controls work correctly on both server (middleware) and client (route protection)? | | |
| Reliability | Does the result survive server restart and browser refresh without repair? | | |
| Maintainability | Is the code clear enough for the next session? Types defined? No magic strings? | | |
| Handoff readiness | Can a fresh session continue work from repo artifacts only (PROGRESS.md, feature_list.json)? | | |

## Scoring

- **0**: Not met — the criterion fails or was not addressed.
- **1**: Partially met — works in the happy path but has gaps.
- **2**: Fully met — works correctly including edge cases.

## Verdict

- **Accept** (all scores >= 1, total >= 14): Feature is passing.
- **Revise** (any score = 0, or total < 14): Fix identified gaps before accepting.
- **Block** (critical security or data isolation failure): Stop all work until resolved.

## Required Follow-Up

- Missing evidence:
- Required fixes:
- Next review trigger:
