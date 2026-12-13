// Pure summaries for the motion measurement lane. They turn the browser's
// metrics trace into numbers; nothing here passes or fails a run.

import { observedActorSourceTick, remoteActorMotionSmoothnessEvidence } from "../e2e/bot_combat_evidence.mjs";

export function quantile(sorted, q) {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index];
}

const round = (value, places = 1) => value == null ? null : Number(value.toFixed(places));

// Frame cadence from the trace's monotonic clock: one entry per published frame.
export function frameCadence(frames, { stallMs = 50 } = {}) {
  const times = frames.map((frame) => frame.monotonicMs).filter(Number.isFinite);
  const gaps = times.slice(1).map((at, index) => at - times[index]).filter((gap) => gap >= 0);
  const sorted = [...gaps].sort((a, b) => a - b);
  const spanMs = times.length > 1 ? times.at(-1) - times[0] : 0;
  return {
    frames: times.length,
    spanMs: round(spanMs, 0),
    fps: spanMs > 0 ? round((times.length - 1) / (spanMs / 1000)) : null,
    gapMedianMs: round(quantile(sorted, 0.5)),
    gapP95Ms: round(quantile(sorted, 0.95)),
    gapP99Ms: round(quantile(sorted, 0.99)),
    gapMaxMs: round(sorted.at(-1) ?? null),
    stallsOver: { thresholdMs: stallMs, count: gaps.filter((gap) => gap > stallMs).length },
  };
}

// Per-frame samples of one bot, in the shape the old lane's smoothness
// evidence reads.
export function botSamples(frames, botId) {
  const samples = [];
  for (const frame of frames) {
    const player = (frame.remotePlayers || []).find((candidate) => candidate.id === botId);
    if (!player) continue;
    const presentation = (frame.remoteActorPresentation || []).find((candidate) => candidate.id === botId);
    samples.push({
      at: frame.monotonicMs ?? frame.at,
      lifeSeq: player.lifeSeq,
      snapCount: presentation?.snapCount,
      initialCount: presentation?.initialCount,
      lastSnapReason: presentation?.lastSnapReason,
      x: player.positionX, y: player.positionY,
      positionX: player.positionX, positionY: player.positionY,
      positionTick: observedActorSourceTick(player.lastServerPositionTick, frame.combatViewTimeline),
      positionSnapshotId: presentation?.lastSeenSnapshotId,
      displayX: player.displayX, displayY: player.displayY,
      velocityX: player.velocityX, velocityY: player.velocityY,
      combatViewTimeline: frame.combatViewTimeline || null,
    });
  }
  return samples;
}

// How the drawn bot moved against its known route speed. Turnarounds are
// left out: within `turnMargin` of either end the bot is reversing.
export function routeMotion(samples, route, { turnMargin = 24 } = {}) {
  const finite = samples.filter((sample) => [sample.at, sample.displayX, sample.displayY].every(Number.isFinite));
  const speeds = [];
  const lineErrors = [];
  let maxDisplayStep = 0;
  for (let index = 1; index < finite.length; index += 1) {
    const previous = finite[index - 1];
    const current = finite[index];
    if (current.lifeSeq !== previous.lifeSeq) continue;
    const dt = (current.at - previous.at) / 1000;
    const step = Math.hypot(current.displayX - previous.displayX, current.displayY - previous.displayY);
    maxDisplayStep = Math.max(maxDisplayStep, step);
    lineErrors.push(Math.abs(current.displayY - route.y));
    const nearEnd = [previous, current].some((sample) =>
      Math.abs(Math.abs(sample.displayX - route.x) - route.halfLength) < turnMargin);
    if (dt > 0 && !nearEnd && Math.abs(current.displayY - route.y) < 2) speeds.push(step / dt);
  }
  const sortedSpeeds = [...speeds].sort((a, b) => a - b);
  const sortedErrors = [...lineErrors].sort((a, b) => a - b);
  const meanSpeed = speeds.length ? speeds.reduce((sum, speed) => sum + speed, 0) / speeds.length : null;
  return {
    samples: finite.length,
    routeSpeed: route.speed,
    drawnSpeedMean: round(meanSpeed),
    drawnSpeedP05: round(quantile(sortedSpeeds, 0.05)),
    drawnSpeedP95: round(quantile(sortedSpeeds, 0.95)),
    speedFrames: speeds.length,
    lineErrorP95: round(quantile(sortedErrors, 0.95)),
    maxDisplayStep: round(maxDisplayStep),
  };
}

// The old lane's jump, hold and snap findings, reported as counts.
export function smoothnessCounts(samples) {
  const evidence = remoteActorMotionSmoothnessEvidence(samples, { rejectRenderFrameGaps: false });
  return {
    wouldPassOldCheck: evidence.ok,
    excessiveJumps: evidence.excessiveJumps.length,
    materialHolds: evidence.materialHolds.length,
    presentationSnaps: evidence.presentationSnaps.length,
    renderFrameGaps: evidence.renderFrameGaps.length,
    maximumDisplayStep: round(evidence.maximumDisplayStep),
    findings: {
      excessiveJumps: evidence.excessiveJumps.slice(0, 5),
      materialHolds: evidence.materialHolds.slice(0, 5),
      presentationSnaps: evidence.presentationSnaps.slice(0, 5),
    },
  };
}
