import test from "node:test";
import assert from "node:assert/strict";
import { projectileCrossing, weaponShotWait, routeEnv, secondsToReach, turnKey } from "./route_aim.mjs";

const route = { x: 8200, y: 8500, halfLength: 160, speed: 160 };

test("the route is passed to the server as pixels", () => {
  assert.equal(routeEnv(route), "8200,8500,160,160");
});

test("time to reach follows the shuttle and turns back at each end", () => {
  assert.equal(secondsToReach(route, 8200, 160, 8280), 0.5);
  // Eastbound past the target: on to the east end (160 px), back 80 px.
  assert.equal(secondsToReach(route, 8200, 160, 8120), (160 + 240) / 160);
  assert.equal(secondsToReach(route, 8200, -160, 8120), 0.5);
  assert.equal(secondsToReach(route, 8200, -160, 8280), (160 + 240) / 160);
  assert.equal(secondsToReach(route, 8200, 160, 9000), null);
});

test("a bomb fired due south crosses the route straight below the pilot", () => {
  const crossing = projectileCrossing({ pilotX: 8200, pilotY: 8200, heading: 20, projectileSpeed: 200, routeY: 8500 });
  assert.ok(Math.abs(crossing.x - 8200) < 1e-6);
  assert.ok(Math.abs(crossing.seconds - 1.5) < 1e-9);
});

test("one heading step either side of south moves the crossing about 48 px", () => {
  const east = projectileCrossing({ pilotX: 8200, pilotY: 8200, heading: 19, projectileSpeed: 200, routeY: 8500 });
  const west = projectileCrossing({ pilotX: 8200, pilotY: 8200, heading: 21, projectileSpeed: 200, routeY: 8500 });
  assert.ok(east.x > 8240 && east.x < 8255, `${east.x}`);
  assert.ok(west.x < 8160 && west.x > 8145, `${west.x}`);
  // Two shots one each side therefore cross well over 64 px apart.
  assert.ok(east.x - west.x > 64);
});

test("a bomb carries the pilot's drift", () => {
  const still = projectileCrossing({ pilotX: 8200, pilotY: 8200, heading: 20, projectileSpeed: 200, routeY: 8500 });
  const drifting = projectileCrossing({ pilotX: 8200, pilotY: 8200, pilotVelocityX: 10, pilotVelocityY: -20,
    heading: 20, projectileSpeed: 200, routeY: 8500 });
  assert.ok(Math.abs(drifting.seconds - 300 / 180) < 1e-9);
  assert.ok(Math.abs(drifting.x - (8200 + 10 * 300 / 180)) < 1e-9);
  assert.ok(drifting.seconds > still.seconds);
});

test("a heading that faces away from the route never crosses it", () => {
  assert.equal(projectileCrossing({ pilotX: 8200, pilotY: 8200, heading: 0, projectileSpeed: 200, routeY: 8500 }), null);
  assert.equal(projectileCrossing({ pilotX: 8200, pilotY: 8200, heading: 10, projectileSpeed: 200, routeY: 8500 }), null);
});

test("the shot waits until the bomb and the bot meet at the crossing", () => {
  const shot = weaponShotWait({ route, pilot: { x: 8200, y: 8200 }, heading: 20, projectileSpeed: 200,
    bot: { x: 7960 + 80, velocityX: 160 }, latencySeconds: 0.1 });
  // The bot needs 1.0 s to reach 8200; the bomb needs 1.5 s.
  assert.ok(Math.abs(shot.wait - (1.0 - 1.5 - 0.1)) < 1e-9);
  const later = weaponShotWait({ route, pilot: { x: 8200, y: 8200 }, heading: 20, projectileSpeed: 200,
    bot: { x: 8300, velocityX: -160 }, latencySeconds: 0.1 });
  assert.ok(Math.abs(later.wait - (100 / 160 - 1.6)) < 1e-9);
});

test("a crossing near a route end is skipped, where the bot is turning", () => {
  const shot = weaponShotWait({ route, pilot: { x: 8350, y: 8200 }, heading: 20, projectileSpeed: 200,
    bot: { x: 8200, velocityX: 160 }, latencySeconds: 0.1 });
  assert.equal(shot, null);
});

test("turning takes the shorter way round", () => {
  assert.equal(turnKey(20, 20), null);
  assert.equal(turnKey(18, 20), "ArrowRight");
  assert.equal(turnKey(22, 20), "ArrowLeft");
  assert.equal(turnKey(39, 1), "ArrowRight");
  assert.equal(turnKey(1, 39), "ArrowLeft");
});
