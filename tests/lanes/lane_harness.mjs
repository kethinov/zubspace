// Shared setup for the browser lanes (docs/browser-lanes.md).
//
// Every lane runs Chaos with the central spawn fixture, the maximum spawn
// loadout and scripted-route bots, joins one Chrome pilot with genuine keys,
// and writes result.json plus the server log to its artifact directory.

import "./browser_env.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  deleteSession,
  e2eWindowClass,
  execute,
  freePort,
  holdFirefoxKeys,
  metricsState as firefoxMetricsState,
  repoRoot,
  sleep,
  startGeckodriver,
  startRealServer,
  startStaticServer,
  stopProcess,
  waitForGeckodriver,
  waitForServerListening,
  webdriver,
} from "../../tools/browser_firefox_rtc_smoke.mjs";
import { brakeClientVelocity, openChromeClient, startChrome, waitForChrome, waitUntil } from "../e2e/combat_replay.mjs";
import { createBotSpawnFixture } from "../e2e/bot_spawn_fixture.mjs";
import { collectArtifactProvenance } from "../e2e/artifact_provenance.mjs";
import { serverDamageEventsSince } from "../e2e/bot_combat_evidence.mjs";
import { parseServerDeathEvents, parseZubspaceEvents } from "../../tools/server_events.mjs";
import { routeEnv, turnKey, weaponShotWait } from "./route_aim.mjs";

export { sleep, waitUntil };

export const ARENA = "chaos-zone";
// Which browser flies the pilot: chrome (default) or firefox.
export const BROWSER = process.env.ZUBSPACE_LANE_BROWSER || "chrome";
if (!["chrome", "firefox"].includes(BROWSER)) {
  throw new Error(`ZUBSPACE_LANE_BROWSER must be chrome or firefox, not ${BROWSER}`);
}
// WebDriver key values the Firefox helper doesn't map itself.
const FIREFOX_KEYS = { Tab: "\uE004", Home: "\uE011", Insert: "\uE016" };
export const SERVER_BOT_ID_BASE = 0x0300;
const wasmPath = "target/wasm32-unknown-unknown/debug/zubspace.wasm";

// The central spawn fixture puts every ship within two tiles of (8200, 8200).
// The default route runs 300 px south of it through open floor
// (tiles 502-522 x 531).
export const DEFAULT_ROUTE = { x: 8200, y: 8500, halfLength: 160, speed: 160 };
// Alternate either side of due south so hits land apart on the route.
export const SOUTH_HEADINGS = [19, 21, 20];
// Each shot's recoil leaves the pilot drifting; brake above this speed.
const DRIFT_LIMIT = 4;
// The pilot must stay roughly where it spawned for the geometry to hold.
const PILOT_ROUTE_DISTANCE = { min: 200, max: 400 };

