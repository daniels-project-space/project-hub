import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());

describe("private notes authorization", () => {
  it("rejects anonymous reads and every write without changing saved notes", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const id = await c.run(async (ctx) => ctx.db.insert("notes", {
      text: "Synthetic private note", color: "amber", pinned: false, position: 0, updatedAt: 1,
    }));
    await expect(c.query(api.notes.list, {})).rejects.toThrow("Vault authentication required");
    await expect(c.mutation(api.notes.add, { text: "Injected" })).rejects.toThrow("Vault authentication required");
    await expect(c.mutation(api.notes.update, { id, text: "Changed" })).rejects.toThrow("Vault authentication required");
    await expect(c.mutation(api.notes.remove, { id })).rejects.toThrow("Vault authentication required");
    await expect(c.mutation(api.notes.reorder, { ids: [id] })).rejects.toThrow("Vault authentication required");
    const rows = await c.run(async (ctx) => ctx.db.query("notes").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toBe("Synthetic private note");
  });

  it("allows owner sessions to read and operate without persisting credentials", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const vaultSession = createVaultSession();
    const id = await c.mutation(api.notes.add, { text: "Synthetic owner note", vaultSession });
    await c.mutation(api.notes.update, { id, text: "Updated", vaultSession });
    await c.mutation(api.notes.reorder, { ids: [id], vaultSession });
    const rows = await c.query(api.notes.list, { vaultSession });
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toBe("Updated");
    expect(rows[0]).not.toHaveProperty("vaultSession");
    await c.mutation(api.notes.remove, { id, vaultSession });
    expect(await c.query(api.notes.list, { vaultSession })).toEqual([]);
  });

  it("enforces scoped service reads, writes, revocation, and unambiguous credentials", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const tokens = { reader: "r".repeat(40), writer: "w".repeat(40), revoked: "v".repeat(40), wrong: "x".repeat(40) };
    await c.run(async (ctx) => {
      for (const [name, token] of Object.entries(tokens)) {
        await ctx.db.insert("vaultClients", { name, token, services: [name === "wrong" ? "other" : "project-hub-data"],
          canWrite: name !== "reader", active: name !== "revoked", createdAt: 1, updatedAt: 1 });
      }
    });
    expect(await c.query(api.notes.list, { vaultToken: tokens.reader })).toEqual([]);
    for (const vaultToken of [tokens.reader, tokens.revoked, tokens.wrong, "invalid"]) {
      await expect(c.mutation(api.notes.add, { text: "Denied", vaultToken })).rejects.toThrow("Vault authentication required");
    }
    for (const vaultToken of [tokens.revoked, tokens.wrong, "invalid"]) {
      await expect(c.query(api.notes.list, { vaultToken })).rejects.toThrow("Vault authentication required");
    }
    await expect(c.query(api.notes.list, { vaultSession: createVaultSession(), vaultToken: tokens.writer }))
      .rejects.toThrow("exactly one");
    const id = await c.mutation(api.notes.add, { text: "Scoped writer", vaultToken: tokens.writer });
    expect((await c.query(api.notes.list, { vaultToken: tokens.reader }))[0]._id).toBe(id);
  });

  it("does not grant Hub data access from generic or wildcard vault scopes", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const generic = "g".repeat(40), wildcard = "z".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, services] of [["generic", generic, ["project-hub"]], ["wildcard", wildcard, ["*"]]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite: true, active: true, createdAt: 1, updatedAt: 1 });
      }
    });
    for (const vaultToken of [generic, wildcard]) {
      await expect(c.query(api.notes.list, { vaultToken })).rejects.toThrow("Vault authentication required");
      await expect(c.mutation(api.notes.add, { text: "Denied", vaultToken })).rejects.toThrow("Vault authentication required");
      await expect(c.query(api.todos.list, { vaultToken })).rejects.toThrow("Vault authentication required");
      await expect(c.mutation(api.todos.create, { text: "Denied", vaultToken })).rejects.toThrow("Vault authentication required");
    }
  });
});
