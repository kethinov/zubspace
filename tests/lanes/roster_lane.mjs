// Roster and cleanup lane.
//
// Claim: the browser lists every configured bot in its snapshots, on radar
// and in the Space-toggled player list; the list stays complete, with the
// pilot's win, after a bot dies and respawns; and when the pilot disconnects,
// every DataChannel message was delivered, nothing was rejected as a
// security fault, and the server retires the player.
//
// These are the old bot lane's roster, delivery-audit and cleanup checks.
// Two scripted-route bots share the route; the pilot never thrusts.

import "./browser_env.mjs"; // first: the Firefox helpers read GECKODRIVER_BIN when they load
import { fetchGameStatusResponse } from "../../tools/game_status.mjs";
import { assertDataChannelDeliveryAudit, assertSecurityRejectAudit } from "../e2e/combat_replay.mjs";
import {
  SERVER_BOT_ID_BASE, killWithBullets, runLane, waitForBotsOnRoute, waitUntil,
} from "./lane_harness.mjs";

const BOT_COUNT = 2;
const laneTimeoutMs = Number(process.env.ZUBSPACE_LANE_TIMEOUT_MS || 120_000);

async function rosterMetrics(actor) {
  return actor.evaluate(`(() => {
    const m = window.__zubspaceUiMetrics || {};
    const bots = (ids) => (ids || []).filter((id) => id >= ${SERVER_BOT_ID_BASE}).sort((a, b) => a - b);
    return { scoreboardVisible: m.scoreboardVisible === true, scoreboard: bots(m.scoreboardPlayerIds),
      radar: bots(m.radarPlayerIds), remote: bots((m.remotePlayers || []).map((p) => p.id)),
      snapshot: bots((m.authoritativeSnapshotActors || []).map((a) => a.id)), selfWins: m.selfWins ?? 0 };
  })()`);
}

const includesAll = (list, ids) => ids.every((id) => list.includes(id));

async function playerList(actor, botIds, check, label) {
  let seen = null;
  await actor.press("Space", 60);
  await waitUntil(`${label}: the player list lists every bot`, async () => {
    seen = await rosterMetrics(actor);
    return seen.scoreboardVisible && includesAll(seen.scoreboard, botIds) && check(seen);
  }, 5_000);
  await actor.press("Space", 60);
  await waitUntil(`${label}: the player list closes`, async () =>
    !(await rosterMetrics(actor)).scoreboardVisible, 5_000);
  return seen;
}

await runLane({ name: "roster", botCount: BOT_COUNT }, async (lane) => {
  const { actor, server, serverPort, browser } = lane;
  const details = {};
  lane.details = details;
  const deadline = lane.startedAt + laneTimeoutMs;
  const botIds = Array.from({ length: BOT_COUNT }, (_, index) => SERVER_BOT_ID_BASE + index);

  await waitUntil("every bot is in snapshots, remote players and radar", async () => {
    const seen = await rosterMetrics(actor);
    details.presence = seen;
    return includesAll(seen.snapshot, botIds) && includesAll(seen.remote, botIds) && includesAll(seen.radar, botIds);
  }, 20_000);
  details.listBefore = await playerList(actor, botIds, () => true, "before combat");
  const winsBefore = details.listBefore.selfWins;

  // A bot dies and respawns; the list stays complete and shows the win.
  await waitForBotsOnRoute(lane, BOT_COUNT);
  const shots = [];
  details.shots = shots;
  details.lethal = await killWithBullets(lane, shots, deadline);
  await waitForBotsOnRoute(lane, BOT_COUNT);
  details.listAfter = await playerList(actor, botIds, (seen) => seen.selfWins >= winsBefore + 1,
    "after a bot death and respawn");

  // Disconnect: every DataChannel message was delivered, nothing was
  // rejected as a security fault, and the server retires the player.
  details.deliveryAudit = await assertDataChannelDeliveryAudit({
    server,
    serverPort,
    browserLogs: [browser.logs],
    disconnect: async () => {
      await actor.evaluate("(window.__zubspaceSendDisconnectForTest?.(), true)");
    },
  });
  await waitUntil("the server retires the disconnected player", async () => {
    const response = await fetchGameStatusResponse(`http://127.0.0.1:${serverPort}/v1/status`);
    if (!response.ok) return false;
    const status = await response.json();
    details.statusAfterDisconnect = { clients: status.clients, joinedPlayers: status.joinedPlayers };
    return status.clients === 0 && status.joinedPlayers === 0;
  }, 30_000);
  details.securityAudit = assertSecurityRejectAudit(server);
  return {
    details,
    summary: { bots: botIds.length, winsBefore, winsAfter: details.listAfter.selfWins,
      killedLife: `${details.lethal.victimId}:${details.lethal.victimLifeSeq}` },
  };
});