// A ship setting from the zone's arena.conf, with [AllShips] as the default.
export function shipSetting(arenaConfig, ship, key) {
  let section = "";
  const values = {};
  for (const raw of arenaConfig.split(/\r?\n/)) {
    const line = raw.split(/[;#]/, 1)[0].trim();
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) { section = header[1]; continue; }
    const match = line.match(/^([A-Za-z]+)=(-?\d+)$/);
    if (match && match[1] === key) values[section] = Number(match[2]);
  }
  const value = values[ship] ?? values.AllShips;
  if (!Number.isFinite(value)) throw new Error(`missing authored ${ship} ${key}`);
  return value;
}

export async function readState(actor) {
  return actor.evaluate(`(() => {
    const m = window.__zubspaceUiMetrics;
    if (!m) return null;
    const local = m.localGameplayState || {};
    return {
      playerId: m.selfPlayerId, lifeSeq: m.playerLifeSeq, alive: m.playerAlive === true,
      serverAlive: m.serverPlayerAlive === true,
      x: m.playerX, y: m.playerY, velocityX: m.playerVelocityX, velocityY: m.playerVelocityY,
      direction: m.playerProtocolDirection, energy: m.playerEnergy, bombLevel: local.bombLevel,
      gunLevel: local.gunLevel, selfWins: m.selfWins, selfLosses: m.selfLosses,
      latestSnapshotServerTick: m.latestSnapshotServerTick,
      bots: (m.remotePlayers || []).filter((p) => p.id >= ${SERVER_BOT_ID_BASE}).map((p) => ({
        id: p.id, lifeSeq: p.lifeSeq, x: p.positionX, y: p.positionY,
        velocityX: p.velocityX, velocityY: p.velocityY, serverEnergy: p.serverEnergy })),
    };
  })()`);
}

// Every damage event the server applied to a bot since the lane began.
export function botDamage(lane) {
  return serverDamageEventsSince(lane.server, 0).filter((event) => event.victimId >= SERVER_BOT_ID_BASE);
}

// Every damage event the server applied to the pilot.
export function pilotDamage(lane) {
  return serverDamageEventsSince(lane.server, 0).filter((event) => event.victimId === lane.ready.playerId);
}

export function serverDeaths(lane) {
  return parseServerDeathEvents(lane.server.logs);
}

export function collisionWitnesses(lane) {
  return parseZubspaceEvents(lane.server.logs)
    .map((entry) => entry.event)
    .filter((event) => event.type === "server_collision_witness");
}

export async function damagePresentation(lane) {
  return lane.actor.evaluate("window.__zubspaceDamagePresentationTrace || []");
}

export function botOnRoute(bot, route) {
  return bot != null && Math.abs(bot.y - route.y) < 4 && Math.abs(bot.velocityY) < 5 &&
    Math.abs(Math.abs(bot.velocityX) - route.speed) < 10;
}

export async function turnTo(actor, heading) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const state = await readState(actor);
    const key = turnKey(state.direction, heading);
    if (key == null) return;
    await actor.press(key, 30);
  }
  throw new Error(`could not turn to heading ${heading}`);
}

