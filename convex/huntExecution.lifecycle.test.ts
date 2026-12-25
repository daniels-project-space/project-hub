import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("replays a completed manual request without another provider call and rejects identity reuse", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const fetchMock = vi.fn(async (input: string | URL | Request) => String(input).startsWith("https://serpapi.com/")
    ? Response.json({ organic_results: [] })
    : Response.json({ choices: [{ message: { content: '{"found":false,"summary":"Synthetic result"}' } }] }));
  vi.stubGlobal("fetch", fetchMock);
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const ids = await c.run(async ctx => {
    for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
      await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
    return [await ctx.db.insert("hunts", { query: "Synthetic one", active: true, createdAt: 1 }),
      await ctx.db.insert("hunts", { query: "Synthetic two", active: true, createdAt: 2 })];
  });
  const run = (args: object) => c.action(api.hunts.runNow, args as never);
  const requestId = "fixture-request-00000001";
  await expect(run({ id: ids[0], vaultSession })).rejects.toThrow();
  await expect(run({ id: ids[0], requestId: "short", expectedRevision: 0, vaultSession })).rejects.toThrow();
  expect(await c.query(api.hunts.getRunRequest, { id: ids[0], requestId, vaultSession })).toBeNull();
  const result = await run({ id: ids[0], requestId, expectedRevision: 0, vaultSession });
  expect(result).toEqual({ found: false, summary: "Synthetic result" });
  expect(await run({ id: ids[0], requestId, expectedRevision: 0, vaultSession })).toEqual(result);
  await expect(run({ id: ids[0], requestId, expectedRevision: 1, vaultSession })).rejects.toThrow();
  await expect(run({ id: ids[1], requestId, expectedRevision: 0, vaultSession })).rejects.toThrow();
  expect(await c.query(api.hunts.getRunRequest, { id: ids[0], requestId, vaultSession })).toMatchObject({ state: "completed", result });
  await expect(c.query(api.hunts.getRunRequest, { id: ids[0], requestId })).rejects.toThrow();
  await expect(c.query(api.hunts.getRunRequest, { id: ids[1], requestId, vaultSession })).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect((await c.run(async ctx => ctx.db.get(ids[0])))?.runs).toBe(1);
});

it("rejects a manual request based on an outdated hunt configuration", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 }));
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  await c.mutation(api.hunts.update, { id, criteria: "Changed criteria", vaultSession });
  expect(await c.action(api.hunts.runNow, { id, requestId: "fixture-old-config-00001", expectedRevision: 0, vaultSession })).toEqual({ skipped: true, reason: "stale" });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("does not start a second request from an older hunt revision", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const fetchMock = vi.fn(async (input: string | URL | Request) => String(input).startsWith("https://serpapi.com/")
    ? Response.json({ organic_results: [] })
    : Response.json({ choices: [{ message: { content: '{"found":false,"summary":"Synthetic result"}' } }] }));
  vi.stubGlobal("fetch", fetchMock);
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => {
    for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
      await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
    return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
  });
  const run = (args: object) => c.action(api.hunts.runNow, args as never);
  expect(await run({ id, requestId: "fixture-version-one-0001", expectedRevision: 0, vaultSession })).toEqual({ found: false, summary: "Synthetic result" });
  expect(await run({ id, requestId: "fixture-version-two-0002", expectedRevision: 0, vaultSession })).toEqual({ skipped: true, reason: "stale" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect((await c.run(async ctx => ctx.db.get(id)))?.runs).toBe(1);
});

