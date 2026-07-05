# Harness Engineering Playbook

A reusable guide for setting up any project so that AI coding agents can build it autonomously from specs. Based on the "Harness Engineering" methodology by Nick T. (Ph.D.).

**Core thesis**: `Agent = Model + Harness`. Past a certain capability threshold, the harness (everything built around the model) is the bottleneck — not the model's intelligence. This playbook builds the harness entirely from plain Markdown and JSON files committed to the repo. No framework forking, no code-level orchestration, no model internals.

---

## Step 1: Write the PRD

Before any harness files, write a Product Requirements Document (`PRD.md`) covering:

- **Overview** — what the app does in 2-3 sentences
- **Users & Roles** — who uses it and what each role can do
- **Auth model** — how users log in, session management
- **Core features** — grouped by area, with enough detail for an agent to implement
- **Data models** — schema-level field definitions for each entity
- **API endpoints** — method, path, access control (table format)
- **Tech stack** — exact technologies, no ambiguity
- **Non-functional requirements** — performance, security, accessibility
- **Out of scope** — what is NOT being built (prevents agent drift)
- **Success criteria** — numbered list of what "done" looks like

**Tip**: Ask clarifying questions before writing the PRD. Cover scheduling model, role hierarchy, data fields, auth method, offline needs, single vs multi-tenant, and configurability.

---

## Step 2: Decompose into feature_list.json

Break the PRD into 25-50 agent-buildable features. Each feature is a **vertical slice** — one user-visible behavior with API + UI, not a backend-only or frontend-only task.

### Sizing rule

Each feature ≈ one agent session of effort. Right size: "User can add items to cart." Too big: "Implement the cart." Too small: "Add the name field to the Cart model."

### Feature structure

```json
{
  "id": "area-NNN",
  "priority": 1,
  "area": "auth",
  "title": "User login with username and password",
  "user_visible_behavior": "POST /api/auth/login with { username, password } returns 200 with { accessToken, refreshToken, user }. Invalid credentials return 401. The login page accepts credentials and redirects on success.",
  "status": "not_started",
  "verification": [
    "curl -s -X POST http://localhost:3000/api/auth/login -H 'Content-Type: application/json' -d '{\"username\":\"admin\",\"password\":\"pass\"}' | jq . — returns 200 with tokens.",
    "curl with wrong password — returns 401.",
    "Open browser, enter credentials, verify redirect to dashboard."
  ],
  "evidence": [],
  "notes": "JWT access 15min, refresh 7day. bcrypt.compare for password."
}
```

### Key rules for the feature list

| Rule | Why |
|------|-----|
| `single_active_feature: true` | WIP=1. Only one feature `in_progress` at a time. Prevents overreach. |
| `passing_requires_evidence: true` | No status flip without recorded proof. |
| `do_not_skip_verification: true` | Every verification step must run. |
| `agent_never_self_certifies_passing: true` | Agent records evidence; evaluator/harness flips to `passing`. |

### Priority ordering

Order by dependency chain. Lower number = build first:
1. Infrastructure (scaffolding, DB connection, seeding)
2. Auth (login, route protection, token refresh, logout)
3. Core entity CRUD (users, resources, settings)
4. Business logic (workflows, state machines, approvals)
5. Real-time / notifications
6. Dashboards / aggregation views
7. PWA / polish / layout

### user_visible_behavior — make it concrete

Bad: "A user can log in."
Good: "POST /api/auth/login with { username, password } returns 200 with { accessToken, refreshToken, user: { id, name, role } }. Invalid credentials return 401 { error: 'Invalid username or password' }."

### verification — make it runnable

Bad: "Verify login works."
Good: "curl -s -X POST http://localhost:3000/api/auth/login -H 'Content-Type: application/json' -d '{\"username\":\"admin\",\"password\":\"wrong\"}' — returns 401 with error message."

Include both API-level (curl) and UI-level verification steps for full coverage.

---

## Step 3: Create the harness files

### Essential files (create first)

| File | Purpose | Template source |
|------|---------|----------------|
| `CLAUDE.md` | Root instruction file — the agent reads this first every session | `templates/CLAUDE.md` |
| `PROGRESS.md` | Session log, current state, numbered next steps | `templates/PROGRESS.md` |
| `DECISIONS.md` | Architectural guardrails — records why choices were made | `templates/DECISIONS.md` |
| `feature_list.json` | Machine-readable feature tracker | `templates/feature_list.json` |
| `init.sh` | Startup script (install, verify, optionally launch) | `templates/init.sh` |

### Supporting files (add as project grows)

| File | Purpose |
|------|---------|
| `session-handoff.md` | Compact handoff note between sessions |
| `clean-state-checklist.md` | End-of-session cleanup verification |
| `evaluator-rubric.md` | Scorecard for reviewing agent output quality |
| `quality-document.md` | Codebase health grades across domains and layers |
| `PRD.md` | Product requirements (already created in Step 1) |

