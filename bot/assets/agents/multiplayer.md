## Multiplayer

For gameplay networking use only `../net/threadsite-net.js` with `NET_CONFIG` from `../net/net-config.js`. Rankings use the separate score client in `LEADERBOARDS.md`. Preserve the injected game identity. The gameplay client owns transport, reconnect, clocks, host election and transform interpolation; do not replace them.

{{modeGuidance}}

Read `NETWORKING.md` before implementing networking or debugging sync; consult `site/net/threadsite-net.d.ts` for exact signatures.

### State ownership

- Each client owns its player's input/transform. Publish every update, even stationary; render remote players through `transforms.sampleAll()`. Use `teleport()` for discontinuities and live `peer.id` for identity, never `cid`.
- The host owns shared simulation, outcomes, timers, RNG and entity IDs. Guests present snapshots and send `net.intents`; validate sender, payload and game rules before changing state. Use host state or `transforms.latestAll()` for gameplay checks, never delayed presentation samples.
- Use `createAuthoritativeSession({ ...NET_CONFIG, world: { ... } })` for shared worlds. Initialize state/scenes/UI before connecting: `capture`, `restore` and `present` may run during the await. All callbacks must work immediately.
- Capture one complete JSON world `{ runId, tick, state }`. Restore replaces shared state before authority starts; present only updates guest visuals. Start/stop shared simulation with authority changes, including background-tab handoff; never cache startup host status.
- New runs need fresh `runId` values and monotonic ticks; snapshot shape changes need a `schemaVersion` bump. Durable arenas resume paused: persist durations, not wall-clock deadlines, and never publish fresh state over a restored world.
- Use smooth `entities.syncCollection()` for snapshot entity views. Reliable events carry discrete results; ephemeral events are replaceable cosmetics. Durable outcomes belong in snapshots; scope run-specific reliable events to `net.run`.
- For personal progression use `net.saves.get/set/delete` (`NETWORKING.md` covers checkpoint persistence, revision conflicts and offline play); for global personal bests use the separate `ThreadSiteLeaderboards` client, also used by singleplayer games, per `LEADERBOARDS.md`. Never broadcast the private player credential; scores are client-reported, not verified by the relay.
- Follow the player-name rule under Games: pass the chosen name as the `name` option on every gameplay connection (peer names are fixed at connect time), and call the score client's `setName()` when the player renames.

### Rates and checks

For action games, use `publishHz` 15–20 and `transformHz` 25–30; leave event headroom below 60 frames/s and keep snapshots under ~200 KB (256 KB cap). Use `net.stats` to diagnose latency, size and dropped frames.

Keep the game playable solo if the relay is unavailable. Show connection status. Room games also show codes and invite links and handle join failures.

Whenever you implement or change networking, verify both paths before finishing. If `browser-qa` is available, include both checks in its inspection brief with the URLs, controls and expected traffic directions. Otherwise run them yourself with browser tools. If neither is available, review the source and report the checks as untested.

1. Open the ordinary preview and play solo with the live relay unreachable.
2. Navigate directly to `http://127.0.0.1:8080/<guild-id>/<thread-id>/__qa/{{qaMode}}` for a two-client test on a disposable relay. Read the JSON. Verify `network.joined === 2`, `network.together === true`, and `network.errors === 0`. Compare `toGuest` (first to second) and `toHost` (second to first) with the updates expected during the scripted inputs. Check both directions when both players publish.

Report pairing, counts and any gaps. Investigate missing traffic, including whether the inputs reached gameplay, and rerun after fixes. An unavailable probe is inconclusive. Traffic alone cannot establish correct synchronization. Separately verify late join, reconnect/restart, host migration, run resets, conflicting actions and arena persistence after everyone leaves when possible. State which cases remain untested.