// Launches the static server, the game server with scripted-route bots and
// headless (or headed) Chrome, and joins one pilot in its ship.
export async function startLane({ name, route = DEFAULT_ROUTE, botCount = 1, env = {} }) {
  if (!fs.existsSync(path.join(repoRoot, wasmPath))) {
    throw new Error(`missing ${wasmPath}; run make build-client first`);
  }
  const startedAt = Date.now();
  const artifactDir = process.env.ZUBSPACE_LANE_ARTIFACT_DIR ||
    fs.mkdtempSync(path.join(os.tmpdir(), `zubspace-lane-${name}-`));
  const provenance = collectArtifactProvenance({ runStartedAt: startedAt,
    e2eScript: `tests/lanes/${name}_lane.mjs`, wasm: wasmPath, clientEntry: "index.html" });
  const fixture = createBotSpawnFixture(ARENA, "central");
  const settingsText = fixture.evidence.settingsText;
  const browserPort = await freePort();
  const staticServer = await startStaticServer();
  let server;
  let serverPort;
  // freePort() releases the port before the server binds it, so another
  // process can take it in between. Retry on a fresh port when that happens.
  for (let attempt = 1; ; attempt += 1) {
    serverPort = await freePort();
    server = startRealServer(serverPort, {
      zone: ARENA,
      zoneRoot: fixture.root,
      botCount,
      env: {
        ZUBSPACE_SERVER_MAXED_SPAWN_LOADOUT: "true",
        ZUBSPACE_SERVER_ALLOW_ZONE_OVERRIDES: "1",
        ZUBSPACE_SERVER_TEST_BOT_ROUTE: routeEnv(route),
        ...env,
      },
    });
    try {
      await waitForServerListening(serverPort, server.child, server.logs);
      break;
    } catch (error) {
      await stopProcess(server.child).catch(() => {});
      if (attempt >= 3 || !server.logs.join("").includes("AddrInUse")) {
        staticServer.server.close();
        fs.rmSync(fixture.root, { recursive: true, force: true });
        throw error;
      }
    }
  }
  const lane = { name, route, startedAt, artifactDir, provenance, settingsText, server, browser: null,
    browserName: BROWSER, staticServer, fixture, serverPort, actor: null,
    playerName: `lane${name}`.slice(0, 14) };
  // Stops whatever has started so far, so a failure at any point (including
  // the browser refusing to launch) leaves nothing running.
  lane.cleanup = async () => {
    const { browser } = lane;
    await lane.actor?.close().catch(() => {});
    await Promise.all([browser && stopProcess(browser.child), stopProcess(server.child)]).catch(() => {});
    if (browser?.userDataDir) {
      fs.rmSync(browser.userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    }
    fs.rmSync(fixture.root, { recursive: true, force: true });
    staticServer.server.close();
  };
  try {
    // `browser` is the launched process: Chrome itself, or geckodriver with
    // the Firefox it starts. Both keep their output in `logs`.
    lane.browser = BROWSER === "firefox"
      ? startGeckodriver(browserPort, `lane-${name}`)
      : startChrome(browserPort, `lane-${name}`);
    await joinPilot(lane);
  } catch (error) {
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(path.join(artifactDir, "server.log"), server.logs.join(""));
    await lane.cleanup();
    error.message += ` (server log: ${path.join(artifactDir, "server.log")})`;
    throw error;
  }
  return lane;
}

// A Firefox session with the shared helper's preferences plus
// webgl.force-enabled. Under Xvfb, Firefox's GPU blocklist rejects the
// software renderer (llvmpipe), so a headed pilot gets no WebGL and the game
// never starts; headless Firefox renders in software either way.
async function createFirefoxSession(driver) {
  const headless = process.env.ZUBSPACE_FIREFOX_HEADLESS !== "0";
  const value = await webdriver(driver, "POST", "/session", { capabilities: { alwaysMatch: {
    browserName: "firefox",
    acceptInsecureCerts: true,
    "moz:firefoxOptions": {
      binary: process.env.FIREFOX_BIN || "firefox",
      args: headless ? ["-headless"] : ["--class", e2eWindowClass],
      prefs: {
        "webgl.force-enabled": true,
        "media.autoplay.default": process.env.ZUBSPACE_E2E_REQUIRE_AUDIO_GESTURE === "1" ? 1 : 0,
        "media.peerconnection.enabled": true,
        "dom.webaudio.enabled": true,
      },
    },
  } } });
  driver.sessionId = value.sessionId;
}

// The Firefox pilot, with the methods the lanes use on the Chrome client.
function firefoxActor(driver) {
  return {
    evaluate: (expression) => execute(driver, `return (${expression});`),
    press: (key, holdMs = 80) => holdFirefoxKeys(driver, [FIREFOX_KEYS[key] ?? key], holdMs),
    metricsState: () => firefoxMetricsState(driver),
    close: () => deleteSession(driver),
  };
}

// Opens the client in Firefox. The shared helper ends by clicking the game
// canvas, which zone news (open on a first join) now covers; the click was
// only for focus, so this focuses the canvas from script instead. Any first
// key closes the news and still reaches the game.
async function openFirefoxPilot(driver, url) {
  await webdriver(driver, "POST", `/session/${driver.sessionId}/url`, { url });
  await waitUntil("Firefox pilot canvas and client", async () => execute(driver,
    `return !!document.querySelector('#glcanvas') &&
      performance.getEntriesByType('resource').some((entry) => /zubspace\\.wasm/.test(entry.name));`), 60_000);
  await waitUntil("Firefox pilot RTC channels", async () => {
    const log = await execute(driver, "return window.__zubspaceNetworkLog || [];");
    const open = log.filter((entry) => entry.message === "rtc data channel open").map((entry) => entry.detail?.label);
    return ["zubspace-game", "zubspace-events", "zubspace-reliable"].every((label) => open.includes(label));
  }, 60_000);
  await waitUntil("Firefox pilot loading overlay hidden", async () => execute(driver,
    "const overlay = document.querySelector('#loading-overlay'); return !overlay || overlay.classList.contains('hidden');"),
  60_000);
  await execute(driver, "document.querySelector('#glcanvas')?.focus(); return true;");
}

async function joinPilot(lane) {
  const { browser, serverPort, staticServer } = lane;
  await (BROWSER === "firefox" ? waitForGeckodriver(browser) : waitForChrome(browser));
  const rtcUrl = `http://127.0.0.1:${serverPort}/v1/rtc/offer`;
  const url = `http://127.0.0.1:${staticServer.port}/index.html?rtc=${encodeURIComponent(rtcUrl)}` +
    `&password=secret&arena=${ARENA}&trace=1&packetlog=1&name=${lane.playerName}`;
  if (BROWSER === "firefox") {
    // The join itself installs the default ship, as in the old Firefox lane.
    await createFirefoxSession(browser);
    lane.actor = firefoxActor(browser);
    await openFirefoxPilot(browser, url);
  } else {
    lane.actor = await openChromeClient(browser, url);
    await lane.actor.enterShip();
  }
  await waitUntil("pilot is live in its ship", async () => {
    const metrics = (await lane.actor.metricsState()).uiMetrics || {};
    const local = metrics.localGameplayState || {};
    return metrics.playerAlive === true && metrics.serverPlayerAlive === true &&
      local.zoneMapReady === true && local.authorityPhase === "Live" &&
      local.pendingShipResetPosition === false;
  }, 30_000);
  lane.ready = await readState(lane.actor);
}

export async function waitForBotsOnRoute(lane, count = 1, timeoutMs = 20_000) {
  await waitUntil(`${count} scripted bot(s) on the route`, async () =>
    (await readState(lane.actor)).bots.filter((bot) => botOnRoute(bot, lane.route)).length >= count, timeoutMs);
}

// One aimed shot at the route bot: brake, turn, wait for the moment the
// projectile and the bot reach the route line together, then press the key.
// Returns the shot record, or null when this attempt had no shot (the caller
// simply tries again).
export async function aimedShot(lane, { heading, key, holdMs, projectileSpeed, latencySeconds,
  fireWindowSeconds = 0.1, minEnergy = 0, endMargin = 16, leadSeconds = 0 }) {
  const { actor, route } = lane;
  const before = await readState(actor);
  if (Math.hypot(before.velocityX, before.velocityY) > DRIFT_LIMIT) {
    const brake = await brakeClientVelocity(actor, 5_000);
    if (!brake.braked) throw new Error(`pilot could not brake its drift: ${JSON.stringify(brake)}`);
  }
  await turnTo(actor, heading);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const state = await readState(actor);
    if (!state.alive) throw new Error("the pilot died; nothing in this lane should damage it");
    const routeDistance = route.y - state.y;
    if (routeDistance < PILOT_ROUTE_DISTANCE.min || routeDistance > PILOT_ROUTE_DISTANCE.max ||
        Math.abs(state.x - route.x) > route.halfLength) {
      throw new Error(`pilot left its firing position: ${JSON.stringify({ x: state.x, y: state.y })}`);
    }
    const bot = state.bots.find((candidate) => botOnRoute(candidate, route));
    if (bot == null || state.energy < minEnergy || state.direction !== heading) return null;
    const shot = weaponShotWait({ route, heading, projectileSpeed, endMargin,
      latencySeconds: latencySeconds + leadSeconds, bot,
      pilot: { x: state.x, y: state.y, velocityX: state.velocityX, velocityY: state.velocityY } });
    if (shot == null) return null;
    if (shot.wait < -fireWindowSeconds) {
      await sleep(100);
      continue;
    }
    if (shot.wait > fireWindowSeconds) {
      await sleep(Math.min(shot.wait - fireWindowSeconds / 2, 0.4) * 1000);
      continue;
    }
    await actor.press(key, holdMs);
    return { at: Date.now() - lane.startedAt, heading, key, crossingX: Math.round(shot.crossingX),
      wait: Number(shot.wait.toFixed(3)), botId: bot.id, botLifeSeq: bot.lifeSeq,
      pilot: { x: Math.round(state.x), y: Math.round(state.y),
        velocityX: state.velocityX, velocityY: state.velocityY } };
  }
  return null;
}