---

## Step 4: Configure CLAUDE.md for your project

The entry file is a **router, not an encyclopedia**. Keep it under 200 lines. It should answer five questions a fresh agent session would ask:

1. **What is this system?** → Overview at the top + tech stack
2. **How is it organized?** → "Where to Look" section with file paths
3. **How do I run it?** → Startup commands
4. **How do I verify it?** → Verification commands
5. **Where are we now?** → Links to PROGRESS.md and feature_list.json

### Sections to include

```markdown
# CLAUDE.md — [Project Name]

## Startup Workflow / Clock-In
1. Read PROGRESS.md
2. Read DECISIONS.md
3. Read feature_list.json — find current/next feature
4. Run verification command
5. Resume from Next Steps

## End Of Session / Clock-Out
1. Update PROGRESS.md
2. Run verification, record results
3. Commit with atomic message

## Hard Constraints (max ~15)
- [Project-specific non-negotiable rules]

## Working Rules
- WIP = 1
- No drive-by refactors
- Complete = verification passed, not "code written"

## Definition Of Done
1. Static: lint + type-check
2. Runtime: app starts + tests pass
3. System: end-to-end flow passes

## Verification Commands
- [Your commands here]

## Where to Look
- [File path references]

## Tech Stack
- [Locked technologies]
```

---

## Step 5: Record decisions upfront

Populate `DECISIONS.md` with every architectural choice made during PRD creation. Each entry needs:

```markdown
## YYYY-MM-DD: [Decision name]
- **Decision**: What was chosen
- **Reason**: Why it was chosen
- **Rejected**: What was NOT chosen, and why
- **Constraint**: Live constraint that must be enforced  # ← do not remove
```

This prevents agent amnesia — a new session reversing a deliberate choice because it doesn't know the history.

---

## Step 6: The agent workflow loop

Once the harness is set up, agents follow this loop:

```
Clock In → Read PROGRESS.md + DECISIONS.md + feature_list.json
    ↓
Pick next feature (lowest priority not_started)
    ↓
Set status to in_progress
    ↓
Implement (API + UI as one vertical slice)
    ↓
Run all verification steps (curl + UI)
    ↓
Record evidence
    ↓
Clock Out → Update PROGRESS.md, commit, run clean-state checklist
    ↓
Repeat
```

### First session rule

The very first session does **nothing but initialize**:
- Scaffold the project
- Wire the test framework with one passing test
- Write a startup checklist
- Commit a clean baseline
- **No feature code**

### Context anxiety rule

At ~60% context usage, agents start rushing. Fix:
- Sonnet-class models: full context reset (clock out, fresh session)
- Opus-class models: in-session compaction usually suffices

---

## Step 7: Evaluate and iterate

### Per-feature evaluation

Use `evaluator-rubric.md` to score each completed feature across dimensions like correctness, verification, scope discipline, security, and handoff readiness.

### Codebase-level tracking

Use `quality-document.md` to grade each product domain and architectural layer (A-D). Update after each significant session. Compare snapshots over time.

### Harness simplification (monthly)

As models improve, parts of the harness become overhead:
1. Take a quality document snapshot
2. Remove one harness component
3. Run the benchmark task suite
4. Compare — if grades didn't drop, the component was overhead; remove it

---

## Quick-start checklist for a new project

- [ ] Write PRD.md with clarifying questions answered
- [ ] Decompose into feature_list.json (25-50 features, dependency-ordered)
- [ ] Create CLAUDE.md (router, <200 lines, project-specific constraints)
- [ ] Create PROGRESS.md (current state + next steps)
- [ ] Create DECISIONS.md (all architectural choices from PRD phase)
- [ ] Create init.sh (install → verify → start)
- [ ] Copy supporting templates (session-handoff, clean-state, evaluator, quality doc)
- [ ] Verify the harness passes the "fresh session test" — can a new agent answer all 5 questions from repo files alone?
- [ ] First agent session: scaffold only, no features. Commit clean baseline.
- [ ] Begin feature loop: one feature at a time, verify, evidence, commit, repeat.

---

## Templates

All blank templates are in `templates/harness-by-markdown-templates/`:

```
templates/
  harness-by-markdown-templates/
    AGENTS.md                 # Generic agent entry file
    CLAUDE.md                 # Claude Code entry file
    PROGRESS.md               # Progress log template
    DECISIONS.md              # Decision record template
    feature_list.json         # Feature tracker template
    init.sh                   # Startup script template
    session-handoff.md        # Session handoff template
    clean-state-checklist.md  # Cleanup checklist template
    evaluator-rubric.md       # Evaluation rubric template
    quality-document.md       # Quality grades template
    index.md                  # Original template guide
```
