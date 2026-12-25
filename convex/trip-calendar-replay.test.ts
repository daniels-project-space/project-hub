import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
const modules = import.meta.glob("./**/*.*s"), vaultToken = "r".repeat(40);
beforeEach(() => vi.stubEnv("VAULT_ROOT_TOKEN", vaultToken));
afterEach(() => vi.unstubAllEnvs());
it("exports an itinerary item once without overwriting calendar edits or restoring deleted events", async () => {
  const c = convexTest(schema, modules);
  const { tripId, dayId, itemId } = await c.run(async ctx => {
    const tripId = await ctx.db.insert("trips", { title: "Synthetic trip", createdAt: 1 });
    const dayId = await ctx.db.insert("tripDays", { tripId, dayIndex: 0, date: "2030-01-01" });
    const itemId = await ctx.db.insert("tripItems", { tripId, dayId, sortOrder: 0, kind: "place", title: "Synthetic visit", startTime: "12:00" });
    return { tripId, dayId, itemId };
  });
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultToken })).toMatchObject({ inserted: 1 });
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultToken })).toMatchObject({ inserted: 0 });
  const [event] = await c.query(api.events.list, { vaultToken });
  await c.mutation(api.trips.updateItem, { itemId, patch: { title: "Updated itinerary" }, vaultToken });
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultToken })).toMatchObject({ inserted: 0, needsReview: 1 });
  expect((await c.query(api.events.list, { vaultToken }))[0].title).toBe("Synthetic visit");
  await c.mutation(api.trips.updateItem, { itemId, patch: { title: "Synthetic visit" }, vaultToken });
  await c.mutation(api.events.update, { id: event._id, expectedRevision: 0, title: "Owner edit", vaultToken });
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultToken })).toMatchObject({ inserted: 0, needsReview: 1 });
  expect((await c.query(api.events.list, { vaultToken }))[0].title).toBe("Owner edit");
  await c.mutation(api.events.remove, { id: event._id, expectedRevision: 1, vaultToken });
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultToken })).toMatchObject({ inserted: 0, removed: 1 });
  expect(await c.query(api.events.list, { vaultToken })).toEqual([]);
  await c.run(ctx => ctx.db.insert("tripItems", { tripId, dayId, sortOrder: 1, kind: "place", title: "New visit", startTime: "13:00" }));
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultToken })).toMatchObject({ inserted: 1, removed: 1 });
  expect((await c.query(api.events.list, { vaultToken })).map(row => row.title)).toEqual(["New visit"]);
});
it("does not silently duplicate an indistinguishable legacy trip event", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.run(async ctx => {
    const tripId = await ctx.db.insert("trips", { title: "Synthetic trip", createdAt: 1 });
    const dayId = await ctx.db.insert("tripDays", { tripId, dayIndex: 0, date: "2030-01-01" });
    await ctx.db.insert("tripItems", { tripId, dayId, sortOrder: 0, kind: "place", title: "Synthetic visit", startTime: "12:00" });
    await ctx.db.insert("events", { title: "Synthetic visit", start: Date.parse("2030-01-01T12:00:00Z"), allDay: false, color: "brass", source: "trip", notes: "Owner notes" });
    return tripId;
  });
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultToken })).toMatchObject({ inserted: 0, needsReview: 1 });
  const events = await c.query(api.events.list, { vaultToken });
  expect(events).toHaveLength(1);
  expect(events[0].notes).toBe("Owner notes");
});
it("reports undated items instead of silently omitting them", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.run(async ctx => {
    const tripId = await ctx.db.insert("trips", { title: "Undated fixture", createdAt: 1 });
    const dayId = await ctx.db.insert("tripDays", { tripId, dayIndex: 0 });
    await ctx.db.insert("tripItems", { tripId, dayId, sortOrder: 0, kind: "place", title: "Undated visit" });
    return tripId;
  });
  expect(await c.mutation(api.trips.saveToCalendar, { tripId, vaultToken })).toMatchObject({ inserted: 0, undated: 1 });
  expect(await c.query(api.events.list, { vaultToken })).toEqual([]);
});
