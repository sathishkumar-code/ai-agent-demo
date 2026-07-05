#!/usr/bin/env node

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import http from "node:http";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FEATURE_LIST = resolve(__dirname, "feature_list.json");
const PROGRESS_MD = resolve(__dirname, "PROGRESS.md");
const BUILDER_PROMPT = resolve(__dirname, "agents/builder-prompt.md");
const EVALUATOR_PROMPT = resolve(__dirname, "agents/evaluator-prompt.md");
const LOGS_DIR = resolve(__dirname, "logs");
const PROJECT_DIR = resolve(__dirname, "transport-care");

// Only use a shell on Windows (claude/npm are .cmd shims there). On POSIX,
// spawn resolves the binary from PATH directly — using a shell would word-split
// the multi-line prompt argument into separate commands.
const SHELL = process.platform === "win32" ? process.env.SHELL || process.env.ComSpec : false;

const MAX_RETRIES = 2;
const BUILDER_MAX_TURNS = 80;
// When the builder runs out of turns, it has almost always finished the code
// and gone green but not yet reached `git commit`. Rather than treat that as a
// fatal failure, resume the same session with this small extra budget so it can
// finish its clock-out (commit). See runBuilder.
const BUILDER_RESUME_TURNS = 20;
const EVALUATOR_MAX_TURNS = 25;

// Dev-only environment supplied to every builder/server/evaluator process.
// From infra-002 on the server needs a reachable MONGODB_URI (injected at
// runtime from an ephemeral mongodb-memory-server); the rest are placeholder
// secrets so auth features can boot. dotenv.config() does NOT override vars
// already present in process.env, so these take precedence over any .env and
// no .env file needs to exist on disk. NOT for production.
const HARNESS_ENV = {
  JWT_SECRET: "dev-harness-access-secret-not-for-production",
  JWT_REFRESH_SECRET: "dev-harness-refresh-secret-not-for-production",
  SUPER_ADMIN_USERNAME: "superadmin",
  SUPER_ADMIN_PASSWORD: "dev-harness-superadmin-password",
};

// ─── CLI Args ────────────────────────────────────────────────────────────────

const { values: args } = parseArgs({
  options: {
    count:   { type: "string", short: "n", default: "1" },
    all:     { type: "boolean", default: false },
    feature: { type: "string", short: "f" },
    "dry-run": { type: "boolean", default: false },
  },
  strict: true,
});

// ─── Feature List I/O ────────────────────────────────────────────────────────

async function readFeatureList() {
  const raw = await readFile(FEATURE_LIST, "utf-8");
  return JSON.parse(raw);
}

async function writeFeatureList(data) {
  data.last_updated = new Date().toISOString().slice(0, 10);
  await writeFile(FEATURE_LIST, JSON.stringify(data, null, 2) + "\n", "utf-8");
}

function getNextFeature(data) {
  return data.features
    .filter((f) => f.status === "not_started")
    .sort((a, b) => a.priority - b.priority)[0] || null;
}

function getFeatureById(data, id) {
  return data.features.find((f) => f.id === id) || null;
}

function setFeatureStatus(data, id, status, evidence) {
  const feature = data.features.find((f) => f.id === id);
  if (!feature) throw new Error(`Feature ${id} not found`);
  feature.status = status;
  if (evidence) feature.evidence = evidence;
}

// ─── Prompt Construction ─────────────────────────────────────────────────────

function buildBuilderPrompt(feature, previousIssues) {
  let prompt = `## Your Assignment

Implement this feature:

**ID:** ${feature.id}
**Title:** ${feature.title}
**Area:** ${feature.area}

**User-Visible Behavior:**
${feature.user_visible_behavior}

**Verification Steps:**
${feature.verification.map((v, i) => `${i + 1}. ${v}`).join("\n")}

**Notes:**
${feature.notes || "None"}
`;

  if (previousIssues && previousIssues.length > 0) {
    prompt += `

## REVISION REQUIRED — Evaluator Found These Issues

The evaluator rejected your previous implementation. Fix these issues:

${previousIssues.map((issue, i) => `${i + 1}. ${issue}`).join("\n")}

Focus on fixing these specific issues. Do not redo work that already passes.
`;
  }

  return prompt;
}

