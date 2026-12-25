import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";
import { jsonToConvex } from "convex/values";
import type { Id } from "./_generated/dataModel";
const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());
async function fixture() {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, date: "2030-01-01", vaultSession });
  const itemId = await c.mutation(api.trips.addItem, { tripId, dayId, kind: "place", title: "Original stop", startTime: "12:00", vaultSession });
  await c.run(async ctx => { await ctx.db.patch(dayId, { weather: { special: NaN } }); await ctx.db.patch(itemId, { durationMin: 45, description: "Original details" }); });
  await c.mutation(api.trips.saveToCalendar, { tripId, vaultSession });
  const event = (await c.query(api.events.list, { vaultSession }))[0];
  const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: "a".repeat(64) })).draftId;
  await c.mutation(internal.trips.savePlannerDraft, { draftId, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Generated stop" }] }] });
  const review = (await c.query(api.trips.getPlannerReview, { draftId, vaultSession }))!;
  await c.mutation(api.trips.applyReviewedPlannerDraft, { draftId, expectedItineraryVersion: review.itineraryVersion, vaultSession });
  return { c, vaultSession, tripId, draftId, event };
}
it("restores item details and calendar identity without overwriting later calendar edits", async () => {
  const { c, vaultSession, tripId, draftId, event } = await fixture();
  await c.mutation(api.events.update, { id: event._id, expectedRevision: 0, title: "Later calendar edit", vaultSession });
  await expect(c.query(api.trips.getPlannerRestoreReview, { draftId })).rejects.toThrow("Vault authentication required");
  const review = (await c.query(api.trips.getPlannerRestoreReview, { draftId, vaultSession }))!;
  const args = { draftId, expectedItineraryVersion: review.itineraryVersion, operationId: "restore-operation-00001", vaultSession };
  await expect(c.mutation(api.trips.restoreReviewedPlannerSnapshot, { ...args, vaultSession: undefined })).rejects.toThrow("Vault authentication required");
  await c.mutation(api.trips.restoreReviewedPlannerSnapshot, args);
  await expect(c.mutation(api.trips.restoreReviewedPlannerSnapshot, { ...args, expectedItineraryVersion: "b".repeat(64) })).rejects.toThrow("different reviewed itinerary");
  const restored = (await c.query(api.trips.getFull, { tripId, vaultSession }))!;
  expect(restored.items).toMatchObject([{ title: "Original stop", durationMin: 45, description: "Original details" }]);
  expect(Number.isNaN(restored.days[0].weather.special)).toBe(true);
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultSession })).toMatchObject({ inserted: 0, needsReview: 1 });
  expect((await c.query(api.events.list, { vaultSession })).map(e => e.title)).toEqual(["Later calendar edit"]);
  await c.mutation(api.trips.updateItem, { itemId: restored.items[0]._id, patch: { title: "Later trip edit" }, vaultSession });
  await c.mutation(api.trips.restoreReviewedPlannerSnapshot, args);
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items[0].title).toBe("Later trip edit");
});
it("preserves a removed calendar event and rejects stale restore attempts", async () => {
  const { c, vaultSession, tripId, draftId, event } = await fixture();
  await c.mutation(api.events.remove, { id: event._id, expectedRevision: 0, vaultSession });
  const review = (await c.query(api.trips.getPlannerRestoreReview, { draftId, vaultSession }))!;
  const generated = (await c.query(api.trips.getFull, { tripId, vaultSession }))!.items[0];
  await c.mutation(api.trips.updateItem, { itemId: generated._id, patch: { title: "Newer edit" }, vaultSession });
  await expect(c.mutation(api.trips.restoreReviewedPlannerSnapshot, { draftId, expectedItineraryVersion: review.itineraryVersion, operationId: "restore-operation-00002", vaultSession })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items[0].title).toBe("Newer edit");
  const refreshed = (await c.query(api.trips.getPlannerRestoreReview, { draftId, vaultSession }))!;
  await c.mutation(api.trips.restoreReviewedPlannerSnapshot, { draftId, expectedItineraryVersion: refreshed.itineraryVersion, operationId: "restore-operation-00002", vaultSession });
  const saved = await c.run(ctx => ctx.db.get(draftId));
  expect((jsonToConvex(JSON.parse(saved!.beforeRestoreSnapshot!).data) as { items: { title: string }[] }).items[0].title).toBe("Newer edit");
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultSession })).toMatchObject({ inserted: 0, removed: 1 });
  expect(await c.query(api.events.list, { vaultSession })).toEqual([]);
});
it("does not silently restore a legacy lossy snapshot", async () => {
  const { c, vaultSession, tripId, draftId } = await fixture();
  await c.run(async ctx => { await ctx.db.patch(draftId, { reviewedSnapshot: JSON.stringify({ trip: { _id: tripId }, days: [], items: [] }) }); });
  await expect(c.query(api.trips.getPlannerRestoreReview, { draftId, vaultSession })).rejects.toThrow("manual review");
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items[0].title).toBe("Generated stop");
});
it("treats a special numeric value and null as different versions", async () => {
  const { c, vaultSession, tripId, draftId } = await fixture();
  const day = (await c.query(api.trips.getFull, { tripId, vaultSession }))!.days[0];
  await c.run(async ctx => { await ctx.db.patch(day._id, { weather: { special: NaN } }); });
  const review = (await c.query(api.trips.getPlannerRestoreReview, { draftId, vaultSession }))!;
  await c.run(async ctx => { await ctx.db.patch(day._id, { weather: { special: null } }); });
  await expect(c.mutation(api.trips.restoreReviewedPlannerSnapshot, { draftId, expectedItineraryVersion: review.itineraryVersion, operationId: "restore-operation-00003", vaultSession })).rejects.toThrow();
});
it("keeps calendar identity across repeated restores when the first export happens after restoration", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, date: "2030-01-01", vaultSession });
  await c.mutation(api.trips.addItem, { tripId, dayId, kind: "place", title: "Original stop", startTime: "12:00", vaultSession });
  const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: "a".repeat(64) })).draftId;
  await c.mutation(internal.trips.savePlannerDraft, { draftId, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Generated" }] }] });
  const review = (await c.query(api.trips.getPlannerReview, { draftId, vaultSession }))!;
  await c.mutation(api.trips.applyReviewedPlannerDraft, { draftId, expectedItineraryVersion: review.itineraryVersion, vaultSession });
  const secondDraft = await c.run(async ctx => {
    const first = (await ctx.db.get(draftId))!;
    return await ctx.db.insert("plannerDrafts", { operationId: crypto.randomUUID(), requestFingerprint: "b".repeat(64), kind: "existing", tripId, state: "applied", createdAt: 1, reviewedSnapshot: first.reviewedSnapshot });
  });
  const firstReview = (await c.query(api.trips.getPlannerRestoreReview, { draftId, vaultSession }))!;
  await c.mutation(api.trips.restoreReviewedPlannerSnapshot, { draftId, expectedItineraryVersion: firstReview.itineraryVersion, operationId: "restore-operation-00004", vaultSession });
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultSession })).toMatchObject({ inserted: 1 });
  const event = (await c.query(api.events.list, { vaultSession }))[0];
  await c.mutation(api.events.update, { id: event._id, expectedRevision: 0, title: "Later calendar edit", vaultSession });
  const secondReview = (await c.query(api.trips.getPlannerRestoreReview, { draftId: secondDraft, vaultSession }))!;
  await c.mutation(api.trips.restoreReviewedPlannerSnapshot, { draftId: secondDraft, expectedItineraryVersion: secondReview.itineraryVersion, operationId: "restore-operation-00005", vaultSession });
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultSession })).toMatchObject({ inserted: 0, needsReview: 1 });
  expect((await c.query(api.events.list, { vaultSession })).map(entry => entry.title)).toEqual(["Later calendar edit"]);
});
it("does not export two live items that claim the same calendar identity", async () => {
  const { c, vaultSession, tripId, draftId } = await fixture();
  const review = (await c.query(api.trips.getPlannerRestoreReview, { draftId, vaultSession }))!;
  await c.mutation(api.trips.restoreReviewedPlannerSnapshot, { draftId, expectedItineraryVersion: review.itineraryVersion, operationId: "restore-operation-00006", vaultSession });
  const restored = (await c.query(api.trips.getFull, { tripId, vaultSession }))!.items[0];
  await c.run(ctx => ctx.db.insert("tripItems", { tripId, dayId: restored.dayId, kind: "place", title: "Duplicate identity", sortOrder: 1, calendarItemId: restored.calendarItemId }));
  await expect(c.mutation(api.trips.saveToCalendar, { tripId, vaultSession })).rejects.toThrow("identities need review");
  expect(await c.query(api.events.list, { vaultSession })).toHaveLength(1);
});

