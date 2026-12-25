import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());

describe("calendar and expense write revisions", () => {
  it.each(["events", "expenses"] as const)("rejects stale updates and deletes to %s, including legacy callers", async (table) => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const id = await c.run(async (ctx) => table === "events"
      ? ctx.db.insert("events", { title: "Original", start: 1, allDay: false, color: "brass" })
      : ctx.db.insert("expenses", { name: "Original", amountGBP: 1, createdAt: 1 }));
    const fn = table === "events" ? api.events : api.expenses;
    const change = table === "events" ? { title: "Newer" } : { name: "Newer" };
    const stale = table === "events" ? { title: "Older" } : { name: "Older" };
    // Narrow casts let this regression exercise the old API before the revision
    // argument exists, and verify that clients omitting it are rejected.
    const mutate = (operation: unknown, args: object) => c.mutation(operation as never, args as never);
    await mutate(fn.update, { id, ...change, expectedRevision: 0, vaultSession });
    await expect(mutate(fn.update, { id, ...stale, expectedRevision: 0, vaultSession })).rejects.toThrow();
    await expect(mutate(fn.remove, { id, expectedRevision: 0, vaultSession })).rejects.toThrow();
    await expect(mutate(fn.update, { id, ...stale, vaultSession })).rejects.toThrow();
    await expect(mutate(fn.remove, { id, vaultSession })).rejects.toThrow();
    const row = await c.run(async (ctx) => ctx.db.get(id));
    expect(row).toMatchObject({ revision: 1, ...(table === "events" ? { title: "Newer" } : { name: "Newer" }) });
    await mutate(fn.remove, { id, expectedRevision: 1, vaultSession });
    expect(await c.run(async (ctx) => ctx.db.get(id))).toBeNull();
  });
});
