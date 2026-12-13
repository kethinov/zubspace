import test from "node:test";
import assert from "node:assert/strict";
import { deathForHit, drawnSpriteForHit, killPresentation } from "./kill_evidence.mjs";

const death = { damageSeq: 7, victimId: 0x300, victimLifeSeq: 1, victimNextLifeSeq: 2, killerId: 0,
  greenCollectibleId: 11, serverTick: 2000, energyAfter: 0 };
const witness = { ordinal: 1, authoritySegment: "3", playerId: 0x300, nextLifeSeq: 2, respawnAtTick: 2200,
  greenCollectibleId: 11, x: 8208, y: 8500 };
const before = { selfWins: 0, combatKillNotificationCount: 0, remoteShipExplosionCount: 0 };
const after = { selfWins: 1, combatKillNotificationCount: 1, lastCombatKillNotification: "Squidward(30) killed by: lanebullet",
  remoteShipExplosionCount: 1, remoteShipExplosionWitnesses: [witness], authoritativeSnapshotActors: [], remotePlayers: [] };
const sprite = { authoritativeX: 8210, authoritativeY: 8500 };

test("a fully presented kill passes", () => {
  const kill = killPresentation({ metrics: after, before, death, lethalSprite: sprite, playerName: "lanebullet" });
  assert.equal(kill.ok, true, JSON.stringify(kill.checks));
  assert.equal(kill.explosionDistance, 2);
});

test("each missing piece of the kill fails on its own", () => {
  const cases = {
    deadLifeOmitted: { ...after, remotePlayers: [{ id: 0x300, lifeSeq: 1 }] },
    scoreAdvanced: { ...after, selfWins: 0 },
    killNotified: { ...after, lastCombatKillNotification: "Squidward(30) killed by: someoneelse" },
    explosionAdvanced: { ...after, remoteShipExplosionCount: 0 },
  };
  for (const [check, metrics] of Object.entries(cases)) {
    const kill = killPresentation({ metrics, before, death, lethalSprite: sprite, playerName: "lanebullet" });
    assert.equal(kill.ok, false, check);
    assert.equal(kill.checks[check], false, check);
  }
});

test("an explosion drawn away from the bot fails", () => {
  const kill = killPresentation({ metrics: after, before, death,
    lethalSprite: { authoritativeX: 8300, authoritativeY: 8500 }, playerName: "lanebullet" });
  assert.equal(kill.checks.explosionAtBot, false);
});

test("deaths and drawn sprites are matched to the exact hit", () => {
  const hit = { damageSeq: 7, victimId: 0x300, victimLifeSeq: 1, projectileId: 5 };
  assert.equal(deathForHit([{ ...death, killerId: 9 }, death], hit, 0), death);
  assert.equal(deathForHit([death], { ...hit, victimLifeSeq: 2 }, 0), null);
  const drawn = { damage: { projectileId: 5, victimId: 0x300, victimLifeSeq: 1 },
    sprite: { drawn: true, suppression: "none", authoritativeX: 1, authoritativeY: 2 } };
  assert.equal(drawnSpriteForHit([drawn], hit), drawn.sprite);
  assert.equal(drawnSpriteForHit([{ ...drawn, sprite: { ...drawn.sprite, suppression: "hidden" } }], hit), null);
});
