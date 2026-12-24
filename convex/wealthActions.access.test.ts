import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("wealth refresh authorization", () => {
  it("rejects anonymous public refresh before contacting a provider", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    await expect(c.action(api.wealthActions.refreshCrypto, {})).rejects.toThrow("Vault authentication required");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects the aggregate refresh entry point before contacting a provider", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    await expect(c.action(api.wealthActions.refreshAll, {})).rejects.toThrow("Vault authentication required");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects every other public action before provider or secret access", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    for (const fn of [api.wealthActions.refreshPrices, api.wealthActions.pollRentalRevenue, api.wealthActions.pollMusicIncome, api.wealthActions.persistFx]) {
      await expect(c.action(fn, {})).rejects.toThrow("Vault authentication required");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("allows owner and explicit write capability, but denies read-only, revoked and wildcard clients", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules);
    const reader = "r".repeat(40), writer = "w".repeat(40), revoked = "v".repeat(40), wildcard = "z".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, services, canWrite, active] of [
        ["reader", reader, ["project-hub-data"], false, true], ["writer", writer, ["project-hub-data"], true, true],
        ["revoked", revoked, ["project-hub-data"], true, false], ["wildcard", wildcard, ["*"], true, true],
      ] as const) await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite, active, createdAt: 1, updatedAt: 1 });
    });
    for (const vaultToken of [reader, revoked, wildcard, "invalid"]) {
      await expect(c.action(api.wealthActions.refreshCrypto, { vaultToken })).rejects.toThrow("Vault authentication required");
    }
    const vaultSession = createVaultSession();
    await expect(c.action(api.wealthActions.refreshCrypto, { vaultToken: writer, vaultSession })).rejects.toThrow("exactly one");
    expect((await c.action(api.wealthActions.refreshCrypto, { vaultSession })).updated).toBe(0);
    expect((await c.action(api.wealthActions.refreshCrypto, { vaultToken: writer })).updated).toBe(0);
  });

  it("keeps scheduled internal entry paths independent of owner credentials", async () => {
    const fetch = vi.fn(async () => new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const c = convexTest(schema, modules);
      expect((await c.action(internal.wealthActions.refreshCryptoInternal, {})).updated).toBe(0);
      expect((await c.action(internal.wealthActions.refreshAllInternal, {})).crypto.updated).toBe(0);
      await c.action(internal.wealthActions.pollRentalRevenueCron, {});
      await c.action(internal.wealthActions.pollMusicIncomeCron, {});
      expect(await c.action(internal.wealthActions.persistFxInternal, {})).toBeNull();
      await c.run(async (ctx) => ctx.db.insert("assets", { category: "property", label: "Fixture", source: "manual", currency: "GBP", lastValueGBP: 42 }));
      expect((await c.action(internal.wealthActions.snapshot, {})).totalGBP).toBe(42);
      expect((await c.action(internal.wealthActions.refreshLive, {})).totalGBP).toBe(42);
      expect(await c.run(async (ctx) => ctx.db.query("netWorthSnapshots").collect())).toHaveLength(1);
      expect(warn.mock.calls.flat().join(" ")).not.toContain("Vault authentication required");
    } finally { warn.mockRestore(); }
  });
});