type TestConvex = ReturnType<typeof convexTest>;
async function legacySnapshot(c: TestConvex, tripId: Id<"trips">): Promise<string> {
  return await c.run(async ctx => {
    const trip = (await ctx.db.get(tripId))!;
    const days = await ctx.db.query("tripDays").withIndex("by_trip", q => q.eq("tripId", tripId)).collect();
    const items = await ctx.db.query("tripItems").withIndex("by_trip", q => q.eq("tripId", tripId)).collect();
    days.sort((a, b) => a._id.localeCompare(b._id));
    items.sort((a, b) => a._id.localeCompare(b._id));
    return JSON.stringify({ trip, days, items });
  });
}
async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function legacyFixture() {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Legacy trip", vaultSession });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, date: "2030-01-01", vaultSession });
  const itemId = await c.mutation(api.trips.addItem, { tripId, dayId, kind: "place", title: "Original stop", startTime: "12:00", vaultSession });
  const draftId = (await c.mutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: "a".repeat(64) })).draftId;
  await c.mutation(internal.trips.savePlannerDraft, { draftId, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Generated stop" }] }] });
  return { c, vaultSession, tripId, dayId, itemId, draftId };
}
it("applies a draft whose legacy baseSnapshot matches the current itinerary", async () => {
  const { c, vaultSession, tripId, draftId } = await legacyFixture();
  const legacy = await legacySnapshot(c, tripId);
  await c.run(async ctx => { await ctx.db.patch(draftId, { baseSnapshot: legacy }); });
  expect(await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).toEqual({ applied: true, tripId });
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items.map(item => item.title)).toEqual(["Generated stop"]);
});
it("conflicts a draft whose legacy baseSnapshot differs from the current itinerary", async () => {
  const { c, vaultSession, tripId, draftId } = await legacyFixture();
  const legacy = JSON.parse(await legacySnapshot(c, tripId));
  legacy.trip.title = "Different trip";
  await c.run(async ctx => { await ctx.db.patch(draftId, { baseSnapshot: JSON.stringify(legacy) }); });
  expect(await c.mutation(api.trips.applyPlannerDraft, { draftId, vaultSession })).toEqual({ applied: false, tripId });
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items.map(item => item.title)).toEqual(["Original stop"]);
  expect((await c.run(ctx => ctx.db.get(draftId)))!.state).toBe("conflict");
});
it("accepts a legacy expectedItineraryVersion for replaceItinerary only while the itinerary is unchanged", async () => {
  const { c, vaultSession, tripId } = await legacyFixture();
  const legacyHash = await sha256(await legacySnapshot(c, tripId));
  const days = [{ dayIndex: 0, items: [{ kind: "place", title: "Replacement stop" }] }];
  await c.mutation(api.trips.replaceItinerary, { tripId, days, expectedItineraryVersion: legacyHash, vaultSession });
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items.map(item => item.title)).toEqual(["Replacement stop"]);
  await expect(c.mutation(api.trips.replaceItinerary, { tripId, days, expectedItineraryVersion: legacyHash, vaultSession })).rejects.toThrow();
});
it("accepts a legacy expectedItineraryVersion for reviewed apply only while the itinerary is unchanged", async () => {
  const { c, vaultSession, tripId, draftId } = await legacyFixture();
  const legacyHash = await sha256(await legacySnapshot(c, tripId));
  await c.mutation(api.trips.applyReviewedPlannerDraft, { draftId, expectedItineraryVersion: legacyHash, vaultSession });
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items.map(item => item.title)).toEqual(["Generated stop"]);

  const second = await legacyFixture();
  const staleLegacyHash = await sha256(await legacySnapshot(second.c, second.tripId));
  await second.c.mutation(api.trips.updateItem, { itemId: second.itemId, patch: { title: "Later edit" }, vaultSession: second.vaultSession });
  await expect(second.c.mutation(api.trips.applyReviewedPlannerDraft, { draftId: second.draftId, expectedItineraryVersion: staleLegacyHash, vaultSession: second.vaultSession })).rejects.toThrow();
  expect((await second.c.query(api.trips.getFull, { tripId: second.tripId, vaultSession: second.vaultSession }))!.items.map(item => item.title)).toEqual(["Later edit"]);
});
it("rejects a competing restore operationId after another restore already succeeded", async () => {
  const { c, vaultSession, tripId, draftId } = await fixture();
  const review = (await c.query(api.trips.getPlannerRestoreReview, { draftId, vaultSession }))!;
  const opA = "restore-operation-compete-A1", opB = "restore-operation-compete-B1";
  await c.mutation(api.trips.restoreReviewedPlannerSnapshot, { draftId, expectedItineraryVersion: review.itineraryVersion, operationId: opA, vaultSession });
  const afterA = (await c.query(api.trips.getFull, { tripId, vaultSession }))!;
  await expect(c.mutation(api.trips.restoreReviewedPlannerSnapshot, { draftId, expectedItineraryVersion: review.itineraryVersion, operationId: opB, vaultSession }))
    .rejects.toThrow("This saved itinerary has already been restored");
  const afterRejected = (await c.query(api.trips.getFull, { tripId, vaultSession }))!;
  expect(afterRejected.items.map(item => item.title)).toEqual(afterA.items.map(item => item.title));
  await c.mutation(api.trips.updateItem, { itemId: afterA.items[0]._id, patch: { title: "Edit after restore A" }, vaultSession });
  const refreshed = (await c.query(api.trips.getPlannerRestoreReview, { draftId, vaultSession }))!;
  await expect(c.mutation(api.trips.restoreReviewedPlannerSnapshot, { draftId, expectedItineraryVersion: refreshed.itineraryVersion, operationId: opB, vaultSession }))
    .rejects.toThrow("This saved itinerary has already been restored");
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.items.map(item => item.title)).toEqual(["Edit after restore A"]);
  expect((await c.run(ctx => ctx.db.get(draftId)))!.restoreOperationId).toBe(opA);
});
