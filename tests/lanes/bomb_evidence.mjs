// What the bomb lane must prove, as pure functions over its evidence:
//
// - the server's damage events (`server bot damage applied`),
// - the server's collision witnesses (`server_collision_witness`),
// - the browser's damage presentation trace.
//
// The matching rules are the old bot lane's moving-bomb checks
// (tests/e2e/bot_authority.mjs), unchanged: every counted hit was judged by
// the server against what this browser showed, and the browser drew the bot
// where the server says it was hit.

export const BOMB_WEAPON_TYPES = new Set([3, 4]);
export const MIN_ANCHOR_TRAVEL = 64;
export const MAX_AUTHORITY_ERROR = 12;
export const MAX_SPRITE_AUTHORITATIVE_ERROR = 32;
export const MAX_SPRITE_RENDERED_ERROR = 48;
export const MAX_SNAPSHOT_AGE_TICKS = 12;

function witnessResolved(witness) {
  const geometry = witness.presentation_geometry;
  return witness.history_source === "observer_presentation" &&
    typeof geometry?.status === "string" &&
    geometry.status.startsWith("resolved_") &&
    witness.requested_target_tick === geometry.render_tick &&
    witness.selected_target_tick === geometry.render_tick &&
    witness.collision_anchor_x === geometry.target_x &&
    witness.collision_anchor_y === geometry.target_y &&
    Number.isFinite(geometry.authority_error) &&
    geometry.authority_error <= MAX_AUTHORITY_ERROR &&
    Number.isFinite(witness.collision_anchor_x) &&
    Number.isFinite(witness.collision_anchor_y) &&
    witness.collision_anchor_x === witness.damage_anchor_x &&
    witness.collision_anchor_y === witness.damage_anchor_y;
}

function spriteDrawn(browser) {
  const sprite = browser.sprite;
  return sprite?.drawn === true &&
    sprite?.suppression === "none" &&
    ["authoritativeX", "authoritativeY", "renderedX", "renderedY"]
      .every((key) => Number.isFinite(sprite?.[key]));
}

// How far the drawn bot was from where the server says it was hit.
export function presentationError({ browser, server: witness }) {
  const sprite = browser.sprite;
  return {
    authoritative: Math.hypot(sprite.authoritativeX - witness.collision_anchor_x,
      sprite.authoritativeY - witness.collision_anchor_y),
    rendered: Math.hypot(sprite.renderedX - witness.collision_anchor_x,
      sprite.renderedY - witness.collision_anchor_y),
    snapshotAgeTicks: Math.abs(witness.collision_tick - sprite.lastServerPositionTick),
  };
}

export function presentationBounded(error) {
  return error.authoritative <= MAX_SPRITE_AUTHORITATIVE_ERROR &&
    error.rendered <= MAX_SPRITE_RENDERED_ERROR &&
    error.snapshotAgeTicks <= MAX_SNAPSHOT_AGE_TICKS;
}

// The pilot's bomb hits that the server witnessed and the browser drew.
export function correlateBombHits({ damage, witnesses, presentation, playerId }) {
  return damage
    .filter((hit) => hit.shooterId === playerId && BOMB_WEAPON_TYPES.has(hit.weapon & 0x1f))
    .map((hit) => {
      const browser = presentation.findLast((entry) =>
        entry?.damage?.projectileId === hit.projectileId &&
        entry?.damage?.victimId === hit.victimId &&
        entry?.damage?.victimLifeSeq === hit.victimLifeSeq);
      const server = witnesses.find((witness) =>
        witness.projectile_id === hit.projectileId &&
        witness.target_id === hit.victimId &&
        witness.target_life_seq === hit.victimLifeSeq);
      return browser && server ? { hit, browser, server } : null;
    })
    .filter((entry) => entry && witnessResolved(entry.server) && spriteDrawn(entry.browser))
    .map((entry) => ({ ...entry, error: presentationError(entry) }));
}

// The lane's verdict. It passes when one bot life took two correlated bomb
// hits at least 64 px apart, both drawn within bounds, and was then killed by
// the pilot's bomb. `damage` is every damage event since the lane began.
export function bombLaneVerdict({ damage, witnesses, presentation, playerId }) {
  const correlated = correlateBombHits({ damage, witnesses, presentation, playerId })
    .filter((entry) => presentationBounded(entry.error));
  const lives = new Map();
  for (const entry of correlated) {
    const key = `${entry.hit.victimId}:${entry.hit.victimLifeSeq}`;
    if (!lives.has(key)) lives.set(key, []);
    lives.get(key).push(entry);
  }
  let best = null;
  for (const [key, entries] of lives) {
    let pair = null;
    for (let left = 0; left < entries.length; left += 1) {
      for (let right = left + 1; right < entries.length; right += 1) {
        const travel = Math.hypot(
          entries[right].server.collision_anchor_x - entries[left].server.collision_anchor_x,
          entries[right].server.collision_anchor_y - entries[left].server.collision_anchor_y);
        if (!pair || travel > pair.travel) pair = { travel, first: entries[left], second: entries[right] };
      }
    }
    const [victimId, victimLifeSeq] = key.split(":").map(Number);
    const terminal = damage.find((event) => event.victimId === victimId &&
      event.victimLifeSeq === victimLifeSeq && event.lethal === true && event.energyAfter === 0);
    const bombKill = terminal != null && terminal.shooterId === playerId &&
      BOMB_WEAPON_TYPES.has(terminal.weapon & 0x1f);
    const life = { victimId, victimLifeSeq, hits: entries.length, pair, terminal: terminal ?? null, bombKill };
    if (pair && pair.travel >= MIN_ANCHOR_TRAVEL && bombKill) return { ok: true, life };
    if (!best || entries.length > best.hits) best = life;
  }
  return { ok: false, life: best, correlated: correlated.length };
}
