import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
const modules = import.meta.glob("./**/*.*s"), vaultToken = "r".repeat(40);
beforeEach(() => vi.stubEnv("VAULT_ROOT_TOKEN", vaultToken));
afterEach(() => vi.unstubAllEnvs());

describe("manual asset conflict contract", () => {
  it("rejects stale updates through every public path and a stale deletion", async () => {
    const c = convexTest(schema, modules);
    const id = await c.mutation(api.wealth.upsertAsset, { vaultToken, category: "cash", label: "Cash", lastValueGBP: 10 });
    const target = { id, revision: 0 };
    await c.mutation(api.wealth.setCashValue, { vaultToken, valueGBP: 20, expectedTarget: target } as never);
    for (const [fn, args] of [
      [api.wealth.upsertAsset, { vaultToken, id, expectedRevision: 0, category: "cash", label: "Cash", lastValueGBP: 99 }],
      [api.wealth.setManualAssetValue, { vaultToken, id, expectedRevision: 0, label: "Cash", category: "cash", valueGBP: 99 }],
      [api.wealth.setCashValue, { vaultToken, expectedTarget: target, valueGBP: 99 }],
      [api.wealth.removeAsset, { vaultToken, id, expectedRevision: 0 }],
    ] as const) await expect(c.mutation(fn as never, args as never)).rejects.toThrow("changed");
    expect(await c.run(ctx => ctx.db.get(id))).toMatchObject({ lastValueGBP: 20, revision: 1 });
  });

  it("rejects missing guards rather than allowing an older caller to bypass them", async () => {
    const c = convexTest(schema, modules);
    const id = await c.mutation(api.wealth.upsertAsset, { vaultToken, category: "cash", label: "Cash", lastValueGBP: 10 });
    for (const [fn, args] of [
      [api.wealth.upsertAsset, { vaultToken, id, category: "cash", label: "Cash" }],
      [api.wealth.setManualAssetValue, { vaultToken, label: "Cash", valueGBP: 99 }],
      [api.wealth.setCashValue, { vaultToken, valueGBP: 99 }],
      [api.wealth.removeAsset, { vaultToken, id }],
      [api.wealth.checkinSavings, { vaultToken, valueGBP: 99 }],
    ] as const) await expect(c.mutation(fn as never, args as never)).rejects.toThrow();
    expect((await c.run(ctx => ctx.db.get(id)))?.lastValueGBP).toBe(10);
  });

  it("rejects competing creates and stale savings check-ins", async () => {
    const c = convexTest(schema, modules);
    await c.mutation(api.wealth.setCashValue, { vaultToken, expectedTarget: null, valueGBP: 10 } as never);
    await expect(c.mutation(api.wealth.setCashValue, { vaultToken, expectedTarget: null, valueGBP: 11 } as never)).rejects.toThrow("changed");
    await c.mutation(api.wealth.checkinSavings, { vaultToken, expectedTarget: null, valueGBP: 20 } as never);
    const state = await c.query(api.wealth.getSavingsCheckin, { vaultToken });
    const target = (state as unknown as { target: { id: string; revision: number } }).target;
    await c.mutation(api.wealth.checkinSavings, { vaultToken, expectedTarget: target, valueGBP: 21 } as never);
    await expect(c.mutation(api.wealth.checkinSavings, { vaultToken, expectedTarget: target, valueGBP: 99 } as never)).rejects.toThrow("changed");
    expect((await c.query(api.wealth.getSavingsCheckin, { vaultToken })).savingsGbp).toBe(21);
  });
});

it("does not select an arbitrary duplicate savings account", async () => {
  const c = convexTest(schema, modules);
  await c.run(async ctx => { for (const lastValueGBP of [10, 20]) await ctx.db.insert("assets", { category: "cash", label: "Savings (Revolut)", source: "manual", currency: "GBP", lastValueGBP }); });
  await expect(c.query(api.wealth.getSavingsCheckin, { vaultToken })).rejects.toThrow("Multiple savings accounts");
  await expect(c.mutation(api.wealth.checkinSavings, { vaultToken, expectedTarget: null, valueGBP: 99 })).rejects.toThrow("Multiple savings accounts");
  const rows = await c.run(ctx => ctx.db.query("assets").collect());
  expect(rows.map(row => row.lastValueGBP)).toEqual([10, 20]);
});
it("does not treat an automatically sourced asset as the manual savings account", async () => {
  const c = convexTest(schema, modules);
  const id = await c.run(ctx => ctx.db.insert("assets", { category: "cash", label: "Savings (Revolut)", source: "auto", currency: "GBP", lastValueGBP: 20 }));
  await expect(c.query(api.wealth.getSavingsCheckin, { vaultToken })).rejects.toThrow("Savings account is not manual");
  await expect(c.mutation(api.wealth.checkinSavings, { vaultToken, expectedTarget: { id, revision: 0 }, valueGBP: 99 })).rejects.toThrow("Savings account is not manual");
  expect((await c.run(ctx => ctx.db.get(id)))?.lastValueGBP).toBe(20);
});
it("does not allow the general asset editor to duplicate a reserved cash account", async () => {
  const c = convexTest(schema, modules);
  await c.mutation(api.wealth.setCashValue, { vaultToken, expectedTarget: null, valueGBP: 10 });
  await expect(c.mutation(api.wealth.upsertAsset, { vaultToken, category: "cash", label: "Cash", lastValueGBP: 99 })).rejects.toThrow("already exists");
  const other = await c.mutation(api.wealth.upsertAsset, { vaultToken, category: "cash", label: "Other", lastValueGBP: 20 });
  await expect(c.mutation(api.wealth.upsertAsset, { vaultToken, id: other, expectedRevision: 0, category: "cash", label: "Cash", lastValueGBP: 99 })).rejects.toThrow("already exists");
  expect((await c.run(ctx => ctx.db.get(other)))?.lastValueGBP).toBe(20);
});

it("does not let the general cash setter bypass the savings check-in", async () => {
  const c = convexTest(schema, modules);
  await expect(c.mutation(api.wealth.setCashValue, { vaultToken, label: "Savings (Revolut)", expectedTarget: null, valueGBP: 10 })).rejects.toThrow("savings check-in");
  expect(await c.run(ctx => ctx.db.query("assets").collect())).toEqual([]);
});
