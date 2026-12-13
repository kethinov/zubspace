// Counterfire lane.
//
// Claim: a bot's ordinary gunfire damages and kills the pilot, and the
// browser shows it: it draws the bot's bullets, records each hit with the
// damage identity the server applied, shows the death, and brings the pilot
// back under a newer life.
//
// The bot runs the scripted route in turret mode
// (ZUBSPACE_SERVER_TEST_BOT_FIRE_TICKS): it stops directly across from the
// pilot, faces it and fires on a fixed schedule. The pilot just waits.

import "./browser_env.mjs"; // first: the Firefox helpers read GECKODRIVER_BIN when they load
import { damageTraceMatches } from "../e2e/combat_replay.mjs";
import { BULLET_TYPES, pilotDamage, readState, runLane, sleep, waitUntil } from "./lane_harness.mjs";

const FIRE_INTERVAL_TICKS = 50;

async function pilotTraces(actor) {
  return actor.evaluate(`(() => ({
    damageTrace: window.__zubspaceDamageTrace || [],
    spriteTrace: (window.__zubspaceRemoteSpriteTrace || []).map((frame) => ({ at: frame.at,
      projectiles: (frame.projectiles?.entries || []).filter((entry) => entry.drawn === true) })),
    metrics: (() => { const m = window.__zubspaceUiMetrics || {};
      return { alive: m.playerAlive === true, serverAlive: m.serverPlayerAlive === true,
        lifeSeq: m.playerLifeSeq, respawnSeq: m.playerRespawnSeq ?? 0, selfLosses: m.selfLosses,
        lastSelfDamageAttackerId: m.lastSelfDamageAttackerId, lastSelfDamageServerSeq: m.lastSelfDamageServerSeq,
        lastSelfDamageShooterLifeSeq: m.lastSelfDamageShooterLifeSeq }; })(),
  }))()`);
}

// Newer in wrap-safe u32 order.
function newerLife(candidate, than) {
  const diff = (candidate - than) >>> 0;
  return diff !== 0 && diff < 0x80000000;
}

await runLane({ name: "counterfire", env: { ZUBSPACE_SERVER_TEST_BOT_FIRE_TICKS: String(FIRE_INTERVAL_TICKS) } },
  async (lane) => {
    const { actor } = lane;
    const details = {};
    lane.details = details;
    const initial = await pilotTraces(actor);
    details.initial = initial.metrics;
    const botHits = () => pilotDamage(lane).filter((event) =>
      event.shooterId >= 0x0300 && BULLET_TYPES.has(event.weapon & 0x1f));

    // The bot's bullets reach the pilot and the browser records the hit as
    // the server applied it.
    await waitUntil("a bot bullet damages the pilot", async () => botHits().length > 0, 30_000);
    let applied = null;
    await waitUntil("the browser applies the bot's damage identity", async () => {
      const { damageTrace, metrics } = await pilotTraces(actor);
      applied = botHits().find((event) =>
        damageTrace.some((entry) => damageTraceMatches(entry, event)) ||
        (metrics.lastSelfDamageAttackerId === event.shooterId &&
          metrics.lastSelfDamageServerSeq === event.damageSeq &&
          metrics.lastSelfDamageShooterLifeSeq === event.shooterLifeSeq)) ?? null;
      return applied != null;
    }, 10_000);
    details.appliedHit = applied;

    // Keep watching until a bot bullet kills the pilot, sampling what the
    // browser drew and whether it showed the pilot dead.
    const drawnBotBullets = new Map();
    let sawDeath = false;
    let lethal = null;
    const deathDeadline = Date.now() + 30_000;
    while (Date.now() < deathDeadline) {
      const { spriteTrace, metrics } = await pilotTraces(actor);
      for (const frame of spriteTrace) {
        for (const entry of frame.projectiles) {
          if (entry.sourcePlayerId >= 0x0300) {
            drawnBotBullets.set(`${entry.sourcePlayerId}:${entry.sourceLifeSeq}:${entry.authorityProjectileId}`,
              { at: frame.at, entry });
          }
        }
      }
      lethal = pilotDamage(lane).find((event) => event.lethal === true) ?? null;
      if (lethal && (!metrics.alive || !metrics.serverAlive || newerLife(metrics.lifeSeq, lethal.victimLifeSeq))) {
        sawDeath = true;
        break;
      }
      await sleep(lethal ? 20 : 200);
    }
    details.lethal = lethal;
    details.drawnBotBullets = [...drawnBotBullets.values()].slice(0, 8);
    if (lethal == null) throw new Error("the bot's gunfire did not kill the pilot in time");
    if (lethal.shooterId < 0x0300 || !BULLET_TYPES.has(lethal.weapon & 0x1f)) {
      throw new Error(`the pilot was killed by something other than a bot bullet: ${JSON.stringify(lethal)}`);
    }
    if (!sawDeath) throw new Error("the browser never showed the pilot's death");
    const killerBullets = [...drawnBotBullets.values()].filter(({ entry }) =>
      entry.sourcePlayerId === lethal.shooterId && entry.sourceLifeSeq === lethal.shooterLifeSeq);
    if (killerBullets.length === 0) {
      throw new Error("the browser never drew the killing bot's bullets");
    }

    // The browser brings the pilot back under a newer life.
    let returned = null;
    await waitUntil("the browser returns the pilot under a newer life", async () => {
      const { metrics } = await pilotTraces(actor);
      returned = metrics;
      return metrics.alive && metrics.serverAlive && metrics.respawnSeq > initial.metrics.respawnSeq &&
        newerLife(metrics.lifeSeq, lethal.victimLifeSeq);
    }, 15_000);
    details.returned = returned;
    const finalState = await readState(actor);
    return {
      details,
      summary: { botHits: botHits().length, killedLife: lethal.victimLifeSeq, returnedLife: returned.lifeSeq,
        drawnBotBullets: drawnBotBullets.size, losses: finalState.selfLosses },
    };
  });
