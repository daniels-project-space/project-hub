import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
const modules = import.meta.glob("./**/*.*s"), vaultToken = "r".repeat(40);
beforeEach(() => vi.stubEnv("VAULT_ROOT_TOKEN", vaultToken));
afterEach(() => vi.unstubAllEnvs());
it("preserves a newer itinerary order and allows a safe exact replay", async () => {
  const c = convexTest(schema, modules), tripId = await c.mutation(api.trips.create, { title: "Synthetic", vaultToken });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultToken });
  const ids = []; for (const title of ["A", "B", "C"]) ids.push(await c.mutation(api.trips.addItem, { tripId, dayId, title, kind: "place", vaultToken }));
  const reorder = (orderedItemIds: typeof ids, expectedOrderedItemIds?: typeof ids) => c.mutation(api.trips.reorderItems as never, { dayId, orderedItemIds, ...(expectedOrderedItemIds ? { expectedOrderedItemIds } : {}), vaultToken } as never);
  await reorder([ids[2], ids[1], ids[0]], ids);
  await expect(reorder([ids[1], ids[0], ids[2]], ids)).rejects.toThrow();
  await expect(reorder([ids[2], ids[1], ids[0]], ids)).resolves.toBeNull();
  await expect(reorder(ids)).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.items.map(i => i._id)).toEqual([ids[2], ids[1], ids[0]]);
});
it("rejects partial, duplicate and foreign-day order lists without altering either day", async () => {
  const c = convexTest(schema, modules), tripId = await c.mutation(api.trips.create, { title: "Synthetic", vaultToken });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultToken });
  const otherDay = await c.mutation(api.trips.addDay, { tripId, dayIndex: 1, vaultToken });
  const a = await c.mutation(api.trips.addItem, { tripId, dayId, title: "A", kind: "place", vaultToken });
  const b = await c.mutation(api.trips.addItem, { tripId, dayId, title: "B", kind: "place", vaultToken });
  const foreign = await c.mutation(api.trips.addItem, { tripId, dayId: otherDay, title: "Other", kind: "place", vaultToken });
  for (const orderedItemIds of [[a], [a, a], [a, foreign]]) {
    await expect(c.mutation(api.trips.reorderItems as never, { dayId, orderedItemIds, expectedOrderedItemIds: [a, b], vaultToken } as never)).rejects.toThrow();
  }
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.items.map(i => i._id)).toEqual([a, b, foreign]);
});
it("does not let an unversioned older screen overwrite a newer order", async () => {
  const c = convexTest(schema, modules), tripId = await c.mutation(api.trips.create, { title: "Synthetic", vaultToken });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultToken });
  const a = await c.mutation(api.trips.addItem, { tripId, dayId, title: "A", kind: "place", vaultToken });
  const b = await c.mutation(api.trips.addItem, { tripId, dayId, title: "B", kind: "place", vaultToken });
  await c.run(async ctx => { await ctx.db.patch(a, { sortOrder: 1 }); await ctx.db.patch(b, { sortOrder: 0 }); });
  await expect(c.mutation(api.trips.reorderItems, { dayId, orderedItemIds: [a, b], vaultToken })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.items.map(i => i._id)).toEqual([b, a]);
});
it("does not allow a generic item patch to bypass the order guard", async () => {
  const c = convexTest(schema, modules), tripId = await c.mutation(api.trips.create, { title: "Synthetic", vaultToken });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultToken });
  const a = await c.mutation(api.trips.addItem, { tripId, dayId, title: "A", kind: "place", vaultToken });
  const b = await c.mutation(api.trips.addItem, { tripId, dayId, title: "B", kind: "place", vaultToken });
  await expect(c.mutation(api.trips.updateItem, { itemId: a, patch: { sortOrder: 50, title: "Changed" }, vaultToken })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.items.map(i => [i._id, i.title])).toEqual([[a, "A"], [b, "B"]]);
});
it("does not allow an unversioned whole-itinerary replacement to erase a newer edit", async () => {
  const c = convexTest(schema, modules), tripId = await c.mutation(api.trips.create, { title: "Synthetic", vaultToken });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultToken });
  await c.mutation(api.trips.addItem, { tripId, dayId, title: "Newer edit", kind: "place", vaultToken });
  await expect(c.mutation(api.trips.replaceItinerary, { tripId, days: [{ dayIndex: 0, items: [{ title: "Older plan", kind: "place" }] }], vaultToken })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.items.map(i => i.title)).toEqual(["Newer edit"]);
});
it("fences whole-plan replacement against a newer reorder and rejects replay", async () => {
  const c = convexTest(schema, modules), tripId = await c.mutation(api.trips.create, { title: "Synthetic", vaultToken });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultToken });
  const a = await c.mutation(api.trips.addItem, { tripId, dayId, title: "A", kind: "place", vaultToken });
  const b = await c.mutation(api.trips.addItem, { tripId, dayId, title: "B", kind: "place", vaultToken });
  const oldVersion = (await c.query(api.trips.getItineraryVersion, { tripId, vaultToken }))!;
  await c.mutation(api.trips.reorderItems, { dayId, orderedItemIds: [b, a], expectedOrderedItemIds: [a, b], vaultToken });
  const replacement = { tripId, days: [{ dayIndex: 0, items: [{ title: "Replacement", kind: "place" }] }], vaultToken };
  await expect(c.mutation(api.trips.replaceItinerary, { ...replacement, expectedItineraryVersion: oldVersion })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.items.map(i => i.title)).toEqual(["B", "A"]);
  const fresh = (await c.query(api.trips.getItineraryVersion, { tripId, vaultToken }))!;
  await c.mutation(api.trips.replaceItinerary, { ...replacement, expectedItineraryVersion: fresh });
  await expect(c.mutation(api.trips.replaceItinerary, { ...replacement, expectedItineraryVersion: fresh })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.items.map(i => i.title)).toEqual(["Replacement"]);
});
it("uses the same deterministic order for legacy items with tied positions", async () => {
  const c = convexTest(schema, modules), tripId = await c.mutation(api.trips.create, { title: "Synthetic", vaultToken });
  const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultToken });
  await c.run(async ctx => {
    await ctx.db.insert("tripItems", { tripId, dayId, title: "A", kind: "place", sortOrder: 0 });
    await ctx.db.insert("tripItems", { tripId, dayId, title: "B", kind: "place", sortOrder: 0 });
  });
  const expectedOrderedItemIds = (await c.query(api.trips.getFull, { tripId, vaultToken }))!.items.map(item => item._id);
  const orderedItemIds = [...expectedOrderedItemIds].reverse();
  await c.mutation(api.trips.reorderItems, { dayId, orderedItemIds, expectedOrderedItemIds, vaultToken });
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.items.map(item => item._id)).toEqual(orderedItemIds);
});
