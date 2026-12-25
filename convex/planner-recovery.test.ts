import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
async function fixture() {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const active = await c.mutation(api.trips.create, { title: "Current trip", vaultSession });
  await c.mutation(api.trips.setActive, { tripId: active, expectedSelectionRevision: 0, vaultSession });
  const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: "a".repeat(64) })).draftId;
  await c.mutation(internal.trips.savePlannerDraft, { draftId, newTrip: { title: "Saved plan", active: true }, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Saved stop" }] }] });
  return { c, vaultSession, active, draftId };
}
it("creates the retained plan once without changing the current selection", async () => {
  const { c, vaultSession, active, draftId } = await fixture();
  await expect(c.mutation(api.trips.recoverNewPlannerDraft, { draftId })).rejects.toThrow("Vault authentication required");
  const [a, b] = await Promise.all([
    c.mutation(api.trips.recoverNewPlannerDraft, { draftId, vaultSession }),
    c.mutation(api.trips.recoverNewPlannerDraft, { draftId, vaultSession }),
  ]);
  expect(a).toEqual(b);
  const trips = await c.query(api.trips.list, { vaultSession });
  expect(trips.filter(t => t.title === "Saved plan")).toHaveLength(1);
  expect(trips.filter(t => t.active).map(t => t._id)).toEqual([active]);
  expect((await c.query(api.trips.getFull, { tripId: a.tripId, vaultSession }))?.items.map(i => i.title)).toEqual(["Saved stop"]);
  expect((await c.query(api.trips.getActiveSelection, { vaultSession })).revision).toBe(1);
});
it("recovers a conflict and returns the same saved trip on replay", async () => {
  const { c, vaultSession, draftId } = await fixture();
  const another = await c.mutation(api.trips.create, { title: "New selection", vaultSession });
  await c.mutation(api.trips.setActive, { tripId: another, expectedSelectionRevision: 1, vaultSession });
  expect((await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).applied).toBe(false);
  const result = await c.mutation(api.trips.recoverNewPlannerDraft, { draftId, vaultSession });
  expect(await c.mutation(api.trips.recoverNewPlannerDraft, { draftId, vaultSession })).toEqual(result);
  expect((await c.query(api.trips.list, { vaultSession })).filter(t => t.active).map(t => t._id)).toEqual([another]);
});
it("serializes recovery against the original planner apply", async () => {
  const { c, vaultSession, draftId } = await fixture();
  const [recovered, original] = await Promise.all([
    c.mutation(api.trips.recoverNewPlannerDraft, { draftId, vaultSession }),
    c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession }),
  ]);
  expect(original.tripId).toBe(recovered.tripId);
  expect((await c.query(api.trips.list, { vaultSession })).filter(t => t.title === "Saved plan")).toHaveLength(1);
});
it("does not recover pending, existing-trip or invalid drafts", async () => {
  const { c, vaultSession, active } = await fixture();
  const pending = (await c.mutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: "b".repeat(64) })).draftId;
  const existing = (await c.mutation(internal.trips.beginPlannerDraft, { tripId: active, operationId: crypto.randomUUID(), requestFingerprint: "c".repeat(64) })).draftId;
  for (const draftId of [pending, existing]) await expect(c.mutation(api.trips.recoverNewPlannerDraft, { draftId, vaultSession })).rejects.toThrow();
});
it("keeps an invalid result for review without leaving a partial trip", async () => {
  const { c, vaultSession } = await fixture();
  const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: "d".repeat(64) })).draftId;
  await c.mutation(internal.trips.savePlannerDraft, { draftId, newTrip: { title: "Invalid result" }, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Stop", priceGbp: NaN }] }] });
  await expect(c.mutation(api.trips.recoverNewPlannerDraft, { draftId, vaultSession })).rejects.toThrow("priceGbp");
  expect((await c.query(api.trips.list, { vaultSession })).some(t => t.title === "Invalid result")).toBe(false);
  expect((await c.query(api.trips.listNewPlannerDrafts, { vaultSession })).find(d => d._id === draftId)?.state).toBe("ready");
});
