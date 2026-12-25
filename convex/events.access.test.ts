import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());

describe("private calendar authorization", () => {
  it("rejects anonymous reads and every write, including the add alias", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const id = await c.run(async (ctx) => ctx.db.insert("events", { title: "Synthetic event", start: 1, allDay: false, color: "brass" }));
    await expect(c.query(api.events.list, {})).rejects.toThrow();
    await expect(c.mutation(api.events.create, { title: "Injected", start: 2 })).rejects.toThrow();
    await expect(c.mutation(api.events.add, { title: "Injected", start: 2 })).rejects.toThrow();
    await expect(c.mutation(api.events.update, { id, expectedRevision: 0, title: "Changed" })).rejects.toThrow();
    await expect(c.mutation(api.events.remove, { id, expectedRevision: 0 })).rejects.toThrow();
    expect(await c.run(async (ctx) => ctx.db.query("events").collect())).toMatchObject([{ title: "Synthetic event" }]);
  });

  it("allows owner operations and enforces scoped worker permissions", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const vaultSession = createVaultSession();
    const id = await c.mutation(api.events.create, { title: "Owner", start: 1, vaultSession });
    await c.mutation(api.events.update, { id, expectedRevision: 0, title: "Updated", vaultSession });
    const rows = await c.query(api.events.list, { vaultSession });
    expect(rows[0].title).toBe("Updated");
    expect(rows[0]).not.toHaveProperty("vaultSession");
    const reader = "r".repeat(40), writer = "w".repeat(40), revoked = "v".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, canWrite, active] of [["reader", reader, false, true], ["writer", writer, true, true], ["revoked", revoked, true, false]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: ["project-hub-data"], canWrite, active, createdAt: 1, updatedAt: 1 });
      }
    });
    expect((await c.query(api.events.list, { vaultToken: reader })).length).toBe(1);
    for (const vaultToken of [reader, revoked, "invalid"]) {
      await expect(c.mutation(api.events.remove, { id, expectedRevision: 1, vaultToken })).rejects.toThrow();
    }
    await expect(c.query(api.events.list, { vaultToken: revoked })).rejects.toThrow();
    await expect(c.query(api.events.list, { vaultToken: writer, vaultSession })).rejects.toThrow("exactly one");
    const added = await c.mutation(api.events.add, { title: "Scoped writer", start: 2, vaultToken: writer });
    await c.mutation(api.events.remove, { id: added, expectedRevision: 0, vaultToken: writer });
    await c.mutation(api.events.remove, { id, expectedRevision: 1, vaultSession });
    expect(await c.query(api.events.list, { vaultSession })).toEqual([]);
  });
});