function buildEvaluatorPrompt(feature) {
  return `## Feature to Verify

**ID:** ${feature.id}
**Title:** ${feature.title}

**Expected Behavior:**
${feature.user_visible_behavior}

**Verification Steps (run each one):**
${feature.verification.map((v, i) => `${i + 1}. ${v}`).join("\n")}

Run every verification step. Score each rubric dimension. Output your verdict as JSON.
`;
}

// ─── Evaluator JSON Schema ───────────────────────────────────────────────────

const EVALUATOR_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["ACCEPT", "REVISE", "BLOCK"] },
    total_score: { type: "number" },
    scores: {
      type: "object",
      properties: {
        correctness:       { type: "number" },
        verification:      { type: "number" },
        api_contract:      { type: "number" },
        scope_discipline:  { type: "number" },
        security:          { type: "number" },
        role_enforcement:  { type: "number" },
        reliability:       { type: "number" },
        handoff_readiness: { type: "number" },
      },
      required: [
        "correctness", "verification", "api_contract", "scope_discipline",
        "security", "role_enforcement", "reliability", "handoff_readiness",
      ],
    },
    evidence: { type: "array", items: { type: "string" } },
    issues:   { type: "array", items: { type: "string" } },
    summary:  { type: "string" },
  },
  required: ["verdict", "total_score", "scores", "evidence", "issues", "summary"],
});

// ─── Agent Runner ────────────────────────────────────────────────────────────

function runClaude(promptText, systemPromptFile, allowedTools, permissionMode, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const cliArgs = [
      "-p", promptText,
      "--append-system-prompt-file", systemPromptFile,
      "--allowedTools", allowedTools,
      "--permission-mode", permissionMode,
      "--output-format", "json",
      ...extraArgs,
    ];

    let stdout = "";
    let stderr = "";

    const proc = spawn("claude", cliArgs, {
      cwd: PROJECT_DIR,
      shell: SHELL,
      stdio: ["ignore", "pipe", "pipe"],
      env: harnessEnv({ stripClaudeCode: true }),
    });

    proc.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    proc.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

    proc.on("close", (code) => {
      if (code !== 0) {
        const err = new Error(`claude exited with code ${code}\nstderr: ${stderr}`);
        err.stdout = stdout;   // preserve stdout so callers can log it — on
        err.stderr = stderr;   // failure claude puts its error JSON here, not stderr
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });

    proc.on("error", (err) => reject(err));
  });
}

// Pull the subtype/session_id out of a builder CLI result. On a non-zero exit
// claude writes its result JSON (with `subtype` + `session_id`) to stdout, so
// this works for both success and failure payloads.
function parseBuilderResult(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    const r = parsed.result || parsed;
    return {
      subtype: parsed.subtype ?? r?.subtype,
      sessionId: parsed.session_id ?? r?.session_id,
    };
  } catch {
    return { subtype: undefined, sessionId: undefined };
  }
}

