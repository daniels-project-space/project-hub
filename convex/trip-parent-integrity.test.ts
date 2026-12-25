import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
const modules = import.meta.glob("./**/*.*s"), vaultToken = "r".repeat(40);
beforeEach(() => vi.stubEnv("VAULT_ROOT_TOKEN", vaultToken));
afterEach(() => vi.unstubAllEnvs());
it("rejects items linked to a different trip's day without altering either itinerary", async () => {
  const c = convexTest(schema, modules);
  const a = await c.mutation(api.trips.create, { title: "A", vaultToken });
  const b = await c.mutation(api.trips.create, { title: "B", vaultToken });
  const dayId = await c.mutation(api.trips.addDay, { tripId: b, dayIndex: 0, vaultToken });
  await expect(c.mutation(api.trips.addItem, { tripId: a, dayId, title: "Wrong trip", kind: "place", vaultToken })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId: a, vaultToken }))!.items).toHaveLength(0);
  expect((await c.query(api.trips.getFull, { tripId: b, vaultToken }))!.items).toHaveLength(0);
});
it("rejects all child creation entry paths after their parent trip is deleted", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Deleted trip", vaultToken });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultToken });
  const expectedItineraryVersion = (await c.query(api.trips.getItineraryVersion, { tripId, vaultToken }))!;
  await c.mutation(api.trips.remove, { tripId, vaultToken });
  const calls = [
    [api.trips.addDay, { tripId, dayIndex: 1, vaultToken }],
    [api.trips.addItem, { tripId, dayId, title: "Item", kind: "place", vaultToken }],
    [api.trips.replaceItinerary, { tripId, expectedItineraryVersion, days: [{ dayIndex: 0, items: [{ title: "Item", kind: "place" }] }], vaultToken }],
    [api.trips.saveToCalendar, { tripId, vaultToken }],
    [api.tripExtras.addLeg, { tripId, city: "City", operationId: "synthetic-leg-parent-0001", vaultToken }],
    [api.tripExtras.addFlight, { tripId, segments: [], vaultToken }],
    [api.tripExtras.saveStay, { tripId, name: "Stay", vaultToken }],
    [api.tripExtras.addTodo, { tripId, text: "Task", operationId: "fixture-operation-123456", expectedRevision: 0, vaultToken }],
  ] as const;
  const results = [];
  for (const [fn, args] of calls) {
    try { await c.mutation(fn as never, args as never); results.push("fulfilled"); } catch { results.push("rejected"); }
  }
  expect(results).toEqual(calls.map(() => "rejected"));
  const rows = await c.run(async ctx => Promise.all((["tripDays", "tripItems", "tripLegs", "tripFlights", "tripStays", "tripTodos"] as const).map(table => ctx.db.query(table).withIndex("by_trip", q => q.eq("tripId", tripId)).collect())));
  expect(rows.every(group => group.length === 0)).toBe(true);
});
