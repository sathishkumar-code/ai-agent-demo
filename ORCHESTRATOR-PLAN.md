# Plan: Script Orchestrator for Builder + Evaluator Agent Cycles

## Context

The harness engineering methodology calls for separating the "worker" (builder) from the "checker" (evaluator) so agents don't self-certify. We need a script that automates the cycle: pick next feature → run builder agent → run evaluator agent → update feature_list.json → repeat.

## Architecture

```
D:\work\ai-agents\
├── orchestrate.mjs          ← Main orchestrator script
├── agents/
│   ├── builder-prompt.md    ← System prompt for builder agent
│   └── evaluator-prompt.md  ← System prompt for evaluator agent
├── feature_list.json        ← Read/updated by orchestrator
├── PROGRESS.md              ← Updated after each feature cycle
├── CLAUDE.md                ← Loaded by builder (not evaluator)
└── transport-care/          ← The project code (built by builder)
```

## Agent Roles

| Agent | Purpose | Permission Mode | Tools Allowed |
|-------|---------|-----------------|---------------|
| **Builder** | Implements one feature (API + UI) per cycle | `acceptEdits` | Read, Edit, Write, Bash, Grep, Glob, WebFetch |
| **Evaluator** | Independently verifies the builder's work | `dontAsk` (deny non-approved) | Read, Grep, Glob, Bash(curl\*), Bash(mongosh\*), Bash(npm test\*), Bash(npx tsc\*) |

## How It Works

### orchestrate.mjs (Node.js, ESM, no build step)

Uses `claude -p` CLI (not SDK — avoids extra dependency, simpler):

1. **Read** `feature_list.json`, find next `not_started` feature by priority
2. **Builder phase**:
   - Set feature status to `in_progress`, write feature_list.json
   - Run `claude -p` in `transport-care/` directory with:
     - `--append-system-prompt-file agents/builder-prompt.md`
     - `--allowedTools "Read,Edit,Write,Bash,Grep,Glob,WebFetch"`
     - `--permission-mode acceptEdits`
     - Prompt includes full feature spec (id, behavior, verification, notes)
     - `--output-format json` to capture result and cost
     - `--max-turns 50` to prevent runaway sessions
   - Log builder output to `logs/builder-<feature-id>.log`
3. **Evaluator phase**:
   - Run `claude -p` in `transport-care/` directory with:
     - `--append-system-prompt-file agents/evaluator-prompt.md`
     - `--allowedTools "Read,Grep,Glob,Bash(curl *),Bash(mongosh *),Bash(node *),Bash(npm test*),Bash(npx tsc*)"`
     - `--permission-mode dontAsk` (deny all non-approved tools — no writes)
     - `--json-schema` with verdict schema: `{ verdict, scores, evidence[], issues[] }`
     - Prompt includes feature spec + verification steps
   - Parse structured output for verdict
   - Log evaluator output to `logs/evaluator-<feature-id>.log`
4. **State update**:
   - `ACCEPT` → set status to `passing`, record evidence array, continue to next feature
   - `REVISE` → keep `in_progress`, re-run builder with evaluator's issues as context (max 2 retries)
   - `BLOCK` → stop orchestration, print block reason, exit
5. **Progress update**:
   - Append session log entry to PROGRESS.md
   - Update Next Steps with the next feature

### agents/builder-prompt.md

System prompt additions for the builder agent:
- "You are the BUILDER agent for TransportCare"
- Clock-in instructions (read PROGRESS.md, DECISIONS.md)
- Working rules (WIP=1, no drive-by refactors)
- Definition of done (static → runtime → system)
- "After implementing, run every verification step from the feature spec and record the output"
- Clock-out instructions (update PROGRESS.md, commit)
- Hard constraints from CLAUDE.md

### agents/evaluator-prompt.md

System prompt additions for the evaluator agent:
- "You are the EVALUATOR agent. You VERIFY work, you do NOT write code."
- "Run every verification step independently. Do not trust the builder's claims."
- "Score each rubric dimension 0-2"
- "Output your verdict as structured JSON"
- Rubric dimensions: correctness, verification, API contract, scope, security, role enforcement, reliability, handoff
- Verdict rules: all scores >= 1 and total >= 12 → ACCEPT, any 0 → REVISE, critical security/data issue → BLOCK

### Evaluator JSON schema

```json
{
  "type": "object",
  "properties": {
    "verdict": { "enum": ["ACCEPT", "REVISE", "BLOCK"] },
    "total_score": { "type": "number" },
    "scores": {
      "type": "object",
      "properties": {
        "correctness": { "type": "number" },
        "verification": { "type": "number" },
        "api_contract": { "type": "number" },
        "scope_discipline": { "type": "number" },
        "security": { "type": "number" },
        "role_enforcement": { "type": "number" },
        "reliability": { "type": "number" },
        "handoff_readiness": { "type": "number" }
      }
    },
    "evidence": { "type": "array", "items": { "type": "string" } },
    "issues": { "type": "array", "items": { "type": "string" } },
    "summary": { "type": "string" }
  },
  "required": ["verdict", "total_score", "scores", "evidence", "issues", "summary"]
}
```

## Files to Create

1. **`orchestrate.mjs`** — Main orchestrator (~200 lines)
   - `readFeatureList()` — parse feature_list.json
   - `writeFeatureList(data)` — write updated feature_list.json
   - `getNextFeature(data)` — find next not_started by priority
   - `runBuilder(feature)` — spawn `claude -p` for builder
   - `runEvaluator(feature)` — spawn `claude -p` for evaluator
   - `updateProgress(feature, verdict)` — append to PROGRESS.md
   - `main()` — orchestration loop with retry logic

2. **`agents/builder-prompt.md`** — Builder system prompt (~80 lines)

3. **`agents/evaluator-prompt.md`** — Evaluator system prompt (~60 lines)

4. **`logs/`** — Directory for build/eval logs (gitignored)

## CLI Usage

```bash
# Run one feature cycle (default)
node orchestrate.mjs

# Run N features
node orchestrate.mjs --count 5

# Run all remaining features
node orchestrate.mjs --all

# Run a specific feature
node orchestrate.mjs --feature infra-001

# Dry run (show what would execute, don't run agents)
node orchestrate.mjs --dry-run
```

## Verification

After creating the orchestrator:
1. `node orchestrate.mjs --dry-run` — prints the next feature and both prompts without executing
2. `node orchestrate.mjs --feature infra-001` — runs one full builder+evaluator cycle on the first feature
3. Check `logs/builder-infra-001.log` and `logs/evaluator-infra-001.log` for outputs
4. Check `feature_list.json` — infra-001 status should be updated based on verdict
5. Check `PROGRESS.md` — session log entry appended

## Notes

- The orchestrator lives at `D:\work\ai-agents\` (project root), not inside `transport-care/`
- Builder runs in `transport-care/` working directory so it picks up the project's CLAUDE.md
- Evaluator also runs in `transport-care/` but with restricted tools (read-only + curl/test commands)
- Logs are gitignored to avoid bloating the repo
- The app must be running for evaluator curl commands — builder should start it, or orchestrator starts it before evaluator phase
- Builder uses `acceptEdits` permission mode (auto-approves reads/writes, prompts for Bash)
