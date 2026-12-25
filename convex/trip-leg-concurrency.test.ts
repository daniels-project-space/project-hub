import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";
const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());

async function fixture() {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession });
  const a = await c.mutation(api.tripExtras.addLeg, { tripId, operationId: "synthetic-leg-A-000000", city: "A", lat: 1, lng: 2, vaultSession });
  const b = await c.mutation(api.tripExtras.addLeg, { tripId, operationId: "synthetic-leg-B-000000", city: "B", lat: 3, lng: 4, vaultSession });
  const d = await c.mutation(api.tripExtras.addLeg, { tripId, operationId: "synthetic-leg-C-000000", city: "C", lat: 5, lng: 6, vaultSession });
  return { c, vaultSession, tripId, a, b, d };
}
const route = { duration: "20 min", distance: "5 km", polyline: "synthetic" };

describe("trip leg stale writes", () => {
  it("rejects an older route after a newer mode and applies the current one", async () => {
    const { c, vaultSession, tripId, a, b } = await fixture();
    await c.mutation(api.tripExtras.updateLeg, { legId: b, expectedRevision: 0, patch: { transportMode: "car" }, vaultSession });
    await c.mutation(api.tripExtras.updateLeg, { legId: b, expectedRevision: 1, patch: { transportMode: "train" }, vaultSession });
    await expect(c.mutation(api.tripExtras.applyLegRoute, { tripId, previousLegId: a, legId: b, expectedPreviousRevision: 0, expectedRevision: 1, mode: "car", route, vaultSession })).rejects.toThrow();
    let leg = (await c.query(api.tripExtras.listLegs, { tripId, vaultSession }))[1];
    expect(leg.transportMode).toBe("train"); expect(leg.routeDurationText).toBeUndefined();
    await c.mutation(api.tripExtras.applyLegRoute, { tripId, previousLegId: a, legId: b, expectedPreviousRevision: 0, expectedRevision: 2, mode: "train", route, vaultSession });
    leg = (await c.query(api.tripExtras.listLegs, { tripId, vaultSession }))[1];
    expect(leg.routeDurationText).toBe("20 min"); expect(leg.revision).toBe(3);
  });
  it("rejects a stale route even after the mode changes away and back", async () => {
    const { c, vaultSession, tripId, a, b } = await fixture();
    await c.mutation(api.tripExtras.updateLeg, { legId: b, expectedRevision: 0, patch: { transportMode: "car" }, vaultSession });
    await c.mutation(api.tripExtras.updateLeg, { legId: b, expectedRevision: 1, patch: { transportMode: "train" }, vaultSession });
    await c.mutation(api.tripExtras.updateLeg, { legId: b, expectedRevision: 2, patch: { transportMode: "car" }, vaultSession });
    await expect(c.mutation(api.tripExtras.applyLegRoute, { tripId, previousLegId: a, legId: b, expectedPreviousRevision: 0, expectedRevision: 1, mode: "car", route, vaultSession })).rejects.toThrow();
    const leg = (await c.query(api.tripExtras.listLegs, { tripId, vaultSession }))[1];
    expect(leg.transportMode).toBe("car"); expect(leg.routeDurationText).toBeUndefined();
  });
  it("invalidates an in-flight route when the stop order changes", async () => {
    const { c, vaultSession, tripId, a, b, d } = await fixture();
    await c.mutation(api.tripExtras.updateLeg, { legId: b, expectedRevision: 0, patch: { transportMode: "car" }, vaultSession });
    await c.mutation(api.tripExtras.reorderLegs, { tripId, orderedIds: [a, d, b], expectedOrderedIds: [a, b, d], vaultSession });
    await expect(c.mutation(api.tripExtras.applyLegRoute, { tripId, previousLegId: a, legId: b, expectedPreviousRevision: 0, expectedRevision: 1, mode: "car", route, vaultSession })).rejects.toThrow();
    const legs = await c.query(api.tripExtras.listLegs, { tripId, vaultSession });
    expect(legs.map(l => l._id)).toEqual([a, d, b]); expect(legs[2].routeDurationText).toBeUndefined();
  });
  it("rejects stale predecessor and clears dependent route when its location changes", async () => {
    const { c, vaultSession, tripId, a, b } = await fixture();
    await c.mutation(api.tripExtras.updateLeg, { legId: b, expectedRevision: 0, patch: { transportMode: "car" }, vaultSession });
    await c.mutation(api.tripExtras.applyLegRoute, { tripId, previousLegId: a, legId: b, expectedPreviousRevision: 0, expectedRevision: 1, mode: "car", route, vaultSession });
    await c.mutation(api.tripExtras.updateLeg, { legId: a, expectedRevision: 0, patch: { lat: 9 }, vaultSession });
    const leg = (await c.query(api.tripExtras.listLegs, { tripId, vaultSession }))[1];
    expect(leg.routeDurationText).toBeUndefined(); expect(leg.revision).toBe(3);
    await expect(c.mutation(api.tripExtras.applyLegRoute, { tripId, previousLegId: a, legId: b, expectedPreviousRevision: 0, expectedRevision: 2, mode: "car", route, vaultSession })).rejects.toThrow();
  });
  it("fences partial, stale and duplicate reorder requests and preserves safe exact replay", async () => {
    const { c, vaultSession, tripId, a, b, d } = await fixture();
    await expect(c.mutation(api.tripExtras.reorderLegs, { tripId, orderedIds: [a, b], expectedOrderedIds: [a, b, d], vaultSession })).rejects.toThrow();
    await expect(c.mutation(api.tripExtras.reorderLegs, { tripId, orderedIds: [a, a, d], expectedOrderedIds: [a, b, d], vaultSession })).rejects.toThrow();
    await c.mutation(api.tripExtras.reorderLegs, { tripId, orderedIds: [b, a, d], expectedOrderedIds: [a, b, d], vaultSession });
    await c.mutation(api.tripExtras.reorderLegs, { tripId, orderedIds: [b, a, d], expectedOrderedIds: [a, b, d], vaultSession });
    await expect(c.mutation(api.tripExtras.reorderLegs, { tripId, orderedIds: [d, a, b], expectedOrderedIds: [a, b, d], vaultSession })).rejects.toThrow();
    expect((await c.query(api.tripExtras.listLegs, { tripId, vaultSession })).map(x => x._id)).toEqual([b, a, d]);
  });
  it("does not allow direct route/order patches or unversioned writes", async () => {
    const { c, vaultSession, tripId, a } = await fixture();
    for (const patch of [{ order: 4 }, { routeDurationText: "old" }, { routeDistanceText: "old" }, { routePolyline: "old" }]) {
      await expect(c.mutation(api.tripExtras.updateLeg, { legId: a, expectedRevision: 0, patch, vaultSession })).rejects.toThrow();
    }
    await expect(c.mutation(api.tripExtras.updateLeg, { legId: a, patch: { city: "Old" }, vaultSession })).rejects.toThrow();
    await expect(c.mutation(api.tripExtras.removeLeg, { legId: a, vaultSession })).rejects.toThrow();
    await expect(c.mutation(api.tripExtras.reorderLegs, { tripId, orderedIds: [a], vaultSession })).rejects.toThrow();
  });
  it("invalidates a successor route on removal and rejects stale deletion", async () => {
    const { c, vaultSession, tripId, a, b, d } = await fixture();
    await c.mutation(api.tripExtras.updateLeg, { legId: d, expectedRevision: 0, patch: { transportMode: "train" }, vaultSession });
    await c.mutation(api.tripExtras.applyLegRoute, { tripId, previousLegId: b, legId: d, expectedPreviousRevision: 0, expectedRevision: 1, mode: "train", route, vaultSession });
    await c.mutation(api.tripExtras.updateLeg, { legId: b, expectedRevision: 0, patch: { city: "Updated" }, vaultSession });
    await expect(c.mutation(api.tripExtras.removeLeg, { legId: b, expectedRevision: 0, vaultSession })).rejects.toThrow();
    await c.mutation(api.tripExtras.removeLeg, { legId: b, expectedRevision: 1, vaultSession });
    const legs = await c.query(api.tripExtras.listLegs, { tripId, vaultSession });
    expect(legs.map(l => l._id)).toEqual([a, d]); expect(legs[1].routeDurationText).toBeUndefined();
  });
});
