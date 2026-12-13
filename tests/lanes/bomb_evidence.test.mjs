import test from "node:test";
import assert from "node:assert/strict";
import { bombLaneVerdict, correlateBombHits } from "./bomb_evidence.mjs";

const pilot = 1;
const bot = 0x300;

function hit(projectileId, { lifeSeq = 1, weapon = 4, lethal = false, energyAfter = 900, shooterId = pilot } = {}) {
  return { shooterId, victimId: bot, victimLifeSeq: lifeSeq, weapon, projectileId, lethal, energyAfter };
}

function witness(projectileId, x, y, { lifeSeq = 1, tick = 1000, status = "resolved_exact", authorityError = 2 } = {}) {
  return { projectile_id: projectileId, target_id: bot, target_life_seq: lifeSeq,
    history_source: "observer_presentation", requested_target_tick: tick, selected_target_tick: tick,
    collision_tick: tick, collision_anchor_x: x, collision_anchor_y: y, damage_anchor_x: x, damage_anchor_y: y,
    presentation_geometry: { status, render_tick: tick, target_x: x, target_y: y, authority_error: authorityError } };
}

function drawn(projectileId, x, y, { lifeSeq = 1, tick = 1000, offset = 4 } = {}) {
  return { damage: { projectileId, victimId: bot, victimLifeSeq: lifeSeq },
    sprite: { drawn: true, suppression: "none", authoritativeX: x + offset, authoritativeY: y,
      renderedX: x + offset, renderedY: y, lastServerPositionTick: tick - 3 } };
}

function scenario({ secondX = 8280, lethalWeapon = 4, drawOffset = 4 } = {}) {
  return {
    playerId: pilot,
    damage: [hit(10), hit(11), hit(12, { lethal: true, energyAfter: 0, weapon: lethalWeapon })],
    witnesses: [witness(10, 8200, 8500), witness(11, secondX, 8500, { tick: 1200 }),
      witness(12, 8150, 8500, { tick: 1400 })],
    presentation: [drawn(10, 8200, 8500), drawn(11, secondX, 8500, { tick: 1200, offset: drawOffset }),
      drawn(12, 8150, 8500, { tick: 1400 })],
  };
}

test("two drawn bomb hits 64 px apart and a bomb kill on one life pass", () => {
  const verdict = bombLaneVerdict(scenario());
  assert.equal(verdict.ok, true);
  assert.equal(verdict.life.victimLifeSeq, 1);
  assert.ok(verdict.life.pair.travel >= 64);
});

test("hits too close together don't prove a moving target", () => {
  const verdict = bombLaneVerdict({ ...scenario(), witnesses: scenario().witnesses.map((w) =>
    ({ ...w, collision_anchor_x: 8200, damage_anchor_x: 8200,
      presentation_geometry: { ...w.presentation_geometry, target_x: 8200 } })),
  presentation: scenario().presentation.map((p) => ({ ...p, sprite: { ...p.sprite, authoritativeX: 8204, renderedX: 8204 } })) });
  assert.equal(verdict.ok, false);
});

test("a kill by anything but the pilot's bomb fails", () => {
  assert.equal(bombLaneVerdict(scenario({ lethalWeapon: 1 })).ok, false);
});

test("a bot drawn too far from where it was hit is not counted", () => {
  const verdict = bombLaneVerdict(scenario({ secondX: 8280, drawOffset: 60 }));
  // Hits 10 and 12 are only 50 px apart, so without hit 11 there's no proof.
  assert.equal(verdict.ok, false);
});

test("an unresolved server witness is not counted", () => {
  const base = scenario();
  base.witnesses[1].presentation_geometry.status = "fallback_authority";
  assert.equal(correlateBombHits(base).length, 2);
});

test("hits on different lives are never paired", () => {
  const base = scenario();
  base.damage[1].victimLifeSeq = 2;
  base.witnesses[1].target_life_seq = 2;
  base.presentation[1].damage.victimLifeSeq = 2;
  assert.equal(bombLaneVerdict(base).ok, false);
});
