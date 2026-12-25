import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";
import { jsonToConvex } from "convex/values";
const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());
async function fixture() {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
  const itemId = await c.mutation(api.trips.addItem, { tripId, dayId, kind: "place", title: "Original stop", vaultSession });
  const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: "a".repeat(64) })).draftId;
  await c.mutation(internal.trips.savePlannerDraft, { draftId, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Generated stop" }] }] });
  return { c, vaultSession, tripId, itemId, draftId };
}
it("keeps later edits when the reviewed itinerary becomes stale", async () => {
  const { c, vaultSession, tripId, itemId, draftId } = await fixture();
  await expect(c.query(api.trips.getPlannerReview, { draftId })).rejects.toThrow("Vault authentication required");
  const review = (await c.query(api.trips.getPlannerReview, { draftId, vaultSession }))!;
  expect(review.current.items.map(item => item.title)).toEqual(["Original stop"]);
  await c.mutation(api.trips.updateItem, { itemId, patch: { title: "Later owner edit" }, vaultSession });
  await expect(c.mutation(api.trips.applyReviewedPlannerDraft, { draftId, expectedItineraryVersion: review.itineraryVersion, vaultSession })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items.map(item => item.title)).toEqual(["Later owner edit"]);
});
it("applies a freshly reviewed proposal once and never reapplies on retry", async () => {
  const { c, vaultSession, tripId, draftId } = await fixture();
  const review = (await c.query(api.trips.getPlannerReview, { draftId, vaultSession }))!;
  const args = { draftId, expectedItineraryVersion: review.itineraryVersion, vaultSession };
  await expect(c.mutation(api.trips.applyReviewedPlannerDraft, { draftId, expectedItineraryVersion: review.itineraryVersion })).rejects.toThrow("Vault authentication required");
  const [a, b] = await Promise.all([c.mutation(api.trips.applyReviewedPlannerDraft, args), c.mutation(api.trips.applyReviewedPlannerDraft, args)]);
  expect(a).toEqual({ tripId }); expect(b).toEqual(a);
  const item = (await c.query(api.trips.getFull, { tripId, vaultSession }))!.items[0];
  expect(item.title).toBe("Generated stop");
  const saved = await c.run(ctx => ctx.db.get(draftId));
  expect((jsonToConvex(JSON.parse(saved!.reviewedSnapshot!).data) as { items: { title: string }[] }).items.map(entry => entry.title)).toEqual(["Original stop"]);
  await c.mutation(api.trips.updateItem, { itemId: item._id, patch: { title: "Later edit" }, vaultSession });
  expect(await c.mutation(api.trips.applyReviewedPlannerDraft, args)).toEqual(a);
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items[0].title).toBe("Later edit");
});
it("cannot apply a missing, pending, new-trip or deleted target", async () => {
  const { c, vaultSession, tripId, draftId } = await fixture();
  const review = (await c.query(api.trips.getPlannerReview, { draftId, vaultSession }))!;
  await c.mutation(api.trips.remove, { tripId, vaultSession });
  await expect(c.mutation(api.trips.applyReviewedPlannerDraft, { draftId, expectedItineraryVersion: review.itineraryVersion, vaultSession })).rejects.toThrow();
  const pending = (await c.mutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: "b".repeat(64) })).draftId;
  await expect(c.mutation(api.trips.applyReviewedPlannerDraft, { draftId: pending, expectedItineraryVersion: review.itineraryVersion, vaultSession })).rejects.toThrow();
});
