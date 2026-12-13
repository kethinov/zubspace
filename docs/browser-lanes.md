# Browser lanes

The browser lanes under `tests/lanes/` check that the browser client presents
what the server decides. Each lane makes one claim, runs in under a minute and
aims at a scripted bot, so a failure points to one thing.

The lanes keep what makes browser tests worth having:

- genuine keyboard input through Chrome DevTools;
- the real WebRTC game server deciding every hit, kill and respawn;
- the real WASM client drawing the result.

They differ from the older bot lanes (`make test-e2e-bots` and its
relatives, which remain) in one way: the lanes control the target, not the
pilot. The old lanes fly a ship with a path planner against an autonomous
bot, so the outcome depends on how each fight plays out.

## The scripted-route bot

`ZUBSPACE_SERVER_TEST_BOT_ROUTE=x,y,half_length,speed` (pixels; debug server
builds only) makes every configured bot shuttle along the horizontal line
from `(x - half_length, y)` to `(x + half_length, y)` at a fixed speed. A
fresh life flies straight to the eastern end and joins the shuttle. The bot
faces its direction of travel, never fires and never collects prizes.
Damage, recharge, death, respawn, snapshots and the combat timeline are
ordinary. Release servers ignore the variable.

With `ZUBSPACE_SERVER_TEST_BOT_FIRE_TICKS=n` as well, the bot runs in turret
mode. Instead of shuttling, it slides along its line to the point directly
across from the nearest live human outside safety, stops there, faces the
human on a protocol heading and fires its ordinary guns at most once every
`n` ticks. Fire delay, energy cost and damage are ordinary.

