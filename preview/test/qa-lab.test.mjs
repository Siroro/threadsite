import assert from "node:assert/strict";
import test from "node:test";
import { networkSummary, summarize, wireRelay } from "../qa-lab.mjs";

test("only reciprocal peer discovery on the expected relay mode counts as a connected pair", () => {
  const client = (you, other) => ({
    welcome: { you, mode: "rooms", room: "ABCD", peers: [] },
    socket: { readyState: WebSocket.OPEN }, received: new Map([[other, 4], ["unknown", 60]]),
    joined: new Set(), errors: 0,
  });
  const a = client("a", "b"), b = client("b", "a");
  b.welcome.peers.push({ id: "a" });
  assert.equal(networkSummary([a, b], "rooms").together, false);
  a.joined.add("b");
  assert.equal(networkSummary([a, b], "rooms").toGuest, 4);
  assert.equal(networkSummary([a, b], "arena").together, false);
  b.welcome.room = "EFGH";
  assert.equal(networkSummary([a, b], "rooms").toHost, 0);
  b.socket.readyState = WebSocket.CLOSED;
  assert.equal(networkSummary([a, b], "rooms").joined, 1);
});

test("blocked WebSocket destinations are closed without creating a relay connection", async () => {
  let route;
  const context = { routeWebSocket: (_, handler) => { route = handler; } };
  for (const url of [undefined, "wss://relay.invalid/ws"]) {
    let closed = false;
    const sockets = new Set();
    await wireRelay(context, url, {}, sockets);
    await route({ url: () => "wss://relay.invalid/ws?wrong=1", close: () => { closed = true; } });
    assert.ok(closed);
    assert.equal(sockets.size, 0);
  }
});

test("CPU samples exclude browser work and memory deltas retain decreases across collections", () => {
  const sample = n => ({ time: n, script: n / 4, layout: n / 8, heap: n * 1024, nodes: 10 - n, listeners: 2 * n });
  const root = "http://127.0.0.1:8080/100/200/";
  const frame = (url, hitCount) => ({ callFrame: { url, lineNumber: 15, columnNumber: 7, functionName: "private" }, hitCount });
  const result = summarize([sample(1), sample(4), sample(3)], {
    nodes: [frame("internal", 400), frame(root + "js/main.js", 12), frame(root + "js/main.js", 60)],
  }, root);
  assert.equal(result.scriptMs, 500);
  assert.equal(result.hits, 60);
  assert.deepEqual(result.heapKiB, [1, 4, 3]);
  assert.equal(result.nodesDelta, -2);
  assert.equal(result.listenersDelta, 4);
  assert.ok(!JSON.stringify(result).includes("private"));
});
