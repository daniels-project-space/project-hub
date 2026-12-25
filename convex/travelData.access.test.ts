import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());

describe("private travel data authorization", () => {
  it("rejects anonymous access to every trip and trip-extra entry path", async () => {
    const c = convexTest(schema, modules);
    const ids = await c.run(async (ctx) => {
      const tripId = await ctx.db.insert("trips", { title: "Fixture", createdAt: 1 });
      const dayId = await ctx.db.insert("tripDays", { tripId, dayIndex: 0 });
      return { tripId, dayId,
        itemId: await ctx.db.insert("tripItems", { tripId, dayId, kind: "place", title: "Fixture", sortOrder: 0 }),
        todoId: await ctx.db.insert("tripTodos", { tripId, text: "Fixture", done: false, position: 0, createdAt: 1 }),
        legId: await ctx.db.insert("tripLegs", { tripId, city: "Fixture", order: 0 }),
        flightId: await ctx.db.insert("tripFlights", { tripId, segments: [], order: 0 }),
        stayId: await ctx.db.insert("tripStays", { tripId, name: "Fixture", createdAt: 1 }),
      };
    });
    const { tripId, dayId, itemId, todoId, legId, flightId, stayId } = ids;
    const reads = [[api.trips.list, {}], [api.trips.getBudget, { tripId }], [api.trips.getItineraryVersion, { tripId }], [api.trips.getFull, { tripId }],
      [api.tripExtras.listTodos, { tripId }], [api.tripExtras.getTodosState, { tripId }], [api.tripExtras.listLegs, { tripId }],
      [api.tripExtras.listFlights, { tripId }], [api.tripExtras.listStays, { tripId }]] as const;
    const writes = [
      [api.trips.create, { title: "Injected" }], [api.trips.update, { tripId, patch: {} }], [api.trips.remove, { tripId }],
      [api.trips.setActive, { tripId }], [api.trips.addDay, { tripId, dayIndex: 1 }],
      [api.trips.addItem, { tripId, dayId, kind: "place", title: "Injected" }], [api.trips.updateItem, { itemId, patch: {} }],
      [api.trips.removeItem, { itemId }], [api.trips.reorderItems, { dayId, orderedItemIds: [itemId] }],
      [api.trips.setItemStatus, { itemId, status: "done" }], [api.trips.saveToCalendar, { tripId }],
      [api.trips.replaceItinerary, { tripId, days: [] }],
      [api.tripExtras.addTodo, { tripId, text: "Injected" }], [api.tripExtras.toggleTodo, { todoId }],
      [api.tripExtras.removeTodo, { todoId }], [api.tripExtras.reorderTodos, { tripId, orderedIds: [todoId] }],
      [api.tripExtras.addLeg, { tripId, city: "Injected" }], [api.tripExtras.updateLeg, { legId, patch: {} }],
      [api.tripExtras.applyLegRoute, { tripId, previousLegId: legId, legId, expectedPreviousRevision: 0, expectedRevision: 0, mode: "car", route: { duration: "synthetic", distance: "synthetic", polyline: "synthetic" } }],
      [api.tripExtras.removeLeg, { legId }], [api.tripExtras.reorderLegs, { tripId, orderedIds: [legId] }],
      [api.tripExtras.addFlight, { tripId, segments: [] }], [api.tripExtras.updateFlight, { flightId, segments: [] }],
      [api.tripExtras.removeFlight, { flightId }], [api.tripExtras.setStayLocked, { stayId, locked: true }],
      [api.tripExtras.saveStay, { tripId, name: "Injected" }], [api.tripExtras.removeStay, { stayId }],
      [api.tripExtras.setStaySaved, { stayId, saved: true }],
    ] as const;
    for (const [fn, args] of reads) await expect(c.query(fn as never, args as never)).rejects.toThrow("Vault authentication required");
    await expect(c.query(api.travelCache.getCachedStays, { city: "Fixture", checkIn: "2030-01-01", checkOut: "2030-01-02" })).rejects.toThrow("Vault authentication required");
    for (const [fn, args] of writes) await expect(c.mutation(fn as never, args as never)).rejects.toThrow("Vault authentication required");
    expect(await c.run(async (ctx) => ctx.db.get(tripId))).toMatchObject({ title: "Fixture" });
  });

  it("allows owner CRUD without persisting credentials", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const tripId = await c.mutation(api.trips.create, { title: "Owner fixture", vaultSession });
    const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
    const itemId = await c.mutation(api.trips.addItem, { tripId, dayId, kind: "place", title: "Fixture", vaultSession });
    const legId = await c.mutation(api.tripExtras.addLeg, { tripId, city: "Fixture", operationId: "synthetic-leg-fixture-001", vaultSession });
    const stayId = await c.mutation(api.tripExtras.saveStay, { tripId, name: "Fixture", vaultSession });
    for (const row of [await c.run(async (ctx) => ctx.db.get(tripId)), await c.run(async (ctx) => ctx.db.get(dayId)), await c.run(async (ctx) => ctx.db.get(itemId)), await c.run(async (ctx) => ctx.db.get(legId)), await c.run(async (ctx) => ctx.db.get(stayId))]) {
      expect(row).not.toHaveProperty("vaultSession");
    }
    expect((await c.query(api.trips.getFull, { tripId, vaultSession }))?.trip.title).toBe("Owner fixture");
    expect(await c.query(api.travelCache.getCachedStays, { city: "Fixture", checkIn: "2030-01-01", checkOut: "2030-01-02", vaultSession })).toBeNull();
    await c.mutation(api.trips.remove, { tripId, vaultSession });
  });

  it("enforces explicit worker scope and write permission for travel data", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const reader = "r".repeat(40), writer = "w".repeat(40), wildcard = "z".repeat(40), travelOnly = "t".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, services, canWrite] of [["reader", reader, ["project-hub-data"], false], ["writer", writer, ["project-hub-data"], true], ["wildcard", wildcard, ["*"], true], ["travel-only", travelOnly, ["project-hub-travel-actions"], true]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite, active: true, createdAt: 1, updatedAt: 1 });
      }
    });
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    expect((await c.query(api.trips.list, { vaultToken: reader })).length).toBe(1);
    for (const vaultToken of [reader, wildcard, travelOnly, "invalid"]) {
      await expect(c.mutation(api.trips.remove, { tripId, vaultToken })).rejects.toThrow();
    }
    for (const vaultToken of [wildcard, travelOnly, "invalid"]) {
      await expect(c.query(api.trips.list, { vaultToken })).rejects.toThrow();
    }
    await expect(c.query(api.trips.list, { vaultToken: writer, vaultSession })).rejects.toThrow("exactly one");
    await c.mutation(api.trips.update, { tripId, patch: { title: "Updated" }, expectedMetadataRevision: 0, vaultToken: writer });
    expect((await c.query(api.trips.getFull, { tripId, vaultSession }))?.trip.title).toBe("Updated");
  });
});
