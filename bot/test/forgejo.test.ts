import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

process.env.DISCORD_BOT_TOKEN = "test";
process.env.DISCORD_APPLICATION_ID = "test";
const { ForgejoClient } = await import("../src/forgejo.js");
const { config } = await import("../src/config.js");

// Points both token files at a fresh directory; a path that exists as a
// directory stands for the empty placeholder Compose creates for a missing
// bind-mount source.
async function tokenFiles(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "threadsite-forgejo-tokens-"));
  const previous = { token: config.forgejoTokenFile, admin: config.forgejoAdminTokenFile };
  t.after(async () => {
    Object.assign(config, { forgejoTokenFile: previous.token, forgejoAdminTokenFile: previous.admin });
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  config.forgejoToken = "";
  config.forgejoTokenFile = path.join(root, "service");
  config.forgejoAdminTokenFile = path.join(root, "admin");
  const directory = async (file: string) => { await fs.mkdir(file, { recursive: true }); };
  return { directory };
}

function client(api: (url: string, init?: RequestInit) => Promise<Response>) {
  const forgejo = new ForgejoClient();
  (forgejo as unknown as { api: typeof api }).api = api;
  return forgejo;
}

test("token files Compose created as directories count as not configured, not as read failures", async (t) => {
  const { directory } = await tokenFiles(t);
  await directory(config.forgejoAdminTokenFile);
  await directory(config.forgejoTokenFile);
  const forgejo = new ForgejoClient();
  await assert.rejects(forgejo.listManagedPushAccounts(), /Forgejo admin token is not configured\. Run scripts\/bootstrap-forgejo\.sh/);
  await assert.rejects(forgejo.ensureRepository("site-project", "d"), /Forgejo token is not configured\. Set FORGEJO_TOKEN or run scripts\/bootstrap-forgejo\.sh/);
  // Once bootstrap has written the files over the placeholders, the same calls read them.
  await fs.rmdir(config.forgejoAdminTokenFile);
  await fs.rmdir(config.forgejoTokenFile);
  await fs.writeFile(config.forgejoAdminTokenFile, "admin-token\n");
  await fs.writeFile(config.forgejoTokenFile, "service-token\n");
  const auth: string[] = [];
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async (url, init) => {
    auth.push(`${url} ${new Headers(init?.headers).get("Authorization")}`);
    return Response.json([]);
  };
  await forgejo.listManagedPushAccounts();
  await forgejo.repositoryInfo("site-project");
  assert.deepEqual(auth, [
    "http://forgejo:3000/api/v1/admin/users?limit=50&page=1 token admin-token",
    "http://forgejo:3000/api/v1/repos/sitebot/site-project token service-token",
  ]);
});

test("webhook setup resolves renamed repositories before creating hooks", async () => {
  const calls: string[] = [];
  const forgejo = client(async (url, init) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/old")) return Response.json({ id: 1, name: "renamed" });
    assert.match(url, /\/renamed\/hooks$/);
    return init?.method === "POST" ? Response.json({ id: 3 }, { status: 201 }) : Response.json([]);
  });
  await forgejo.ensurePushWebhook("old", "http://bot:8901/hooks/forgejo", "test");
  assert.equal(calls.length, 3);
  assert.match(calls[2], /^POST .*\/renamed\/hooks$/);
});

test("a missing repository is reported before any hook creation is attempted", async () => {
  let calls = 0;
  const forgejo = client(async (_url, init) => {
    calls += 1;
    assert.equal(init?.method, undefined);
    return new Response("missing", { status: 404 });
  });
  await assert.rejects(forgejo.ensurePushWebhook("missing", "http://bot/hook", "test"));
  assert.equal(calls, 1);
});

for (const status of [403, 404, 500]) {
  test(`a failed hook lookup (${status}) never falls through to creation`, async () => {
    const forgejo = client(async (url, init) => {
      assert.equal(init?.method, undefined);
      return url.endsWith("/hooks") ? new Response("lookup failed", { status }) : Response.json({ id: 1, name: "project" });
    });
    await assert.rejects(forgejo.ensurePushWebhook("project", "http://bot/hook", "test"));
  });
}

test("a matching existing hook is reused", async () => {
  let calls = 0;
  const forgejo = client(async (url, init) => {
    calls += 1;
    assert.equal(init?.method, undefined);
    return url.endsWith("/hooks") ? Response.json([{ config: { url: "http://bot/hook" } }]) : Response.json({ id: 1, name: "project" });
  });
  await forgejo.ensurePushWebhook("project", "http://bot/hook", "test");
  assert.equal(calls, 2);
});
