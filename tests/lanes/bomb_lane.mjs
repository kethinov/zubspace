// Bomb presentation lane.
//
// Claim: genuine bomb-key shots hit a moving bot twice at least 64 px apart
// and then kill it, and for each counted hit the server's collision witness
// matches where this browser drew the bot.
//
// The bot flies a scripted shuttle (ZUBSPACE_SERVER_TEST_BOT_ROUTE) and never
// fires, so every shot is predictable. The pilot never thrusts: it turns with
// the arrow keys and fires with Tab.

import "./browser_env.mjs"; // first: the Firefox helpers read GECKODRIVER_BIN when they load
import { bombLaneVerdict } from "./bomb_evidence.mjs";
import {
  SOUTH_HEADINGS, aimedShot, botDamage, collisionWitnesses, damagePresentation, runLane, shipSetting, sleep,
  waitForBotsOnRoute,
} from "./lane_harness.mjs";

const laneTimeoutMs = Number(process.env.ZUBSPACE_LANE_TIMEOUT_MS || 120_000);

await runLane({ name: "bomb" }, async (lane) => {
  // Speeds are authored in pixels per ten seconds.
  const bombSpeed = shipSetting(lane.settingsText, "Warbird", "BombSpeed") / 10;
  if (!(lane.ready.bombLevel > 0)) throw new Error(`pilot has no bombs: ${JSON.stringify(lane.ready)}`);
  const shots = [];
  let verdict = null;
  lane.details = { bombSpeed, shots };
  await waitForBotsOnRoute(lane);
  const deadline = lane.startedAt + laneTimeoutMs;
  let lastShotAt = 0;
  while (Date.now() < deadline) {
    verdict = bombLaneVerdict({ damage: botDamage(lane), witnesses: collisionWitnesses(lane),
      presentation: await damagePresentation(lane), playerId: lane.ready.playerId });
    if (verdict.ok) break;
    // Bomb fire delay is 1.5 s.
    if (Date.now() - lastShotAt < 1_600) {
      await sleep(50);
      continue;
    }
    const shot = await aimedShot(lane, { heading: SOUTH_HEADINGS[shots.length % SOUTH_HEADINGS.length],
      key: "Tab", holdMs: 60, projectileSpeed: bombSpeed, latencySeconds: 0.08, minEnergy: 400 });
    if (shot) {
      lastShotAt = Date.now();
      shots.push(shot);
    }
  }
  const life = verdict?.life;
  return {
    failure: verdict?.ok ? null : "no bot life took two drawn bomb hits 64 px apart and a bomb kill in time",
    details: { bombSpeed, shots, verdict },
    summary: { shots: shots.length, life: life ? { lifeSeq: life.victimLifeSeq, hits: life.hits,
      travel: life.pair && Math.round(life.pair.travel), bombKill: life.bombKill } : null },
  };
});