it("reports an in-flight replay without starting a second provider call", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    if (String(input).startsWith("https://serpapi.com/")) { entered(); await gate; return Response.json({ organic_results: [] }); }
    return Response.json({ choices: [{ message: { content: '{"found":false,"summary":"Synthetic result"}' } }] });
  });
  vi.stubGlobal("fetch", fetchMock);
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => {
    for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
      await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
    return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
  });
  const args = { id, requestId: "fixture-inflight-00000001", expectedRevision: 0, vaultSession };
  const first = c.action(api.hunts.runNow, args);
  await started;
  expect(await c.query(api.hunts.getRunRequest, { id: args.id, requestId: args.requestId, vaultSession })).toMatchObject({ state: "running", result: null });
  expect(await c.action(api.hunts.runNow, args)).toEqual({ skipped: true, reason: "in_progress" });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  release(); const result = await first;
  expect(await c.action(api.hunts.runNow, args)).toEqual(result);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("replays uncertain and blocked outcomes without a provider retry", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const fetchMock = vi.fn(async () => new Response("synthetic failure", { status: 503 }));
  vi.stubGlobal("fetch", fetchMock);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const blockedId = await c.run(async ctx => ctx.db.insert("hunts", { query: "Blocked fixture", active: true, createdAt: 1 }));
    const blocked = { id: blockedId, requestId: "fixture-blocked-0000001", expectedRevision: 0, vaultSession };
    expect(await c.action(api.hunts.runNow, blocked)).toEqual({ skipped: true, reason: "missing_credentials" });
    expect(await c.query(api.hunts.getRunRequest, { id: blocked.id, requestId: blocked.requestId, vaultSession })).toMatchObject({ state: "blocked", result: null });
    expect(await c.action(api.hunts.runNow, blocked)).toEqual({ skipped: true, reason: "missing_credentials" });
    const id = await c.run(async ctx => {
      for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
        await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
      return await ctx.db.insert("hunts", { query: "Uncertain fixture", active: true, createdAt: 2 });
    });
    const args = { id, requestId: "fixture-uncertain-00001", expectedRevision: 0, vaultSession };
    await expect(c.action(api.hunts.runNow, args)).rejects.toThrow("could not be confirmed");
    expect(await c.query(api.hunts.getRunRequest, { id: args.id, requestId: args.requestId, vaultSession })).toMatchObject({ state: "uncertain", result: null });
    expect(await c.action(api.hunts.runNow, args)).toEqual({ skipped: true, reason: "uncertain" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally { warn.mockRestore(); }
});

it("does not run providers twice when manual and scheduled entry paths overlap", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  let searches = 0, evaluations = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    if (String(input).startsWith("https://serpapi.com/")) { searches++; entered(); await gate; return Response.json({ organic_results: [] }); }
    evaluations++; return Response.json({ choices: [{ message: { content: '{"found":false,"summary":"Synthetic result"}' } }] });
  }));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => {
    for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
      await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
    return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
  });
  const manual = c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultSession });
  await started;
  const scheduled = c.action(internal.huntActions.enqueueDueHunts, {});
  await new Promise(resolve => setTimeout(resolve, 30));
  release();
  await Promise.all([manual, scheduled]);
  expect(searches).toBe(1); expect(evaluations).toBe(1);
  const row = await c.run(async ctx => ctx.db.get(id));
  expect(row?.runs).toBe(1);
});

it("keeps an uncertain provider failure fenced from manual and scheduled retries and deletion", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const fetchMock = vi.fn(async () => new Response("synthetic failure", { status: 503 }));
  vi.stubGlobal("fetch", fetchMock);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const id = await c.run(async ctx => {
      for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
        await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
      return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
    });
    await expect(c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultSession })).rejects.toThrow("could not be confirmed");
    expect(await c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultSession })).toEqual({ skipped: true });
    expect(await c.action(internal.huntActions.enqueueDueHunts, {})).toMatchObject({ dueCount: 0, ran: 0 });
    await expect(c.mutation(api.hunts.remove, { id, vaultSession })).rejects.toThrow("unresolved run");
    await expect(c.mutation(api.hunts.update, { id, criteria: "Changed", vaultSession })).rejects.toThrow("unresolved run");
    await c.mutation(api.hunts.update, { id, active: false, vaultSession });
    await expect(c.mutation(api.hunts.update, { id, active: true, vaultSession })).rejects.toThrow("unresolved run");
    const row = await c.run(async ctx => ctx.db.get(id));
    expect(row?.runClaim?.state).toBe("uncertain");
    expect(row?.runs ?? 0).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally { warn.mockRestore(); }
});