async function runBuilder(feature, previousIssues) {
  const prompt = buildBuilderPrompt(feature, previousIssues);
  const allowedTools = "Read,Edit,Write,Bash,Grep,Glob,WebFetch";
  const permissionMode = "acceptEdits";

  log(`  [builder] Starting for ${feature.id}...`);
  try {
    const { stdout, stderr } = await runClaude(
      prompt, BUILDER_PROMPT, allowedTools, permissionMode,
      ["--max-turns", String(BUILDER_MAX_TURNS)]
    );
    await writeLog(`builder-${feature.id}`, stdout, stderr);
    log(`  [builder] Finished for ${feature.id}`);
    return { stdout, stderr };
  } catch (err) {
    const { subtype, sessionId } = parseBuilderResult(err.stdout || "");

    // The builder reported `success` yet the CLI still exited non-zero (seen with
    // transport-004: a benign post-run condition such as a leftover dev server).
    // Trust the reported result — the work is done and committed — and continue
    // instead of falsely marking the feature blocked.
    if (subtype === "success") {
      await writeLog(`builder-${feature.id}`, err.stdout || "", err.stderr || "");
      log(`  [builder] Finished for ${feature.id} (CLI exit non-zero, result was success)`);
      return { stdout: err.stdout || "", stderr: err.stderr || "" };
    }

    // A non-zero exit is usually `error_max_turns`, NOT a build failure: the
    // feature is typically fully written and green, only missing its final
    // `git commit`. Resume the same session once with a small budget to finish
    // the clock-out before declaring failure and halting the run.
    if (subtype === "error_max_turns" && sessionId) {
      log(`  [builder] Hit max turns — resuming ${sessionId} to finish clock-out...`);
      const resumePrompt =
        `You ran out of turns while building ${feature.id}. The code is already ` +
        `written. Do ONLY the clock-out now, nothing else: run \`npm run check\`; ` +
        `if it is green, commit ALL of this feature's changes as a single atomic ` +
        `commit \`feat(${feature.area}): ${feature.title}\`; then stop. Do not ` +
        `start new work and do not modify tests.`;
      try {
        const resumed = await runClaude(
          resumePrompt, BUILDER_PROMPT, allowedTools, permissionMode,
          ["--resume", sessionId, "--max-turns", String(BUILDER_RESUME_TURNS)]
        );
        await writeLog(`builder-${feature.id}`, resumed.stdout, resumed.stderr);
        log(`  [builder] Finished for ${feature.id} (after resume)`);
        return { stdout: resumed.stdout, stderr: resumed.stderr };
      } catch (resumeErr) {
        await writeLog(`builder-${feature.id}-FAILED`, resumeErr.stdout || "", resumeErr.stderr || String(resumeErr));
        throw resumeErr;
      }
    }

    // A genuine failure — persist whatever the session emitted (claude's error
    // JSON goes to stdout, not stderr) so the -FAILED log records why it died.
    await writeLog(`builder-${feature.id}-FAILED`, err.stdout || "", err.stderr || String(err));
    throw err;
  }
}

async function runEvaluator(feature) {
  const prompt = buildEvaluatorPrompt(feature);
  const allowedTools = [
    "Read", "Grep", "Glob",
    "Bash(curl *)", "Bash(mongosh *)", "Bash(node *)",
    "Bash(npm test*)", "Bash(npm run lint*)", "Bash(npm run type-check*)",
    "Bash(npm run check*)", "Bash(npx tsc*)",
  ].join(",");
  const permissionMode = "dontAsk";

  log(`  [evaluator] Starting for ${feature.id}...`);
  let stdout, stderr;
  try {
    ({ stdout, stderr } = await runClaude(
      prompt, EVALUATOR_PROMPT, allowedTools, permissionMode,
      [
        "--max-turns", String(EVALUATOR_MAX_TURNS),
        "--json-schema", EVALUATOR_SCHEMA,
      ]
    ));
  } catch (err) {
    await writeLog(`evaluator-${feature.id}-FAILED`, err.stdout || "", err.stderr || String(err));
    throw err;
  }

  await writeLog(`evaluator-${feature.id}`, stdout, stderr);
  log(`  [evaluator] Finished for ${feature.id}`);

  return parseEvaluatorOutput(stdout);
}

function parseEvaluatorOutput(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    // claude --output-format json wraps result in { result, ... }
    const result = parsed.result || parsed;

    // The result text may contain the JSON verdict
    if (typeof result === "string") {
      // Extract JSON from markdown code blocks or raw text
      const jsonMatch = result.match(/```json\s*([\s\S]*?)```/) ||
                        result.match(/(\{[\s\S]*"verdict"[\s\S]*\})/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[1]);
      }
    }

    // If result is already structured with verdict
    if (result && result.verdict) return result;

    throw new Error("Could not extract verdict from evaluator output");
  } catch (err) {
    log(`  [evaluator] WARNING: Failed to parse output — ${err.message}`);
    return {
      verdict: "REVISE",
      total_score: 0,
      scores: {
        correctness: 0, verification: 0, api_contract: 0, scope_discipline: 0,
        security: 0, role_enforcement: 0, reliability: 0, handoff_readiness: 0,
      },
      evidence: [],
      issues: ["Evaluator output could not be parsed. Raw output saved to logs."],
      summary: "Evaluator output was not valid JSON. Manual review required.",
    };
  }
}

