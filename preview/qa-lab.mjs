import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import config from "./browser-config.json" with { type: "json" };

const origin = "http://127.0.0.1:8080";
const relayPort = 18090;
const updates = new Set(["pstate", "world", "event", "signal", "presence"]);

// The browser never connects to the configured public server. Only its exact
// WebSocket URL is intercepted, with a fixed loopback target and bounded queue.
export async function wireRelay(context, url, client, sockets) {
  await context.routeWebSocket("**/*", (route) => {
    if (!url || route.url() !== url || sockets.size >= 8) return route.close();
    const socket = new WebSocket("ws://127.0.0.1:" + relayPort + "/ws");
    sockets.add(socket);
    const queue = [];
    route.onClose(() => socket.close());
    route.onMessage((data) => {
      if (typeof data !== "string" || data.length > 264 * 1024 || socket.bufferedAmount > 1024 * 1024) return socket.close();
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
      else if (queue.length < 8) queue.push(data);
      else socket.close();
    });
    socket.onopen = () => { for (const data of queue) socket.send(data); };
    socket.onmessage = ({ data }) => {
      const frame = JSON.parse(data);
      if (frame.t === "welcome") {
        client.welcome = frame;
        client.socket = socket;
      }
      if (frame.t === "peer-join") client.joined.add(frame.peer.id);
      if (updates.has(frame.t)) client.received.set(frame.from, (client.received.get(frame.from) ?? 0) + 1);
      if (frame.t === "error") client.errors++;
      route.send(data);
    };
    socket.onclose = () => {
      sockets.delete(socket);
      void route.close().catch(() => {});
    };
  });
}

export function networkSummary(players, mode) {
  const [a, b] = players;
  const first = a.welcome, second = b.welcome;
  const joined = players.filter(p => p.socket?.readyState === WebSocket.OPEN).length;
  const together = joined === 2 && first.you !== second.you && first.mode === second.mode &&
    first.mode === (mode === "arena" ? "single" : "rooms") && first.room === second.room &&
    a.joined.has(second.you) && second.peers.some(p => p.id === first.you);
  return { joined, together, toGuest: together ? b.received.get(first.you) ?? 0 : 0,
    toHost: together ? a.received.get(second.you) ?? 0 : 0, errors: a.errors + b.errors };
}

