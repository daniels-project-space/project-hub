import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("planner draft transaction", () => {
  it("retains generated output and refuses to replace a concurrently edited itinerary", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const vaultSession = createVaultSession(), c = convexTest(schema, modules);
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: "f".repeat(64) })).draftId;
    const generated = [{ dayIndex: 0, items: [{ kind: "place", title: "Generated" }] }];
    await c.mutation(internal.trips.savePlannerDraft, { draftId, days: generated });
    await c.mutation(api.trips.replaceItinerary, { tripId, vaultSession, expectedItineraryVersion: (await c.query(api.trips.getItineraryVersion, { tripId, vaultSession }))!, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Owner edit" }] }] });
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
    await c.mutation(api.trips.replaceItinerary, { tripId, vaultSession, expectedItineraryVersion: (await c.query(api.trips.getItineraryVersion, { tripId, vaultSession }))!, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Later edit" }] }] });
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
      if (change === "update") await c.mutation(api.trips.update, { tripId, patch: { title: "Edited" }, expectedMetadataRevision: 0, vaultSession });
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

  it("schedules enrichment exactly once when a saved plan is recovered", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const vaultSession = createVaultSession();
    for (const kind of ["new", "existing"] as const) {
      const c = convexTest(schema, modules);
      const tripId = kind === "existing" ? await c.mutation(api.trips.create, { title: "Existing", vaultSession }) : undefined;
      const { draftId } = await c.mutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: "f".repeat(64) });
      await c.mutation(internal.trips.savePlannerDraft, { draftId, newTrip: kind === "new" ? { title: "Fixture" } : undefined, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Generated" }] }] });
      await expect(c.mutation(api.trips.applyPlannerDraft, { draftId })).rejects.toThrow("Vault authentication required");
      expect(await c.run(async ctx => ctx.db.system.query("_scheduled_functions").collect())).toHaveLength(0);
      const applied = await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession });
      await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession });
      const jobs = await c.run(async ctx => ctx.db.system.query("_scheduled_functions").collect());
      expect(jobs).toHaveLength(1);
      expect(JSON.stringify(jobs)).toContain(applied.tripId);
      expect(JSON.stringify(jobs)).not.toContain(vaultSession);
      await c.finishAllScheduledFunctions(() => vi.runAllTimers());
    }
  });

  it("requires both data and travel action capabilities before scheduling recovery", async () => {
    vi.useFakeTimers();
    const c = convexTest(schema, modules);
    const dataOnly = "d".repeat(40), travelOnly = "t".repeat(40), wildcard = "w".repeat(40), both = "b".repeat(40);
    await c.run(async ctx => {
      for (const [name, token, services] of [["data", dataOnly, ["project-hub-data"]], ["travel", travelOnly, ["project-hub-travel-actions"]], ["wildcard", wildcard, ["*"]], ["both", both, ["project-hub-data", "project-hub-travel-actions"]]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite: true, active: true, createdAt: 1, updatedAt: 1 });
      }
    });
    const { draftId } = await c.mutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: "f".repeat(64) });
    await c.mutation(internal.trips.savePlannerDraft, { draftId, newTrip: { title: "Fixture" }, days: [] });
    for (const vaultToken of [dataOnly, travelOnly, wildcard]) {
      await expect(c.mutation(api.trips.applyPlannerDraft, { draftId, vaultToken })).rejects.toThrow("Vault authentication required");
    }
    expect(await c.run(async ctx => ctx.db.system.query("_scheduled_functions").collect())).toHaveLength(0);
    expect((await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultToken: both })).applied).toBe(true);
  });
});
