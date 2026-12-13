// What a lane must see in the browser when the pilot kills a bot, as pure
// functions. These are the old bot lane's kill-presentation rules
// (provePresentedBotCombatCycle in tests/e2e/bot_combat_evidence.mjs),
// unchanged.

import { exactRemoteDeathExplosionWitness, killNotificationNamesPlayer } from "../e2e/bot_combat_evidence.mjs";

export const EXPLOSION_DISTANCE_LIMIT = 32;

// The server's death record for a lethal damage event.
export function deathForHit(deaths, hit, killerId) {
  return deaths.find((death) => death.damageSeq === hit.damageSeq && death.victimId === hit.victimId &&
    death.victimLifeSeq === hit.victimLifeSeq && death.killerId === killerId) ?? null;
}

// Whether the browser has fully presented a kill. `before` is the metrics
// snapshot from before the kill; `lethalSprite` is where the browser drew
// the bot for the lethal hit (its damage presentation entry).
export function killPresentation({ metrics, before, death, lethalSprite, playerName }) {
  const deadActor = (metrics.authoritativeSnapshotActors || []).some((actor) =>
    actor.id === death.victimId && actor.lifeSeq === death.victimLifeSeq);
  const deadRemote = (metrics.remotePlayers || []).some((player) =>
    player.id === death.victimId && player.lifeSeq === death.victimLifeSeq);
  const explosion = exactRemoteDeathExplosionWitness(metrics, death, before.remoteShipExplosionCount ?? 0);
  const explosionDistance = explosion && lethalSprite
    ? Math.hypot(explosion.x - lethalSprite.authoritativeX, explosion.y - lethalSprite.authoritativeY)
    : null;
  const checks = {
    deadLifeOmitted: !deadActor && !deadRemote,
    scoreAdvanced: metrics.selfWins >= (before.selfWins ?? 0) + 1,
    killNotified: (metrics.combatKillNotificationCount ?? 0) >= (before.combatKillNotificationCount ?? 0) + 1 &&
      killNotificationNamesPlayer(metrics.lastCombatKillNotification, playerName),
    explosionAdvanced: (metrics.remoteShipExplosionCount ?? 0) >= (before.remoteShipExplosionCount ?? 0) + 1,
    explosionAtBot: Number.isFinite(explosionDistance) && explosionDistance <= EXPLOSION_DISTANCE_LIMIT,
  };
  return { ok: Object.values(checks).every(Boolean), checks,
    explosion, explosionDistance: explosionDistance == null ? null : Number(explosionDistance.toFixed(1)),
    selfWins: metrics.selfWins, notification: metrics.lastCombatKillNotification ?? null };
}

// The browser's drawn sprite for a damage event, if it presented one.
export function drawnSpriteForHit(presentation, hit) {
  const entry = presentation.findLast((candidate) =>
    candidate?.damage?.projectileId === hit.projectileId &&
    candidate?.damage?.victimId === hit.victimId &&
    candidate?.damage?.victimLifeSeq === hit.victimLifeSeq);
  const sprite = entry?.sprite;
  return sprite?.drawn === true && sprite.suppression === "none" &&
    Number.isFinite(sprite.authoritativeX) && Number.isFinite(sprite.authoritativeY) ? sprite : null;
}
