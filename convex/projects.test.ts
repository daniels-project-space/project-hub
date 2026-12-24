import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
const record = { slug: "disposable-project", name: "Original", status: "wip" };

afterEach(() => vi.unstubAllEnvs());

describe("project write authorization", () => {
  it("rejects anonymous project reads", async () => {
    const c = convexTest(schema, modules);
    await expect(c.query(api.projects.list, {})).rejects.toThrow("Vault authentication required");
    await expect(c.query(api.projects.getBySlug, { slug: record.slug })).rejects.toThrow("Vault authentication required");
  });
  it("denies anonymous and invalid writes without changing records; accepts owner sessions", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    await expect(c.mutation(api.projects.upsert, record)).rejects.toThrow("Vault authentication required");
    await expect(c.mutation(api.projects.upsert, { ...record, vaultSession: "invalid" })).rejects.toThrow("Vault authentication required");
    const vaultSession = createVaultSession();
    expect(await c.query(api.projects.list, { vaultSession })).toEqual([]);
    const id = await c.mutation(api.projects.upsert, { ...record, vaultSession });
    await expect(c.mutation(api.projects.upsert, { ...record, name: "Attack" })).rejects.toThrow("Vault authentication required");
    expect((await c.query(api.projects.getBySlug, { slug: record.slug, vaultSession }))?.name).toBe("Original");
    expect(await c.mutation(api.projects.upsert, { ...record, name: "Updated", vaultSession })).toBe(id);
    const updated = await c.query(api.projects.getBySlug, { slug: record.slug, vaultSession });
    expect(updated?.name).toBe("Updated");
    expect(updated).not.toHaveProperty("vaultSession");
    await expect(c.mutation(api.projects.upsert, { ...record, vaultSession, vaultToken: "both" })).rejects.toThrow("exactly one");
  });

  it("keeps private Hub access paths separate from public deployment URLs", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const vaultSession = createVaultSession();
    const privateProject = { ...record, slug: "youtube-automation-private", vaultSession };

    for (const vercelUrl of ["http://127.0.0.1:39362/", "https://127.0.0.1:39362/", "http://localhost:39362/"]) {
      await expect(c.mutation(api.projects.upsert, { ...privateProject, vercelUrl }))
        .rejects.toThrow("not a local listener");
    }
    await expect(c.mutation(api.projects.upsert, {
      ...privateProject,
      accessInfoUrl: "//attacker.example/private-local-apps/automation",
    })).rejects.toThrow("same-origin Hub path");

    const id = await c.mutation(api.projects.upsert, {
      ...privateProject,
      accessInfoUrl: "/private-local-apps/automation",
    });
    const saved = await c.query(api.projects.getBySlug, { slug: privateProject.slug, vaultSession });
    expect(saved?._id).toBe(id);
    expect(saved?.accessInfoUrl).toBe("/private-local-apps/automation");
    expect(saved?.vercelUrl).toBeUndefined();
  });

  it("requires an active write-capable project-hub-data credential", async () => {
    const c = convexTest(schema, modules);
    const tokens = { writer: "w".repeat(40), reader: "r".repeat(40), wrong: "x".repeat(40), revoked: "v".repeat(40) };
    await c.run(async (ctx) => {
      for (const [name, token] of Object.entries(tokens)) {
        await ctx.db.insert("vaultClients", {
          name, token, services: [name === "wrong" ? "other" : "project-hub-data"],
          canWrite: name !== "reader", active: name !== "revoked", createdAt: Date.now(), updatedAt: Date.now(),
        });
      }
    });
    for (const vaultToken of [tokens.reader, tokens.wrong, tokens.revoked, "invalid"]) {
      await expect(c.mutation(api.projects.upsert, { ...record, vaultToken })).rejects.toThrow("Vault authentication required");
    }
    const id = await c.mutation(api.projects.upsert, { ...record, vaultToken: tokens.writer });
    expect(await c.mutation(api.projects.upsert, { ...record, name: "Updated", vaultToken: tokens.writer })).toBe(id);
    const updated = await c.query(api.projects.getBySlug, { slug: record.slug, vaultToken: tokens.reader });
    expect(updated?.name).toBe("Updated");
    expect(updated).not.toHaveProperty("vaultToken");
  });
});
