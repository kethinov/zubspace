// Aiming against a scripted-route bot (ZUBSPACE_SERVER_TEST_BOT_ROUTE).
//
// The bot shuttles along y = route.y between route.x - halfLength and
// route.x + halfLength at route.speed. The pilot never moves: it turns to a
// heading and fires a bomb so that the bomb crosses the route line when the
// bot gets there. Everything here is plain geometry, so it is unit-tested.

// Protocol headings: 40 steps, 0 faces north, clockwise.
export const PROTOCOL_DIRECTIONS = 40;

// The route as the server is told it: "x,y,halfLength,speed" in pixels.
export function routeEnv(route) {
  return `${route.x},${route.y},${route.halfLength},${route.speed}`;
}

export function routeBounds(route) {
  return { west: route.x - route.halfLength, east: route.x + route.halfLength };
}

// Seconds until a bot at `x` moving with `velocityX` reaches `targetX`,
// following the shuttle and turning back at each end.
export function secondsToReach(route, x, velocityX, targetX) {
  const { west, east } = routeBounds(route);
  if (targetX < west || targetX > east) return null;
  const clampedX = Math.min(east, Math.max(west, x));
  const eastbound = velocityX >= 0;
  let distance;
  if (eastbound) {
    distance = targetX >= clampedX ? targetX - clampedX : (east - clampedX) + (east - targetX);
  } else {
    distance = targetX <= clampedX ? clampedX - targetX : (clampedX - west) + (targetX - west);
  }
  return distance / route.speed;
}

// Where a bomb or bullet fired from the pilot at `heading` crosses the route
// line, and how long it takes to get there. A projectile inherits the ship's
// velocity; the pilot never thrusts, but each shot's recoil leaves it
// drifting slightly. Null if the projectile never crosses the line.
export function projectileCrossing({ pilotX, pilotY, pilotVelocityX = 0, pilotVelocityY = 0, heading, projectileSpeed, routeY }) {
  const angle = (heading / PROTOCOL_DIRECTIONS) * 2 * Math.PI;
  const velocityX = Math.sin(angle) * projectileSpeed + pilotVelocityX;
  const velocityY = -Math.cos(angle) * projectileSpeed + pilotVelocityY;
  const dy = routeY - pilotY;
  if (velocityY === 0 || Math.sign(velocityY) !== Math.sign(dy)) return null;
  const seconds = dy / velocityY;
  return { x: pilotX + velocityX * seconds, seconds };
}

// How long to wait before pressing the fire key so the projectile and the
// bot reach the crossing together. `latencySeconds` covers the key press
// reaching the server. Null when this heading can't meet the bot on its
// route; a negative wait means this pass has been missed.
export function weaponShotWait({ route, pilot, bot, heading, projectileSpeed, latencySeconds, endMargin = 16 }) {
  const crossing = projectileCrossing({ pilotX: pilot.x, pilotY: pilot.y, pilotVelocityX: pilot.velocityX ?? 0,
    pilotVelocityY: pilot.velocityY ?? 0, heading, projectileSpeed, routeY: route.y });
  if (!crossing) return null;
  const { west, east } = routeBounds(route);
  if (crossing.x < west + endMargin || crossing.x > east - endMargin) return null;
  const botSeconds = secondsToReach(route, bot.x, bot.velocityX, crossing.x);
  if (botSeconds == null) return null;
  return { crossingX: crossing.x, wait: botSeconds - crossing.seconds - latencySeconds,
    flightSeconds: crossing.seconds };
}

// The turn keys that move `current` toward `target` by the shorter way.
export function turnKey(current, target) {
  const delta = ((target - current) % PROTOCOL_DIRECTIONS + PROTOCOL_DIRECTIONS) % PROTOCOL_DIRECTIONS;
  if (delta === 0) return null;
  return delta <= PROTOCOL_DIRECTIONS / 2 ? "ArrowRight" : "ArrowLeft";
}
