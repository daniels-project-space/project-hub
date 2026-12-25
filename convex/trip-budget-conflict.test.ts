import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
const modules = import.meta.glob("./**/*.*s"), vaultToken = "r".repeat(40);
beforeEach(() => vi.stubEnv("VAULT_ROOT_TOKEN", vaultToken));
afterEach(() => vi.unstubAllEnvs());
it("rejects stale and unversioned budget edits, permits exact replay, and preserves independent fields", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const update = (args: object) => c.mutation(api.trips.update as never, { tripId, vaultToken, ...args } as never);
  await update({ patch: { budgetGbp: 200 }, expectedBudgetRevision: 0 });
  await update({ patch: { title: "Independent title" }, expectedMetadataRevision: 0 });
  await expect(update({ patch: { budgetGbp: 50 }, expectedBudgetRevision: 0 })).rejects.toThrow();
  await expect(update({ patch: { budgetGbp: 50 } })).rejects.toThrow();
  await expect(update({ patch: { budgetGbp: 200 }, expectedBudgetRevision: 0 })).resolves.toBe(tripId);
  await expect(update({ patch: { budgetGbp: 200, title: "Stale title" }, expectedBudgetRevision: 0 })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.trip).toMatchObject({ title: "Independent title", budgetGbp: 200, budgetRevision: 1 });
});
it("checks both budgets and notes before applying a combined patch", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const update = (args: object) => c.mutation(api.trips.update as never, { tripId, vaultToken, ...args } as never);
  await update({ patch: { notes: "Current", budgetGbp: 250 }, expectedNotesRevision: 0, expectedBudgetRevision: 0 });
  await expect(update({ patch: { notes: "Next", budgetGbp: 100 }, expectedNotesRevision: 1, expectedBudgetRevision: 0 })).rejects.toThrow();
  await expect(update({ patch: { notes: "Old", budgetGbp: 100 }, expectedNotesRevision: 0, expectedBudgetRevision: 1 })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.trip).toMatchObject({ notes: "Current", notesRevision: 1, budgetGbp: 250, budgetRevision: 1 });
});
it("rejects invalid and exhausted budget revisions", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.run(ctx => ctx.db.insert("trips", { title: "Synthetic", budgetGbp: 200, budgetRevision: Number.MAX_SAFE_INTEGER, createdAt: 1 }));
  const update = (revision: number) => c.mutation(api.trips.update as never, { tripId, patch: { budgetGbp: 300 }, expectedBudgetRevision: revision, vaultToken } as never);
  await expect(update(Number.MAX_SAFE_INTEGER)).rejects.toThrow(); await expect(update(-1)).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.trip.budgetGbp).toBe(200);
});
it("does not allow an unversioned old screen to replace a newer budget", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  await c.run(ctx => ctx.db.patch(tripId, { budgetGbp: 500 }));
  await expect(c.mutation(api.trips.update, { tripId, patch: { budgetGbp: 100 }, vaultToken })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultToken }))!.trip.budgetGbp).toBe(500);
});
it("returns a protected zero-revision snapshot for an unset budget", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const budget = await c.query(api.trips.getBudget, { tripId, vaultToken });
  expect(budget?.revision).toBe(0); expect(budget?.budgetGbp).toBeUndefined();
});