async function startRelay(dir) {
  const child = spawn(process.execPath, ["/relay/dist/server.js"], {
    env: { GAMESERVER_STATE_DIR: dir, GAMESERVER_HOST: "127.0.0.1", GAMESERVER_PORT: String(relayPort),
      GAMESERVER_MAX_SAVE_BYTES_PER_GAME: "1048576", GAMESERVER_MAX_ROOMS_PER_GAME: "4" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Relay startup timeout")), 4000);
      child.on("error", reject);
      child.once("exit", () => { clearTimeout(timer); reject(new Error("Relay stopped")); });
      child.stdout.on("data", chunk => {
        if (chunk.toString().includes("listening on")) { clearTimeout(timer); resolve(); }
      });
    });
    return child;
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
}

async function sample(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const get = name => metrics.find(m => m.name === name)?.value;
  return { heap: get("JSHeapUsedSize"), nodes: get("Nodes"), listeners: get("JSEventListeners"),
    script: get("ScriptDuration"), layout: get("LayoutDuration"), time: get("Timestamp") };
}

// Return only numeric data. Never export URLs, code, heap contents, identities,
// WebSocket messages, page strings or trace artifacts to the model or Discord.
export function summarize(samples, profile, root) {
  const [start, mid, end] = samples;
  const hot = profile.nodes.filter(n => n.callFrame.url === root + "js/main.js" && n.hitCount > 0)
    .sort((a, b) => b.hitCount - a.hitCount)[0];
  const ms = key => Math.round((end[key] - start[key]) * 1000);
  return { elapsedMs: ms("time"), scriptMs: ms("script"), layoutMs: ms("layout"),
    ...(hot ? { hotLine: hot.callFrame.lineNumber + 1, hotColumn: hot.callFrame.columnNumber + 1, hits: hot.hitCount } : {}),
    heapKiB: [start, mid, end].map(s => Math.round(s.heap / 1024)),
    nodesDelta: end.nodes - start.nodes, listenersDelta: end.listeners - start.listeners };
}

async function clickStart(page) {
  const explicit = page.locator("[data-qa-start]").first();
  const button = await explicit.isVisible() ? explicit :
    page.getByRole("button", { name: /^(play|start|start game|play game|new game|create room|join room)$/i }).first();
  if (await button.isVisible()) { await button.click({ timeout: 1200 }); return; }
  const canvas = page.locator("canvas:visible").first();
  if (await canvas.isVisible()) await canvas.click({ timeout: 1200 }).catch(() => {});
  else await page.keyboard.press("Enter");
}

async function exercise(page) {
  const action = page.locator("[data-qa-action]").first();
  if (await action.isVisible()) await action.click({ timeout: 1200 });
  for (const key of ["ArrowRight", "d", "Space"]) await page.keyboard.press(key, { delay: 160 });
}

async function observe(page) {
  return page.evaluate(() => {
    const state = document.querySelector("[data-qa-state]");
    return { marked: !!state, value: state ? (state.getAttribute("data-qa-state") || state.textContent || "").slice(0, 512)
      : (document.body?.innerText ?? "").slice(0, 2048) };
  });
}

async function measure(browser, project, mode, relayUrl, sockets) {
  const root = origin + "/" + project + "/";
  const players = [];
  const counts = { requests: 0, failed: 0, exceptions: 0 };
  const game = mode !== "site";
  const multi = mode === "rooms" || mode === "arena";
  const open = async (suffix = "") => {
    const context = await browser.newContext(config.browser.contextOptions);
    const client = { received: new Map(), joined: new Set(), errors: 0 };
    players.push(client);
    await wireRelay(context, relayUrl, client, sockets);
    await context.route("**/*", route => {
      const req = route.request();
      const url = new URL(req.url());
      if (!url.href.startsWith(root) || url.pathname.includes("/__qa/") ||
          !["GET", "HEAD"].includes(req.method())) return route.abort();
      counts.requests++;
      return route.continue();
    });
    context.on("page", page => {
      page.on("pageerror", () => counts.exceptions++);
      page.on("response", r => { if (r.url().startsWith(root) && r.status() >= 400) counts.failed++; });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(3500);
    const response = await page.goto(root + suffix, { waitUntil: "domcontentloaded", timeout: 8000 });
    if (!response?.ok()) throw new Error("Preview unavailable");
    await delay(800);
    return page;
  };
  const page = await open();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Profiler.enable");
  if (game) await clickStart(page);
  if (multi) {
    for (let i = 0; i < 15 && !players[0].welcome; i++) await delay(100);
    const code = players[0].welcome?.room;
    const guest = await open(mode === "rooms" && code ? "#room=" + encodeURIComponent(code) : "");
    await clickStart(guest);
    players[1].page = guest;
  }
  if (game) await delay(350);
  const before = game ? await observe(page) : undefined;
  const screenshot = () => page.screenshot({ timeout: 1800, type: "jpeg", quality: 50 }).catch(() => undefined);
  const initialScreen = game && !before.marked ? await screenshot() : undefined;
  const samples = [await sample(cdp)];
  await cdp.send("Profiler.start");
  let changed = false;
  for (let round = 0; round < 2; round++) {
    if (game) await Promise.all([exercise(page), ...(multi ? [exercise(players[1].page)] : [])]);
    await delay(game ? 450 : 750);
    if (game) changed ||= (await observe(page)).value !== before.value;
    samples.push(await sample(cdp));
  }
  const { profile } = await cdp.send("Profiler.stop");
  const finalScreen = initialScreen ? await screenshot() : undefined;
  return { mode, ...counts, ...summarize(samples, profile, root),
    ...(game ? { changed, marked: before.marked } : {}),
    ...(finalScreen ? { pixelsChanged: !initialScreen.equals(finalScreen) } : {}),
    ...(multi ? { network: networkSummary(players, mode) } : {}) };
}

// One short-lived browser per run. Reject overlap instead of multiplying
// SwiftShader processes or letting two projects share the test relay.
let running = false;
export async function runLab(project, mode, relayUrl, signal) {
  if (running) return { unavailable: true };
  running = true;
  let browser, relay, dir;
  const sockets = new Set();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(25000)]);
  const stop = () => { void browser?.close().catch(() => {}); };
  deadline.addEventListener("abort", stop, { once: true });
  try {
    if (relayUrl) {
      dir = await mkdtemp(join(tmpdir(), "qa-relay-"));
      relay = await startRelay(dir);
    }
    browser = await chromium.launch({ ...config.browser.launchOptions, timeout: 8000 });
    deadline.throwIfAborted();
    return await measure(browser, project, mode, relayUrl, sockets);
  } finally {
    deadline.removeEventListener("abort", stop);
    for (const socket of sockets) socket.close();
    await browser?.close().catch(() => {});
    if (relay && relay.exitCode === null && !relay.signalCode) {
      const stopped = once(relay, "exit");
      relay.kill("SIGKILL");
      await stopped.catch(() => {});
    }
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    running = false;
  }
}
