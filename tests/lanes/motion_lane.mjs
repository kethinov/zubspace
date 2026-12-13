// Motion measurement lane.
//
// Reports, never judges: how smoothly the browser draws one scripted-route
// bot over a fixed window, and the page's own frame cadence. Timing on a
// shared desktop is not a correctness signal, so this lane fails only when it
// cannot measure (no bot, too few frames). Compare its numbers only between
// runs on the same rig, which result.json records.

import "./browser_env.mjs"; // first: the Firefox helpers read GECKODRIVER_BIN when they load
import os from "node:os";
import { runLane, sleep, waitForBotsOnRoute, SERVER_BOT_ID_BASE } from "./lane_harness.mjs";
import { botSamples, frameCadence, routeMotion, smoothnessCounts } from "./motion_measurement.mjs";

const WINDOW_MS = Number(process.env.ZUBSPACE_LANE_MOTION_WINDOW_MS || 8_000);
// The browser keeps its last 1200 trace frames, about 20 s at 60 fps.
if (!(WINDOW_MS >= 2_000 && WINDOW_MS <= 15_000)) {
  throw new Error("ZUBSPACE_LANE_MOTION_WINDOW_MS must be between 2000 and 15000");
}

async function rig(actor) {
  const page = await actor.evaluate(`(() => {
    let renderer = null;
    try {
      const gl = document.createElement("canvas").getContext("webgl");
      const info = gl && gl.getExtension("WEBGL_debug_renderer_info");
      renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER) ?? null;
    } catch {}
    return { renderer, userAgent: navigator.userAgent, devicePixelRatio, width: innerWidth, height: innerHeight };
  })()`);
  return {
    mode: process.env.ZUBSPACE_E2E_HEADLESS === "0" ? "headed" : "headless",
    display: process.env.DISPLAY ?? null,
    // Free-form name of the rig, e.g. "xvfb" or "desktop"; set by the caller.
    label: process.env.ZUBSPACE_LANE_RIG ?? null,
    cpus: os.cpus().length,
    loadBefore: os.loadavg()[0],
    ...page,
  };
}

await runLane({ name: "motion" }, async (lane) => {
  const { actor, route } = lane;
  const botId = SERVER_BOT_ID_BASE;
  const details = {};
  lane.details = details;
  details.rig = await rig(actor);
  await waitForBotsOnRoute(lane, 1);

  const startedAt = await actor.evaluate("performance.now()");
  await sleep(WINDOW_MS);
  const frames = (await actor.evaluate("window.__zubspaceMetricsTrace || []"))
    .filter((frame) => frame.monotonicMs >= startedAt);
  details.rig.loadAfter = os.loadavg()[0];

  details.cadence = frameCadence(frames);
  const samples = botSamples(frames, botId);
  details.motion = routeMotion(samples, route);
  details.smoothness = smoothnessCounts(samples);
  details.presence = { frames: frames.length, botFrames: samples.length,
    ratio: frames.length ? Number((samples.length / frames.length).toFixed(3)) : 0 };

  const minimumFrames = Math.floor(WINDOW_MS / 1000) * 10;
  if (frames.length < minimumFrames || samples.length < minimumFrames) {
    throw new Error(`too few frames to measure: ${JSON.stringify(details.presence)} (need ${minimumFrames})`);
  }
  return {
    details,
    summary: { mode: details.rig.mode, fps: details.cadence.fps, gapP95Ms: details.cadence.gapP95Ms,
      gapMaxMs: details.cadence.gapMaxMs, stalls: details.cadence.stallsOver.count,
      drawnSpeed: details.motion.drawnSpeedMean, routeSpeed: route.speed,
      jumps: details.smoothness.excessiveJumps, holds: details.smoothness.materialHolds,
      snaps: details.smoothness.presentationSnaps, presence: details.presence.ratio },
  };
});