it.each([
  ["empty content", ""],
  ["non-JSON text", "synthetic prose without structured result"],
  ["missing decision", '{"summary":"Synthetic result"}'],
  ["string decision", '{"found":"false","summary":"Synthetic result"}'],
  ["empty summary", '{"found":false,"summary":"  "}'],
] as const)("keeps %s from becoming a successful hunt result", async (_label, content) => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const fetchMock = vi.fn(async (input: string | URL | Request) => String(input).startsWith("https://serpapi.com/")
    ? Response.json({ organic_results: [] })
    : Response.json({ choices: [{ message: { content } }] }));
  vi.stubGlobal("fetch", fetchMock);
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => {
    for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
      await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
    return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
  });
  await expect(c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultSession })).rejects.toThrow("could not be confirmed");
  const row = await c.run(async ctx => ctx.db.get(id));
  expect(row?.active).toBe(true); expect(row?.runs ?? 0).toBe(0); expect(row?.lastResult).toBeUndefined();
  expect(row?.runClaim?.state).toBe("uncertain");
  expect(await c.action(internal.huntActions.enqueueDueHunts, {})).toMatchObject({ dueCount: 0 });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([false, true])("records a genuine boolean %s decision and keeps supported JSON wrapping", async found => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => String(input).startsWith("https://serpapi.com/")
    ? Response.json({ organic_results: [] })
    : Response.json({ choices: [{ message: { content: `Result: ${JSON.stringify({ found, summary: "Synthetic result" })}` } }] })));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => {
    for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
      await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
    return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
  });
  expect(await c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultSession })).toEqual({ found, summary: "Synthetic result" });
  const row = await c.run(async ctx => ctx.db.get(id));
  expect(row?.runs).toBe(1); expect(row?.active).toBe(!found); expect(row?.runClaim).toBeUndefined();
});

it.each([
  ["provider error", { error: "Synthetic provider error" }],
  ["unexpected payload", { unrelated: "Synthetic" }],
  ["invalid results", { organic_results: "not-an-array" }],
] as const)("does not evaluate a %s search response as an empty result", async (_label, payload) => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const fetchMock = vi.fn(async () => Response.json(payload)); vi.stubGlobal("fetch", fetchMock);
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => {
    for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
      await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
    return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
  });
  await expect(c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultSession })).rejects.toThrow("could not be confirmed");
  const row = await c.run(async ctx => ctx.db.get(id));
  expect(row?.runClaim?.state).toBe("uncertain"); expect(row?.runs ?? 0).toBe(0);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("accepts a structurally valid empty search result", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => String(input).startsWith("https://serpapi.com/")
    ? Response.json({ search_information: { organic_results_state: "Fully empty" } })
    : Response.json({ choices: [{ message: { content: '{"found":false,"summary":"No matching result"}' } }] })));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => {
    for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
      await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
    return await ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 });
  });
  expect(await c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultSession })).toEqual({ found: false, summary: "No matching result" });
  expect((await c.run(async ctx => ctx.db.get(id)))?.runs).toBe(1);
});

it("rechecks the due time at the shared scheduled claim", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1, lastCheckedAt: Date.now() }));
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  expect(await c.action(internal.huntActions.runHunt, { huntId: id, scheduled: true })).toEqual({ skipped: true });
  expect(fetchMock).not.toHaveBeenCalled();
  expect((await c.query(api.hunts.list, { vaultSession }))[0].runs ?? 0).toBe(0);
});