// ─── Logging ─────────────────────────────────────────────────────────────────

function log(msg) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] ${msg}`);
}

async function writeLog(name, stdout, stderr) {
  await mkdir(LOGS_DIR, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const logFile = resolve(LOGS_DIR, `${name}-${timestamp}.log`);
  const content = `=== STDOUT ===\n${stdout}\n\n=== STDERR ===\n${stderr}\n`;
  await writeFile(logFile, content, "utf-8");
  log(`  Log saved to ${logFile}`);
}

// ─── Ephemeral MongoDB ───────────────────────────────────────────────────────

let mongoServer = null;
let mongoUri = null;

// Start an in-memory MongoDB once per orchestrator run and expose its URI via
// mongoUri. Idempotent and non-fatal: if mongodb-memory-server isn't installed
// yet (e.g. before infra-002's builder adds it) we log and continue — features
// that don't need a DB (infra-001) still boot.
async function ensureMongo() {
  if (mongoServer) return mongoUri;
  try {
    const requireFromProject = createRequire(resolve(PROJECT_DIR, "server/package.json"));
    const modPath = requireFromProject.resolve("mongodb-memory-server");
    const mod = await import(pathToFileURL(modPath).href);
    const MongoMemoryServer = mod.MongoMemoryServer || mod.default?.MongoMemoryServer;
    log("  [mongo] Starting ephemeral MongoDB...");
    mongoServer = await MongoMemoryServer.create();
    mongoUri = mongoServer.getUri();
    log(`  [mongo] Ready at ${mongoUri}`);
  } catch (err) {
    log(`  [mongo] Not started (${err.message}). Continuing without a DB.`);
    mongoServer = null;
    mongoUri = null;
  }
  return mongoUri;
}

async function stopMongo() {
  if (!mongoServer) return;
  log("  [mongo] Stopping ephemeral MongoDB...");
  try {
    await mongoServer.stop();
  } catch (err) {
    log(`  [mongo] Stop warning: ${err.message}`);
  }
  mongoServer = null;
  mongoUri = null;
}

// Environment handed to every spawned child: process.env + dev harness vars +
// the live MONGODB_URI (when a DB is running). stripClaudeCode removes the
// CLAUDECODE marker so nested `claude` sessions can launch.
function harnessEnv({ stripClaudeCode = false } = {}) {
  const e = { ...process.env, ...HARNESS_ENV };
  if (mongoUri) e.MONGODB_URI = mongoUri;
  if (stripClaudeCode) delete e.CLAUDECODE;
  return e;
}

// ─── Server Lifecycle ────────────────────────────────────────────────────────

let serverProc = null;

async function startServer() {
  if (serverProc) {
    log("  [server] Already running, skipping start");
    return;
  }

  log("  [server] Starting dev server...");
  // detached: true makes the child a process-group leader on POSIX, so
  // stopServer's process.kill(-pid) can reap the whole `concurrently` tree
  // (npm → concurrently → vite/tsx → esbuild). Without it that kill fails
  // with ESRCH and the dev server orphans, holding ports 3000/5173 into the
  // next cycle. Not applicable on Windows (taskkill /T handles the tree).
  serverProc = spawn("npm", ["run", "dev"], {
    cwd: PROJECT_DIR,
    shell: SHELL,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: harnessEnv(),
  });

  // Keep the tail of server output so a failed startup isn't a black box
  // (e.g. a MongoDB connection error that exits before :3000 ever binds).
  let serverOutput = "";
  const capture = (chunk) => {
    serverOutput += chunk.toString();
    if (serverOutput.length > 8000) serverOutput = serverOutput.slice(-8000);
  };
  serverProc.stdout.on("data", capture);
  serverProc.stderr.on("data", capture);

  serverProc.on("error", (err) => {
    log(`  [server] Process error: ${err.message}`);
    serverProc = null;
  });

  serverProc.on("close", (code) => {
    log(`  [server] Exited with code ${code}`);
    serverProc = null;
  });

  // Wait for health endpoint to respond
  const maxWait = 30_000;
  const interval = 1_000;
  const start = Date.now();

  while (Date.now() - start < maxWait) {
    try {
      const ok = await checkHealth();
      if (ok) {
        log("  [server] Health check passed");
        return;
      }
    } catch {
      // not ready yet
    }
    await sleep(interval);
  }

  // Timed out — surface the captured output so the cause is visible, then kill.
  if (serverOutput.trim()) {
    log("  [server] Last output before timeout:\n" + serverOutput.trim());
  }
  stopServer();
  throw new Error("Server failed to start within 30s");
}

function checkHealth() {
  return new Promise((resolve, reject) => {
    const req = http.get("http://localhost:3000/api/health", (res) => {
      if (res.statusCode === 200) resolve(true);
      else reject(new Error(`Health returned ${res.statusCode}`));
      res.resume();
    });
    req.on("error", reject);
    req.setTimeout(2000, () => { req.destroy(); reject(new Error("timeout")); });
  });
}

function stopServer() {
  if (!serverProc) return;
  log("  [server] Stopping dev server...");
  try {
    // On Windows, need to kill the process tree
    if (process.platform === "win32") {
      execFile("taskkill", ["/pid", String(serverProc.pid), "/T", "/F"], (err) => {
        if (err) log(`  [server] taskkill warning: ${err.message}`);
      });
    } else {
      process.kill(-serverProc.pid, "SIGTERM");
    }
  } catch (err) {
    log(`  [server] Kill warning: ${err.message}`);
  }
  serverProc = null;
}

// ─── Progress Update ─────────────────────────────────────────────────────────

async function updateProgress(feature, verdict) {
  const now = new Date().toISOString();
  const entry = `
