import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());
async function fixture() {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const a = await c.mutation(api.trips.create, { title: "A", vaultSession });
  const b = await c.mutation(api.trips.create, { title: "B", vaultSession });
  return { c, vaultSession, a, b };
}
it("rejects stale selections and permits exact replay without reverting a later selection", async () => {
  const { c, vaultSession, a, b } = await fixture();
  await expect(c.query(api.trips.getActiveSelection, {})).rejects.toThrow("Vault authentication required");
  expect(await c.query(api.trips.getActiveSelection, { vaultSession })).toMatchObject({ revision: 0 });
  await c.mutation(api.trips.setActive, { tripId: a, expectedSelectionRevision: 0, vaultSession });
  await c.mutation(api.trips.setActive, { tripId: a, expectedSelectionRevision: 0, vaultSession });
  await expect(c.mutation(api.trips.setActive, { tripId: b, expectedSelectionRevision: 0, vaultSession })).rejects.toThrow();
  await c.mutation(api.trips.setActive, { tripId: b, expectedSelectionRevision: 1, vaultSession });
  await expect(c.mutation(api.trips.setActive, { tripId: a, expectedSelectionRevision: 0, vaultSession })).rejects.toThrow();
  expect((await c.query(api.trips.list, { vaultSession })).filter(t => t.active).map(t => t._id)).toEqual([b]);
});
it("prevents creation and metadata edits from bypassing the selection contract", async () => {
  const { c, vaultSession, a, b } = await fixture();
  await c.mutation(api.trips.setActive, { tripId: a, expectedSelectionRevision: 0, vaultSession });
  await expect(c.mutation(api.trips.create, { title: "Bypass", active: true, vaultSession })).rejects.toThrow();
  await expect(c.mutation(api.trips.update, { tripId: b, patch: { active: true }, expectedMetadataRevision: 0, vaultSession })).rejects.toThrow();
  expect((await c.query(api.trips.list, { vaultSession })).filter(t => t.active).map(t => t._id)).toEqual([a]);
});
it("invalidates an old empty selection after selecting and deleting a trip", async () => {
  const { c, vaultSession, a, b } = await fixture();
  await c.mutation(api.trips.setActive, { tripId: a, expectedSelectionRevision: 0, vaultSession });
  await c.mutation(api.trips.remove, { tripId: a, vaultSession });
  await expect(c.mutation(api.trips.setActive, { tripId: b, expectedSelectionRevision: 0, vaultSession })).rejects.toThrow();
});
it("resolves legacy duplicate active flags only when an explicit guarded selection is made", async () => {
  const { c, vaultSession, a, b } = await fixture();
  await c.run(async ctx => { await ctx.db.patch(a, { active: true }); await ctx.db.patch(b, { active: true }); });
  await c.mutation(api.trips.setActive, { tripId: b, expectedSelectionRevision: 0, vaultSession });
  expect((await c.query(api.trips.list, { vaultSession })).filter(t => t.active).map(t => t._id)).toEqual([b]);
  expect((await c.query(api.trips.getActiveSelection, { vaultSession })).revision).toBe(1);
  expect((await c.query(api.trips.getFull, { tripId: a, vaultSession }))?.trip.metadataRevision).toBe(1);
});
it("retains a new planner result when selection changes during the provider request", async () => {
  const { c, vaultSession, a } = await fixture();
  const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: "f".repeat(64) })).draftId;
  await c.mutation(api.trips.setActive, { tripId: a, expectedSelectionRevision: 0, vaultSession });
  await c.mutation(internal.trips.savePlannerDraft, { draftId, newTrip: { title: "Generated", active: true }, days: [{ dayIndex: 0, items: [] }] });
  expect((await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).applied).toBe(false);
  expect((await c.query(api.trips.list, { vaultSession })).filter(t => t.active).map(t => t._id)).toEqual([a]);
  expect((await c.query(api.trips.listNewPlannerDrafts, { vaultSession })).find(d => d._id === draftId)?.state).toBe("conflict");
});
it("applies and activates an unchanged new planner draft once", async () => {
  const { c, vaultSession, a } = await fixture();
  await c.mutation(api.trips.setActive, { tripId: a, expectedSelectionRevision: 0, vaultSession });
  const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: "e".repeat(64) })).draftId;
  await c.mutation(internal.trips.savePlannerDraft, { draftId, newTrip: { title: "Generated", active: true }, days: [{ dayIndex: 0, items: [] }] });
  const result = await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession });
  expect(result.applied).toBe(true);
  expect(await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).toEqual(result);
  expect((await c.query(api.trips.list, { vaultSession })).filter(t => t.active).map(t => t._id)).toEqual([result.tripId]);
  expect((await c.query(api.trips.getActiveSelection, { vaultSession })).revision).toBe(2);
});
it("keeps a legacy draft with no selection snapshot for review", async () => {
  const { c, vaultSession } = await fixture();
  const draftId = await c.run(ctx => ctx.db.insert("plannerDrafts", {
    operationId: crypto.randomUUID(), requestFingerprint: "a".repeat(64), kind: "new", state: "ready",
    days: [{ dayIndex: 0, items: [] }], newTrip: { title: "Legacy draft", active: true }, createdAt: 1,
  }));
  expect((await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).applied).toBe(false);
  expect((await c.query(api.trips.listNewPlannerDrafts, { vaultSession })).find(d => d._id === draftId)?.state).toBe("conflict");
});