export const BULLET_TYPES = new Set([1, 2]);
// A bullet hits the bot's hull exactly, so fire a short burst centred on the
// crossing: the first bullet leaves early, the next on time.
const BURST_HOLD_MS = 300;
const BURST_LEAD_SECONDS = 0.12;

// One aimed bullet burst; appends the shot record to `shots` when it fired.
export async function bulletBurst(lane, shots) {
  const bulletSpeed = shipSetting(lane.settingsText, "Warbird", "BulletSpeed") / 10;
  const shot = await aimedShot(lane, { heading: SOUTH_HEADINGS[shots.length % SOUTH_HEADINGS.length],
    key: "Control", holdMs: BURST_HOLD_MS, projectileSpeed: bulletSpeed, latencySeconds: 0.08,
    leadSeconds: BURST_LEAD_SECONDS, minEnergy: 200 });
  if (shot) shots.push(shot);
  else await sleep(50);
  return shot;
}

// The pilot's bullet hits on bots.
export function pilotBulletHits(lane) {
  return botDamage(lane).filter((event) =>
    event.shooterId === lane.ready.playerId && BULLET_TYPES.has(event.weapon & 0x1f));
}

// Fires bullet bursts until a bot life ends; the life must end by the pilot's
// bullet. Returns the lethal damage event.
export async function killWithBullets(lane, shots, deadline) {
  for (;;) {
    const lethal = botDamage(lane).find((event) => event.lethal === true);
    if (lethal) {
      if (lethal.shooterId !== lane.ready.playerId || !BULLET_TYPES.has(lethal.weapon & 0x1f)) {
        throw new Error(`a bot life ended by something other than the pilot's bullet: ${JSON.stringify(lethal)}`);
      }
      return lethal;
    }
    if (Date.now() > deadline) throw new Error("bullets did not kill the bot in time");
    await bulletBurst(lane, shots);
  }
}

