// Bot dogfight soak.
//
// Runs the old autonomous bot lane (tests/e2e/bot_authority.mjs, exactly as
// `make test-e2e-bots` runs it) several times under Xvfb and reports a pass
// rate and a count per failure type. It is a trend, not a gate: failed runs
// do not fail the soak. With ZUBSPACE_LANE_SOAK_BASELINE pointing at an
// earlier soak.json, it also prints the change in pass rate, which is the
// release check in docs/browser-lanes.md.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { failureType, soakSummary } from "./soak_summary.mjs";

const runs = Number(process.env.ZUBSPACE_LANE_SOAK_RUNS || 20);
const runTimeoutMs = Number(process.env.ZUBSPACE_LANE_SOAK_RUN_TIMEOUT_MS || 15 * 60_000);
if (!Number.isInteger(runs) || runs < 1) throw new Error("ZUBSPACE_LANE_SOAK_RUNS must be a positive integer");
const artifactDir = process.env.ZUBSPACE_LANE_ARTIFACT_DIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "zubspace-lane-soak-"));
fs.mkdirSync(artifactDir, { recursive: true });
const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");

// The same environment as `make test-e2e-bots`.
const laneEnv = {
  ZUBSPACE_E2E_BOT_SPAWN_FIXTURE: "central",
  ZUBSPACE_SERVER_TEST_PASSIVE_BOT_LIFE_SEQ: "1,2",
  ZUBSPACE_SMOKE_BOT_COUNT: "2",
  ZUBSPACE_SMOKE_LOG_LEVEL: "debug",
  ZUBSPACE_E2E_HEADLESS: "0",
  ZUBSPACE_E2E_REQUIRE_AUDIO_GESTURE: "1",
};

const groupAlive = (pid) => { try { process.kill(-pid, 0); return true; } catch { return false; } };
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; } };

// Stops a run's process group: SIGTERM first, so Xvfb removes its lock and
// socket, then SIGKILL for anything still there after three seconds.
function stopGroup(pid) {
  try { process.kill(-pid, "SIGTERM"); } catch { return; }
  const until = Date.now() + 3_000;
  while (groupAlive(pid) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  try { process.kill(-pid, "SIGKILL"); } catch {}
}

// The old lane refuses to start beside a stale X lock. A lock whose owner is
// gone is stale by definition, so remove it and its socket.
function clearStaleXLocks() {
  for (const name of fs.readdirSync("/tmp")) {
    const match = name.match(/^\.X(\d+)-lock$/);
    if (!match) continue;
    const owner = Number(fs.readFileSync(path.join("/tmp", name), "utf8").trim());
    if (!Number.isInteger(owner) || owner <= 0 || pidAlive(owner)) continue;
    fs.rmSync(path.join("/tmp", name), { force: true });
    fs.rmSync(`/tmp/.X11-unix/X${match[1]}`, { force: true });
  }
}

// Stopping the soak stops the run in progress with it; runs are detached
// process groups, so they would otherwise outlive it and block later runs.
let currentGroup = null;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (currentGroup) stopGroup(currentGroup);
    clearStaleXLocks();
    process.exit(130);
  });
}

function runOnce(index) {
  const logPath = path.join(artifactDir, `run-${String(index).padStart(2, "0")}.log`);
  const log = fs.openSync(logPath, "w");
  const startedAt = Date.now();
  return new Promise((resolve) => {
    let timedOut = false;
    const child = spawn("xvfb-run", ["-a", "-s", "-screen 0 1440x1000x24", "node", "tests/e2e/bot_authority.mjs"], {
      cwd: repoRoot, env: { ...process.env, ...laneEnv }, stdio: ["ignore", log, log], detached: true,
    });
    currentGroup = child.pid;
    const timer = setTimeout(() => {
      timedOut = true;
      stopGroup(child.pid);
    }, runTimeoutMs);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      currentGroup = null;
      // Whatever the run left behind (Xvfb, Chrome, the server) goes with
      // its process group, so the next run starts clean.
      stopGroup(child.pid);
      clearStaleXLocks();
      fs.closeSync(log);
      const text = fs.readFileSync(logPath, "utf8");
      const type = code === 0 && !timedOut ? null
        : `${timedOut ? `timed out after ${runTimeoutMs} ms: ` : ""}${failureType(text)}`;
      resolve({ run: index, ok: code === 0 && !timedOut, exitCode: code, signal, timedOut,
        elapsedMs: Date.now() - startedAt, load: os.loadavg()[0], failureType: type, log: logPath });
    });
  });
}

clearStaleXLocks();
const results = [];
for (let index = 1; index <= runs; index += 1) {
  const result = await runOnce(index);
  results.push(result);
  console.log(JSON.stringify({ soakRun: index, ok: result.ok, elapsedMs: result.elapsedMs,
    failureType: result.failureType }));
}

const summary = soakSummary(results);
const baselinePath = process.env.ZUBSPACE_LANE_SOAK_BASELINE;
if (baselinePath) {
  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  summary.baseline = { path: baselinePath, passRate: baseline.passRate, runs: baseline.runs,
    change: Number((summary.passRate - baseline.passRate).toFixed(3)) };
}
fs.writeFileSync(path.join(artifactDir, "soak.json"),
  `${JSON.stringify({ ...summary, results }, null, 2)}\n`);
console.log(JSON.stringify({ soak: "bot-dogfight", ...summary, artifacts: artifactDir }));
