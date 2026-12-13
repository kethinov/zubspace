// Respawn presentation lane.
//
// Claim: after the pilot kills a bot, the browser shows the bot's next life
// no earlier than the server's respawn delay and no more than 150 ticks
// after it, at the fixed spawn point, and actually draws its ship.
//
// "At its spawn point" means where the server says it put the new life
// (its `server bot respawned` log), allowing for the distance the bot can
// fly before the browser first lists it.
//
// These are the old bot lane's respawn rules (BOT_RESPAWN_PRESENTATION_SLACK_TICKS
// and the sprite-draw check in tests/e2e/bot_combat_evidence.mjs). The central
// spawn fixture puts the new life next to the pilot, well inside its view,
// so the old lane's out-of-range exemption never applies here.

import "./browser_env.mjs"; // first: the Firefox helpers read GECKODRIVER_BIN when they load
import { deathForHit } from "./kill_evidence.mjs";
import { killWithBullets, readState, runLane, serverDeaths, sleep, waitForBotsOnRoute } from "./lane_harness.mjs";

const laneTimeoutMs = Number(process.env.ZUBSPACE_LANE_TIMEOUT_MS || 120_000);
export const RESPAWN_SLACK_TICKS = 150;
// Tolerance for where the browser first lists the new life, beyond the
// distance the bot can fly in the meantime.
const SPAWN_POSITION_SLACK = 16;

// Signed difference between two u32 server ticks.
function tickDiff(current, anchor) {
  return ((current - anchor) >>> 0) | 0;
}

// The server's own record of where it put the bot's new life.
function serverRespawn(logs, id, lifeSeq) {
  for (const line of logs.join("").split("\n")) {
    if (!line.includes("server bot respawned")) continue;
    const field = (name) => Number(line.match(new RegExp(`\\b${name}=(-?[0-9.]+)`))?.[1]);
    if (field("bot_id") === id && field("life_seq") === lifeSeq) {
      return { serverTick: field("server_tick"), x: field("x"), y: field("y") };
    }
  }
  return null;
}

// The newest sprite draw for a bot life that the browser really presented.
function drawnSprite(frames, id, lifeSeq) {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const entry = (frames[index].entries || []).find((candidate) =>
      candidate.id === id && candidate.lifeSeq === lifeSeq && candidate.authoritativeMember === true &&
      candidate.drawn === true && candidate.suppression === "none" && candidate.alpha > 0 &&
      candidate.positionPresent === true && candidate.renderPositionPresent === true);
    if (entry) return { at: frames[index].at, ...entry };
  }
  return null;
}

await runLane({ name: "respawn" }, async (lane) => {
  const { actor } = lane;
  const shots = [];
  const details = { shots };
  lane.details = details;
  const deadline = lane.startedAt + laneTimeoutMs;
  await waitForBotsOnRoute(lane);
  const lethal = await killWithBullets(lane, shots, deadline);
  const death = deathForHit(serverDeaths(lane), lethal, lane.ready.playerId);
  if (!death || !(death.respawnDelayMs > 0)) throw new Error(`no server death record for ${JSON.stringify(lethal)}`);
  details.death = death;
  const configuredTicks = Math.ceil(death.respawnDelayMs / 10);

  // Watch for the next life as closely as the browser allows.
  let firstSeen = null;
  const watchUntil = Date.now() + death.respawnDelayMs + RESPAWN_SLACK_TICKS * 10 + 5_000;
  while (firstSeen == null && Date.now() < watchUntil) {
    const state = await readState(actor);
    const bot = state.bots.find((candidate) => candidate.id === death.victimId &&
      candidate.lifeSeq === death.victimNextLifeSeq);
    if (bot) {
      firstSeen = { latestSnapshotServerTick: state.latestSnapshotServerTick, x: bot.x, y: bot.y,
        elapsedTicks: tickDiff(state.latestSnapshotServerTick, death.serverTick),
        pilot: { x: state.x, y: state.y } };
    } else {
      await sleep(20);
    }
  }
  details.firstSeen = firstSeen;
  details.configuredTicks = configuredTicks;
  if (firstSeen == null) throw new Error("the browser never showed the bot's next life");
  if (firstSeen.elapsedTicks < configuredTicks || firstSeen.elapsedTicks > configuredTicks + RESPAWN_SLACK_TICKS) {
    throw new Error(`the next life appeared outside its respawn deadline: ${JSON.stringify({ firstSeen, configuredTicks })}`);
  }
  // A new life may already have moved toward its route by the time the
  // browser first lists it, but no farther than it can fly in that time.
  const respawn = serverRespawn(lane.server.logs, death.victimId, death.victimNextLifeSeq);
  details.serverRespawn = respawn;
  if (respawn == null) throw new Error("the server logged no respawn for the next life");
  const fromSpawn = Math.hypot(firstSeen.x - respawn.x, firstSeen.y - respawn.y);
  const flown = lane.route.speed * Math.max(0, tickDiff(firstSeen.latestSnapshotServerTick, respawn.serverTick)) / 100;
  if (fromSpawn > flown + SPAWN_POSITION_SLACK) {
    throw new Error(`the next life appeared away from its spawn point: ${JSON.stringify({ firstSeen, respawn, fromSpawn, flown })}`);
  }

  // The browser must actually draw the new life's ship.
  let sprite = null;
  const spriteDeadline = Date.now() + 2_000;
  while (sprite == null && Date.now() < spriteDeadline) {
    sprite = drawnSprite(await actor.evaluate("window.__zubspaceRemoteSpriteTrace || []"),
      death.victimId, death.victimNextLifeSeq);
    if (sprite == null) await sleep(50);
  }
  details.sprite = sprite;
  if (sprite == null) throw new Error("the browser listed the next life but never drew its ship");
  // And it goes on to fly its route as an ordinary life.
  await waitForBotsOnRoute(lane);
  return {
    details,
    summary: { killedLife: death.victimLifeSeq, nextLife: death.victimNextLifeSeq,
      configuredTicks, elapsedTicks: firstSeen.elapsedTicks, fromSpawn: Math.round(fromSpawn) },
  };
});