// Writes result.json and the server log, stops every process the lane
// started, prints a one-line summary and sets the exit code.
export async function finishLane(lane, { failure, details = {}, summary = {} }) {
  const result = { lane: lane.name, browser: lane.browserName, ok: failure == null, failure: failure ?? null,
    elapsedMs: Date.now() - lane.startedAt, route: lane.route, ...details, provenance: lane.provenance };
  fs.mkdirSync(lane.artifactDir, { recursive: true });
  fs.writeFileSync(path.join(lane.artifactDir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  fs.writeFileSync(path.join(lane.artifactDir, "server.log"), lane.server.logs.join(""));
  await lane.cleanup();
  console.log(JSON.stringify({ lane: lane.name, browser: lane.browserName, ok: result.ok, elapsedMs: result.elapsedMs, ...summary,
    artifacts: lane.artifactDir }));
  if (failure) {
    console.error(failure);
    process.exitCode = 1;
  }
}

// Runs a lane body with the harness's setup and cleanup around it.
export async function runLane(options, body) {
  let lane;
  try {
    lane = await startLane(options);
  } catch (error) {
    console.error(error.stack || String(error));
    process.exitCode = 1;
    return;
  }
  let outcome;
  try {
    outcome = await body(lane);
  } catch (error) {
    outcome = { failure: error.stack || String(error), details: lane.details ?? {}, summary: lane.summary ?? {} };
  }
  await finishLane(lane, outcome ?? {});
}
