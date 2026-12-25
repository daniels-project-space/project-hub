import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
const modules = import.meta.glob("./**/*.*s"), vaultToken = "r".repeat(40);
beforeEach(() => vi.stubEnv("VAULT_ROOT_TOKEN", vaultToken));
afterEach(() => vi.unstubAllEnvs());
it("rejects stale notes edits, allows an exact replay, and preserves unrelated fields", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  await c.mutation(api.trips.update, { tripId, patch: { notes: "First draft" }, expectedNotesRevision: 0, vaultToken });
  await c.mutation(api.trips.update, { tripId, patch: { budgetGbp: 55 }, expectedBudgetRevision: 0, vaultToken });
  await expect(c.mutation(api.trips.update, { tripId, patch: { notes: "Stale draft" }, expectedNotesRevision: 0, vaultToken })).rejects.toThrow();
  await expect(c.mutation(api.trips.update, { tripId, patch: { notes: "First draft" }, expectedNotesRevision: 0, vaultToken })).resolves.toBe(tripId);
  await expect(c.mutation(api.trips.update, { tripId, patch: { notes: "First draft", budgetGbp: 99 }, expectedNotesRevision: 0, vaultToken })).rejects.toThrow();
  await expect(c.mutation(api.trips.update, { tripId, patch: { notes: "No guard" }, vaultToken })).rejects.toThrow();
  const trip = (await c.query(api.trips.getFull, { tripId, vaultToken }))!.trip;
  expect(trip).toMatchObject({ notes: "First draft", notesRevision: 1, budgetGbp: 55 });
});
it("does not allow an unversioned older client to overwrite current notes", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  await c.run(ctx => ctx.db.patch(tripId, { notes: "Newer notes" }));
  await expect(c.mutation(api.trips.update, { tripId, patch: { notes: "Older notes" }, vaultToken })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.trip.notes).toBe("Newer notes");
});
it("rejects invalid and exhausted notes revisions without modifying the trip", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.run(ctx => ctx.db.insert("trips", { title: "Synthetic trip", notes: "Safe", notesRevision: Number.MAX_SAFE_INTEGER, createdAt: 1 }));
  await expect(c.mutation(api.trips.update, { tripId, patch: { notes: "Changed" }, expectedNotesRevision: Number.MAX_SAFE_INTEGER, vaultToken })).rejects.toThrow();
  await expect(c.mutation(api.trips.update, { tripId, patch: { notes: "Changed" }, expectedNotesRevision: -1, vaultToken })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.trip.notes).toBe("Safe");
});
