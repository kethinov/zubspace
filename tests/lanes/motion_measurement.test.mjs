import test from "node:test";
import assert from "node:assert/strict";
import { botSamples, frameCadence, quantile, routeMotion } from "./motion_measurement.mjs";

const route = { x: 8200, y: 8500, halfLength: 160, speed: 160 };

test("quantiles pick the nearest-rank value", () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2);
  assert.equal(quantile([1, 2, 3, 4], 0.95), 4);
});

test("cadence reports fps, gap quantiles and stalls", () => {
  const frames = Array.from({ length: 61 }, (_, i) => ({ monotonicMs: i * 1000 / 60 }));
  frames.push({ monotonicMs: 1000 + 120 });
  const cadence = frameCadence(frames);
  assert.equal(cadence.frames, 62);
  assert.equal(cadence.gapMaxMs, 120);
  assert.equal(cadence.stallsOver.count, 1);
  assert.equal(cadence.gapMedianMs, 16.7);
});

function routeFrames(count, speedPxPerSecond) {
  return Array.from({ length: count }, (_, i) => {
    const x = route.x - 100 + speedPxPerSecond * i / 60;
    return { monotonicMs: i * 1000 / 60, remotePlayers: [{ id: 0x300, lifeSeq: 1, positionX: x, positionY: route.y,
      displayX: x, displayY: route.y, velocityX: speedPxPerSecond, velocityY: 0 }] };
  });
}

test("route motion measures the drawn speed away from the turnarounds", () => {
  const samples = botSamples(routeFrames(60, 160), 0x300);
  assert.equal(samples.length, 60);
  const motion = routeMotion(samples, route);
  assert.equal(motion.drawnSpeedMean, 160);
  assert.equal(motion.lineErrorP95, 0);
  assert.ok(motion.speedFrames > 50);
});

test("frames near either end and across lives are left out", () => {
  const frames = routeFrames(10, 160).map((frame) => ({ ...frame,
    remotePlayers: frame.remotePlayers.map((p) => ({ ...p, displayX: route.x + route.halfLength - 5 })) }));
  assert.equal(routeMotion(botSamples(frames, 0x300), route).speedFrames, 0);
  const twoLives = routeFrames(4, 160);
  twoLives[2].remotePlayers[0].lifeSeq = 2;
  twoLives[3].remotePlayers[0].lifeSeq = 2;
  assert.equal(routeMotion(botSamples(twoLives, 0x300), route).speedFrames, 2);
});
