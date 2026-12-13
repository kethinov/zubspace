// Bullet presentation lane.
//
// Claim: genuine primary-fire bullets hit a moving bot, and the browser shows
// it. The first hit lowers the bot's energy as the browser shows it. The
// killing bullet removes that life from the browser, adds a win to the
// pilot's score, shows a kill message naming the pilot, and draws the
// explosion where the browser drew the bot. A bullet then hits the bot's next
// life and the browser draws that hit too.
//
// The bot flies a scripted shuttle and never fires; the pilot never thrusts.

import "./browser_env.mjs"; // first: the Firefox helpers read GECKODRIVER_BIN when they load
import { deathForHit, drawnSpriteForHit, killPresentation } from "./kill_evidence.mjs";
import {
  BULLET_TYPES, botDamage, bulletBurst, damagePresentation, pilotBulletHits, runLane, serverDeaths, shipSetting,
  waitForBotsOnRoute, waitUntil,
} from "./lane_harness.mjs";

const laneTimeoutMs = Number(process.env.ZUBSPACE_LANE_TIMEOUT_MS || 120_000);

async function killMetrics(actor) {
  return actor.evaluate(`(() => {
    const m = window.__zubspaceUiMetrics || {};
    return { selfWins: m.selfWins, combatKillNotificationCount: m.combatKillNotificationCount,
      lastCombatKillNotification: m.lastCombatKillNotification,
      remoteShipExplosionCount: m.remoteShipExplosionCount,
      remoteShipExplosionWitnesses: m.remoteShipExplosionWitnesses,
      authoritativeSnapshotActors: m.authoritativeSnapshotActors, remotePlayers: m.remotePlayers };
  })()`);
}

async function browserBotEnergy(actor, id, lifeSeq) {
  return actor.evaluate(`(() => {
    const bot = (window.__zubspaceUiMetrics?.remotePlayers || []).find((p) => p.id === ${id} && p.lifeSeq === ${lifeSeq});
    return bot ? bot.serverEnergy : null;
  })()`);
}

await runLane({ name: "bullet" }, async (lane) => {
  const { actor } = lane;
  const playerId = lane.ready.playerId;
  const bulletSpeed = shipSetting(lane.settingsText, "Warbird", "BulletSpeed") / 10;
  const shots = [];
  const details = { bulletSpeed, shots };
  lane.details = details;
  const hits = () => pilotBulletHits(lane);
  const fire = () => bulletBurst(lane, shots);
  const deadline = lane.startedAt + laneTimeoutMs;
  await waitForBotsOnRoute(lane);
  const before = await killMetrics(actor);

  // Encounter 1: the first hit lowers the bot's energy in the browser.
  while (hits().length === 0) {
    if (Date.now() > deadline) throw new Error("no bullet hit the bot in time");
    await fire();
  }
  const firstHit = hits()[0];
  let shownEnergy = null;
  await waitUntil("the browser shows the bot's energy drop", async () => {
    shownEnergy = await browserBotEnergy(actor, firstHit.victimId, firstHit.victimLifeSeq);
    return shownEnergy != null && shownEnergy < firstHit.energyBefore;
  }, 3_000);
  details.energyDrop = { hit: firstHit, shownEnergy };

  // Keep firing until a bullet kills that life.
  let lethal = null;
  while (lethal == null) {
    if (Date.now() > deadline) throw new Error("bullets did not kill the bot in time");
    const lifeEnded = botDamage(lane).find((event) => event.victimId === firstHit.victimId &&
      event.victimLifeSeq === firstHit.victimLifeSeq && event.lethal === true);
    if (lifeEnded) {
      if (lifeEnded.shooterId !== playerId || !BULLET_TYPES.has(lifeEnded.weapon & 0x1f)) {
        throw new Error(`the bot life ended by something other than the pilot's bullet: ${JSON.stringify(lifeEnded)}`);
      }
      lethal = lifeEnded;
      break;
    }
    await fire();
  }
  details.lethal = lethal;
  const death = deathForHit(serverDeaths(lane), lethal, playerId);
  if (!death || death.energyAfter !== 0) throw new Error(`no server death record for ${JSON.stringify(lethal)}`);
  let kill = null;
  try {
    await waitUntil("the browser presents the kill", async () => {
      const lethalSprite = drawnSpriteForHit(await damagePresentation(lane), lethal);
      kill = killPresentation({ metrics: await killMetrics(actor), before, death, lethalSprite,
        playerName: lane.playerName });
      return kill.ok;
    }, 5_000);
  } finally {
    details.kill = kill;
  }

  // Encounter 2: a bullet hits the next life and the browser draws it.
  await waitForBotsOnRoute(lane);
  let nextHit = null;
  while (nextHit == null) {
    if (Date.now() > deadline) throw new Error("no bullet hit the bot's next life in time");
    const presentation = await damagePresentation(lane);
    nextHit = hits().find((event) => event.victimId === death.victimId &&
      event.victimLifeSeq === death.victimNextLifeSeq && drawnSpriteForHit(presentation, event)) ?? null;
    if (nextHit == null) await fire();
  }
  details.nextLifeHit = nextHit;
  return {
    details,
    summary: { shots: shots.length, hits: hits().length, killedLife: lethal.victimLifeSeq,
      nextLifeHit: nextHit.victimLifeSeq, explosionDistance: kill.explosionDistance },
  };
});