Every bot respawns on the ring the server always uses (about 320 px around
the zone's spawn point) and logs `server bot respawned` with its position at
debug level.

## Lanes

| Target | Claim |
| --- | --- |
| `make test-lane-bomb` | Genuine bomb-key shots hit a moving bot twice at least 64 px apart and then kill it. For each counted hit, the server's collision witness matches where the browser drew the bot. |
| `make test-lane-bullet` | Genuine bullets hit a moving bot. The browser shows the energy drop, then the kill: the dead life removed, a win added, a kill message naming the pilot, and the explosion within 32 px of where it drew the bot. A bullet then hits the next life and the browser draws that hit. |
| `make test-lane-respawn` | After a kill, the browser lists the bot's next life no earlier than the server's respawn delay and at most 150 ticks after it, near where the server placed it, and draws its ship. |
| `make test-lane-counterfire` | A turret-mode bot's ordinary gunfire damages and kills the pilot. The browser draws the bot's bullets, records each hit with the server's damage identity, shows the death and brings the pilot back under a newer life. |
| `make test-lane-roster` | With two bots, the browser lists every bot in snapshots, on radar and in the Space-toggled player list, keeps the list complete with the pilot's win after a bot dies and respawns, and on disconnect passes the DataChannel delivery and security audits while the server retires the player. |

`make test-lanes` runs them all in that order and stops at the first failure.

Every lane also runs with a Firefox pilot: `make test-lane-<name>-firefox`
(for example `make test-lane-bomb-firefox`), or `make test-lanes-firefox` for
all five. The lane code is the same; `ZUBSPACE_LANE_BROWSER=firefox` selects
the browser, and the harness drives Firefox through geckodriver with genuine
WebDriver key actions. Firefox runs headless unless
`ZUBSPACE_FIREFOX_HEADLESS=0`. Like `scripts/nix-shell-or-host`, the harness
uses this checkout's `local/bin/geckodriver` when `GECKODRIVER_BIN` is unset,
because a snap geckodriver cannot drive a deb Firefox. Each lane imports
`tests/lanes/browser_env.mjs` first so that choice is made before the Firefox
helpers load. The harness starts its Firefox session with
`webgl.force-enabled`: under Xvfb, Firefox's GPU blocklist rejects the
software renderer, so a headed pilot would otherwise get no WebGL and the
game would never start.

The kill, respawn, counterfire and roster rules are the old bot lane's, unchanged.
The respawn lane checks the bot's first position against the server's own
respawn log, allowing for the distance the bot can fly before the browser
first lists it. Because every life spawns near the pilot, the old lane's
out-of-range respawn exemption never applies.

### Shared setup

Every lane runs Chaos with the central spawn fixture
([test spawn regions](test-spawn-regions.md)), the maximum spawn loadout and
scripted-route bots on a 320 px route 300 px south of the spawn point at
160 px/s. The pilot never thrusts. To shoot, it turns with the arrow keys to
one of three headings around due south. It then presses the fire key when the
projectile and the bot will reach the route line together, allowing for the
pilot's slight drift from recoil. It brakes with genuine reverse thrust when
that drift passes 4 px/s. Bullets go in short bursts centred on the crossing.
Projectile speeds come from the zone's own settings.

### Bomb lane

The pilot fires bombs with Tab.

A hit counts when:

- the server witnessed it against this browser's presented history, with an
  authority error of at most 12 px;
- the browser drew the bot for that hit, within 32 px (authoritative) and
  48 px (rendered) of the server's collision anchor, from a snapshot at most
  12 ticks old.

The lane passes when one bot life has two counted hits at least 64 px apart
and the pilot's bomb then kills that life. These are the old bot lane's
moving-bomb rules, unchanged.

Each lane writes `result.json` (shots, verdict, source provenance) and the
server log to `ZUBSPACE_LANE_ARTIFACT_DIR`, or to a temporary directory, and
prints a one-line summary. `ZUBSPACE_LANE_TIMEOUT_MS` (default 120000) bounds
the run. Chrome runs headless unless `ZUBSPACE_E2E_HEADLESS=0`. A lane that
fails while starting stops everything it had started. If another process
takes the game server's port between choosing it and binding it, the harness
retries on a fresh port (up to three tries).

`scripts/lane_acceptance.sh` (`make test-lane-acceptance`, list with
`make test-lane-acceptance-list`) runs the five lanes in Chrome and then in
Firefox as an acceptance run, with the same rules as
`scripts/focused_acceptance.sh`: it refuses a dirty tree, pins the head,
keeps a log per lane and writes `result.json` (`kind: lane-acceptance`). Its evidence goes to
`ZUBSPACE_LANE_ACCEPTANCE_DIR` or a timestamped directory under `/tmp`.

## Motion measurement

`make test-lane-motion` reports how smoothly the browser draws one route bot
over an 8-second window (`ZUBSPACE_LANE_MOTION_WINDOW_MS`, 2000-15000) and
the page's own frame cadence. It runs headed under Xvfb. Its `result.json`
records:

- the rig: headless or headed, display, `ZUBSPACE_LANE_RIG` label, WebGL
  renderer, CPU count and load before and after;
- cadence: frames, fps, median, p95, p99 and largest frame gap, and the
  number of gaps over 50 ms;
- motion: the drawn speed against the route speed away from the turnarounds,
  how far the drawn bot strays from its line, and the largest drawn step;
- smoothness: counts of the old lane's jump, hold and snap findings, and
  whether the window would have passed the old lane's check;
- presence: the share of frames that include the bot.

It never fails on these numbers, only when it can't measure (no bot, or
fewer than 10 frames a second). Compare results only within one rig.

## Dogfight soak

`make test-lanes-soak` runs the old autonomous bot lane, with exactly the
setup `make test-e2e-bots` uses, `ZUBSPACE_LANE_SOAK_RUNS` times (default
20) under Xvfb. It records each run's log and writes `soak.json` with the
pass rate and a count per failure type, which is the first error line with
its numbers and evidence removed. Failed runs don't fail the soak. Each run
is stopped after `ZUBSPACE_LANE_SOAK_RUN_TIMEOUT_MS` (default 15 minutes).
The old lane fails a run whose source tree changes while it runs, so leave
the checkout alone during a soak.

This is where bot AI regressions show up. Before a release, run it with
`ZUBSPACE_LANE_SOAK_BASELINE` set to the last release's `soak.json`; the
result then includes the change in pass rate, and a clear drop needs an
explanation before shipping.