### ${now} — Orchestrator cycle for ${feature.id}

- **Feature:** ${feature.title}
- **Verdict:** ${verdict.verdict} (score: ${verdict.total_score}/16)
- **Summary:** ${verdict.summary}
${verdict.issues.length > 0 ? `- **Issues:** ${verdict.issues.join("; ")}` : ""}
`;

  let existing = "";
  try {
    existing = await readFile(PROGRESS_MD, "utf-8");
  } catch {
    existing = "# PROGRESS\n\nSession log maintained by the orchestrator.\n";
  }

  await writeFile(PROGRESS_MD, existing + entry, "utf-8");
}

// ─── Dry Run ─────────────────────────────────────────────────────────────────

async function dryRun(feature) {
  console.log("\n=== DRY RUN ===\n");
  console.log(`Feature: ${feature.id} — ${feature.title}`);
  console.log(`Priority: ${feature.priority}`);
  console.log(`Status: ${feature.status}`);
  console.log(`\nVerification steps:`);
  feature.verification.forEach((v, i) => console.log(`  ${i + 1}. ${v}`));
  console.log(`\n--- Builder Prompt ---`);
  console.log(buildBuilderPrompt(feature, null));
  console.log(`\n--- Evaluator Prompt ---`);
  console.log(buildEvaluatorPrompt(feature));
  console.log(`\n=== END DRY RUN ===`);
}

// ─── Main Loop ───────────────────────────────────────────────────────────────

async function runFeatureCycle(feature) {
  const data = await readFeatureList();

  log(`Starting cycle for ${feature.id}: ${feature.title}`);

  // Provision the ephemeral DB before the builder runs so builder, dev server,
  // and evaluator all share one live MONGODB_URI. No-op if it's already up or
  // if mongodb-memory-server isn't installed yet.
  await ensureMongo();

  // Mark in_progress
  setFeatureStatus(data, feature.id, "in_progress");
  await writeFeatureList(data);

  let attempt = 0;
  let previousIssues = null;

  while (attempt <= MAX_RETRIES) {
    attempt++;
    log(`Attempt ${attempt}/${MAX_RETRIES + 1} for ${feature.id}`);

    // Builder phase
    try {
      await runBuilder(feature, previousIssues);
    } catch (err) {
      log(`  [builder] ERROR: ${err.message}`);
      const freshData = await readFeatureList();
      setFeatureStatus(freshData, feature.id, "blocked");
      await writeFeatureList(freshData);
      throw err;
    }

    // Start server for evaluator's curl commands
    let verdict;
    try {
      await startServer();
    } catch (err) {
      log(`  [server] Failed to start: ${err.message}`);
      const freshData = await readFeatureList();
      setFeatureStatus(freshData, feature.id, "blocked");
      await writeFeatureList(freshData);
      throw err;
    }

    // Evaluator phase
    try {
      verdict = await runEvaluator(feature);
    } catch (err) {
      log(`  [evaluator] ERROR: ${err.message}`);
      const freshData = await readFeatureList();
      setFeatureStatus(freshData, feature.id, "blocked");
      await writeFeatureList(freshData);
      throw err;
    } finally {
      stopServer();
    }

    log(`  Verdict: ${verdict.verdict} (score: ${verdict.total_score}/16)`);

    if (verdict.verdict === "ACCEPT") {
      const freshData = await readFeatureList();
      setFeatureStatus(freshData, feature.id, "passing", verdict.evidence);
      await writeFeatureList(freshData);
      await updateProgress(feature, verdict);
      log(`  ${feature.id} ACCEPTED`);
      return verdict;
    }

    if (verdict.verdict === "BLOCK") {
      const freshData = await readFeatureList();
      setFeatureStatus(freshData, feature.id, "blocked");
      await writeFeatureList(freshData);
      await updateProgress(feature, verdict);
      log(`  ${feature.id} BLOCKED: ${verdict.summary}`);
      throw new Error(`BLOCKED: ${verdict.summary}`);
    }

    // REVISE — retry with issues
    if (attempt <= MAX_RETRIES) {
      log(`  REVISE — retrying with ${verdict.issues.length} issues`);
      previousIssues = verdict.issues;
    } else {
      log(`  REVISE — max retries exhausted`);
      const freshData = await readFeatureList();
      setFeatureStatus(freshData, feature.id, "blocked");
      await writeFeatureList(freshData);
      await updateProgress(feature, verdict);
      throw new Error(`Max retries exhausted for ${feature.id}. Issues: ${verdict.issues.join("; ")}`);
    }
  }
}

async function main() {
  log("Orchestrator starting");

  // Bootstrap: the scaffold feature (infra-001) is supposed to CREATE the
  // project dir, but agents/servers spawn with cwd: PROJECT_DIR. A missing
  // cwd makes spawn throw ENOENT before the agent starts, so ensure it exists.
  await mkdir(PROJECT_DIR, { recursive: true });

  const data = await readFeatureList();

  // Determine which features to run
  let featuresToRun = [];

  if (args.feature) {
    const f = getFeatureById(data, args.feature);
    if (!f) {
      console.error(`Feature ${args.feature} not found`);
      process.exit(1);
    }
    featuresToRun = [f];
  } else if (args.all) {
    featuresToRun = data.features
      .filter((f) => f.status === "not_started")
      .sort((a, b) => a.priority - b.priority);
  } else {
    const count = parseInt(args.count, 10) || 1;
    featuresToRun = data.features
      .filter((f) => f.status === "not_started")
      .sort((a, b) => a.priority - b.priority)
      .slice(0, count);
  }

  if (featuresToRun.length === 0) {
    log("No features to process. All done or none match criteria.");
    process.exit(0);
  }

  log(`Will process ${featuresToRun.length} feature(s): ${featuresToRun.map((f) => f.id).join(", ")}`);

  // Dry run mode
  if (args["dry-run"]) {
    for (const f of featuresToRun) {
      await dryRun(f);
    }
    process.exit(0);
  }

  // Run cycles sequentially
  let completed = 0;
  try {
    for (const feature of featuresToRun) {
      try {
        await runFeatureCycle(feature);
        completed++;
      } catch (err) {
        log(`STOPPING: ${err.message}`);
        break;
      }
    }
  } finally {
    await stopMongo();
  }

  log(`Orchestrator finished. ${completed}/${featuresToRun.length} features completed.`);
}

main().catch(async (err) => {
  console.error("Fatal error:", err);
  await stopMongo();
  process.exit(1);
});
