import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());

describe("planner draft transaction", () => {
  it("retains generated output and refuses to replace a concurrently edited itinerary", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const vaultSession = createVaultSession(), c = convexTest(schema, modules);
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: "f".repeat(64) })).draftId;
    const generated = [{ dayIndex: 0, items: [{ kind: "place", title: "Generated" }] }];
    await c.mutation(internal.trips.savePlannerDraft, { draftId, days: generated });
    await c.mutation(api.trips.replaceItinerary, { tripId, vaultSession, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Owner edit" }] }] });
    await expect(c.mutation(api.trips.applyPlannerDraft, { draftId })).rejects.toThrow("Vault authentication required");
    expect(await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).toEqual({ applied: false, tripId });
    const full = await c.query(api.trips.getFull, { tripId, vaultSession });
    expect(full?.items.map(i => i.title)).toEqual(["Owner edit"]);
    await expect(c.query(api.trips.listPlannerDrafts, { tripId })).rejects.toThrow("Vault authentication required");
    const drafts = await c.query(api.trips.listPlannerDrafts, { tripId, vaultSession });
    expect(drafts).toMatchObject([{ _id: draftId, state: "conflict", days: generated }]);
    expect(drafts[0]).not.toHaveProperty("baseSnapshot");
  });

  it("applies an unchanged draft once and preserves its result on replay", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const vaultSession = createVaultSession(), c = convexTest(schema, modules);
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: "f".repeat(64) })).draftId;
    const days = [{ dayIndex: 0, items: [{ kind: "place", title: "Generated" }] }];
    await c.mutation(internal.trips.savePlannerDraft, { draftId, days });
    await c.mutation(internal.trips.savePlannerDraft, { draftId, days });
    expect(await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).toEqual({ applied: true, tripId });
    expect((await c.query(api.trips.getFull, { tripId, vaultSession }))?.items.map(i => i.title)).toEqual(["Generated"]);
    await c.mutation(api.trips.replaceItinerary, { tripId, vaultSession, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Later edit" }] }] });
    expect(await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).toEqual({ applied: true, tripId });
    expect((await c.query(api.trips.getFull, { tripId, vaultSession }))?.items.map(i => i.title)).toEqual(["Later edit"]);
    await expect(c.mutation(internal.trips.savePlannerDraft, { draftId, days: [] })).rejects.toThrow("different result");
  });

  it("retains the plan when the trip is deleted or its details change", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const vaultSession = createVaultSession(), c = convexTest(schema, modules);
    for (const change of ["update", "delete"] as const) {
      const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
      const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: "f".repeat(64) })).draftId;
      await c.mutation(internal.trips.savePlannerDraft, { draftId, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Generated" }] }] });
      if (change === "update") await c.mutation(api.trips.update, { tripId, patch: { title: "Edited" }, vaultSession });
      else await c.mutation(api.trips.remove, { tripId, vaultSession });
      expect((await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).applied).toBe(false);
      expect((await c.query(api.trips.listPlannerDrafts, { tripId, vaultSession }))[0]).toMatchObject({ state: "conflict", days: [{ items: [{ title: "Generated" }] }] });
    }
  });

  it("creates a new trip and itinerary once, with authenticated recovery", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const vaultSession = createVaultSession(), c = convexTest(schema, modules);
    const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: "f".repeat(64) })).draftId;
    const days = [{ dayIndex: 0, items: [{ kind: "place", title: "Generated" }] }];
    const newTrip = { title: "New fixture", destCity: "Fixture" };
    await c.mutation(internal.trips.savePlannerDraft, { draftId, days, newTrip });
    await expect(c.query(api.trips.listNewPlannerDrafts, {})).rejects.toThrow("Vault authentication required");
    await expect(c.mutation(api.trips.applyPlannerDraft, { draftId })).rejects.toThrow("Vault authentication required");
    const [first, second] = await Promise.all([
      c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession }),
      c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession }),
    ]);
    expect(first).toEqual(second);
    expect(first.applied).toBe(true);
    expect(await c.query(api.trips.list, { vaultSession })).toHaveLength(1);
    expect((await c.query(api.trips.getFull, { tripId: first.tripId!, vaultSession }))?.items.map(i => i.title)).toEqual(["Generated"]);
    expect(await c.query(api.trips.listNewPlannerDrafts, { vaultSession })).toMatchObject([{ _id: draftId, state: "applied", tripId: first.tripId }]);
  });

  it("rolls back trip creation if itinerary validation fails", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const vaultSession = createVaultSession(), c = convexTest(schema, modules);
    const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: "f".repeat(64) })).draftId;
    await c.mutation(internal.trips.savePlannerDraft, { draftId, newTrip: { title: "Fixture" }, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Invalid", priceGbp: NaN }] }] });
    await expect(c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).rejects.toThrow("priceGbp");
    expect(await c.query(api.trips.list, { vaultSession })).toEqual([]);
    expect((await c.query(api.trips.listNewPlannerDrafts, { vaultSession }))[0].state).toBe("ready");
  });
});
