# CLAUDE.md — TransportCare

This repository is designed for long-running coding-agent work. The goal is not to maximize raw code output, but to leave the repo in a state where the next session can continue without guessing.

## Startup Workflow / Clock-In (session start)

1. Read `PROGRESS.md` — current state, blockers, numbered next steps.
2. Read `DECISIONS.md` — do not reverse prior choices.
3. Read `feature_list.json` — find the current `in_progress` or next `not_started` feature.
4. Run `cd transport-care && npm run check` to confirm the repo is consistent.
5. Resume from the "Next Steps" list in `PROGRESS.md`.

## End Of Session / Clock-Out (session end, or at ~60% context)

1. Update `PROGRESS.md` with session log entry.
2. Run `cd transport-care && npm run check` and record the pass/fail counts.
3. Update `feature_list.json` status if a feature's verification passed (but do NOT self-certify as `passing` — record evidence and request evaluator review).
4. Commit completed work with an atomic, descriptive message.

## Hard Constraints (non-negotiable)

- All MongoDB queries must enforce `facilityId` scoping (no cross-facility data leakage).
- Passwords hashed with bcrypt (12 rounds). Never store or log plain-text passwords.
- JWT validation on every protected API route. No route left unprotected by accident.
- Role-based access enforced in server middleware, not just client-side routing.
- All component files use PascalCase. All server files use camelCase.
- TypeScript strict mode on both client and server. No `any` types except explicit escape hatches with `// eslint-disable` comment explaining why.
- Resident-created transport requests always start as `pending_approval`. Staff-created always auto-approve.
- Super admin cannot access facility-internal data (residents, transports). Data isolation by design.
- Only available drivers (`driverProfile.isAvailable === true`) appear in driver selection dropdowns.
- Transport dates must be in the future on creation.
- Do not introduce additional frameworks (Next.js, Redux, etc.) without explicit approval — see DECISIONS.md.

## Working Rules

- Work on exactly one feature at a time (WIP = 1).
- Do not start feature B — or "drive-by refactor" an unrelated module — while feature A is unfinished.
- A task is complete only when its verification steps pass (both curl commands and UI checks).
- The agent never sets its own feature status to `passing`. Run verification, record evidence, request review.
- Initialize before you implement: first session on a new layer should wire the framework with one passing test before building features.

## Definition Of Done

Feature complete = end-to-end verification passed, not "code is written."
Do not advance a layer until the one below is green. No refactoring or "cleanup" until all three pass.

1. **Static**: lint + type-check pass (`npm run lint && npm run type-check`)
2. **Runtime**: app starts, unit + integration tests pass (`npm run dev`, `npm test`)
3. **System**: full end-to-end flow passes — curl commands from `feature_list.json` verification return expected results

## Verification Commands

- Tests:        `cd transport-care && npm test`
- Type check:   `cd transport-care && npm run type-check`
- Lint:         `cd transport-care && npm run lint`
- Full check:   `cd transport-care && npm run check`   # runs all of the above
- Health check: `curl -s http://localhost:3000/api/health | jq .`

## Where to Look (read on demand)

- Product requirements       → `PRD.md`
- Feature specs + status     → `feature_list.json`
- Architecture decisions     → `DECISIONS.md`
- Session history            → `PROGRESS.md`
- Evaluator scoring          → `evaluator-rubric.md`
- Codebase quality grades    → `quality-document.md`
- Cleanup checklist          → `clean-state-checklist.md`
- Server code                → `transport-care/server/src/`
- Client code                → `transport-care/client/src/`
- Shared types               → `transport-care/shared/`

## Tech Stack (do not change without DECISIONS.md entry)

- Client: React 18+, TypeScript, Vite, Tailwind CSS
- Server: Node.js, Express, TypeScript
- Database: MongoDB with Mongoose ODM
- Real-time: Socket.IO
- Auth: JWT (access 15min + refresh 7day), bcrypt
- PWA: vite-plugin-pwa (online-only)