it("blocks a hunt with missing provider credentials without consuming a run or retrying", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 }));
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  expect(await c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultSession })).toEqual({ skipped: true, reason: "missing_credentials" });
  expect(await c.action(internal.huntActions.enqueueDueHunts, {})).toMatchObject({ dueCount: 0, ran: 0 });
  const row = await c.run(async ctx => ctx.db.get(id));
  expect(row?.runClaim?.state).toBe("blocked"); expect(row?.runs ?? 0).toBe(0);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("only permits an authorized, exact blocked-claim recovery and leaves the hunt paused", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => ctx.db.insert("hunts", { query: "Synthetic hunt", active: true, createdAt: 1 }));
  await c.action(api.hunts.runNow, { id, requestId: crypto.randomUUID(), expectedRevision: 0, vaultSession });
  const claim = (await c.run(async ctx => ctx.db.get(id)))!.runClaim!;
  const clear = (args: object) => c.mutation((api.hunts as never as { clearBlocked: never }).clearBlocked, args as never);
  await expect(clear({ id, expectedToken: claim.token })).rejects.toThrow();
  const dataOnly = "d".repeat(40), huntOnly = "h".repeat(40);
  await c.run(async ctx => {
    for (const [name, token, services] of [["data", dataOnly, ["project-hub-data"]], ["hunt", huntOnly, ["project-hub-hunt-actions"]]] as const)
      await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite: true, active: true, createdAt: 1, updatedAt: 1 });
  });
  for (const vaultToken of [dataOnly, huntOnly]) await expect(clear({ id, expectedToken: claim.token, vaultToken })).rejects.toThrow();
  await expect(clear({ id, expectedToken: "stale", vaultSession })).rejects.toThrow();
  await clear({ id, expectedToken: claim.token, vaultSession });
  const recovered = await c.run(async ctx => ctx.db.get(id));
  expect(recovered?.active).toBe(false); expect(recovered?.runClaim).toBeUndefined();
  expect(await c.action(internal.huntActions.enqueueDueHunts, {})).toMatchObject({ dueCount: 0, ran: 0 });
  await expect(clear({ id, expectedToken: claim.token, vaultSession })).rejects.toThrow();
});

it.each(["running", "uncertain"] as const)("never clears a %s claim through blocked recovery", async state => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const id = await c.run(async ctx => ctx.db.insert("hunts", { query: "Fixture", active: true, createdAt: 1, runClaim: { token: "fixture-token", startedAt: 1, state } }));
  const clear = (api.hunts as never as { clearBlocked: never }).clearBlocked;
  await expect(c.mutation(clear, { id, expectedToken: "fixture-token", vaultSession } as never)).rejects.toThrow();
  expect((await c.run(async ctx => ctx.db.get(id)))?.runClaim?.state).toBe(state);
});

it("keeps a failed scheduled hunt fenced while allowing other due hunts to finish", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("https://serpapi.com/") && url.includes("Failure")) return new Response("synthetic failure", { status: 503 });
    if (url.startsWith("https://serpapi.com/")) return Response.json({ organic_results: [] });
    return Response.json({ choices: [{ message: { content: '{"found":false,"summary":"Synthetic result"}' } }] });
  }));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const c = convexTest(schema, modules);
    const ids = await c.run(async ctx => {
      for (const [service,keyName] of [["serpapi","SERPAPI_KEY"],["openrouter","OPENROUTER_API_KEY"]])
        await ctx.db.insert("secrets", { service, keyName, value: "synthetic-only", scopes: [], aliases: [], sourceFiles: [] });
      return {
        failed: await ctx.db.insert("hunts", { query: "Failure fixture", active: true, createdAt: 1 }),
        good: await ctx.db.insert("hunts", { query: "Success fixture", active: true, createdAt: 2 }),
      };
    });
    expect(await c.action(internal.huntActions.enqueueDueHunts, {})).toEqual({ dueCount: 2, ran: 1, failed: 1 });
    expect((await c.run(async ctx => ctx.db.get(ids.failed)))?.runClaim?.state).toBe("uncertain");
    expect((await c.run(async ctx => ctx.db.get(ids.good)))?.runs).toBe(1);
  } finally { warn.mockRestore(); }
});
