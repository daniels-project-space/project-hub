import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";
const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());
async function fixture() { vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48)); const c = convexTest(schema, modules), vaultSession = createVaultSession(); const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession }); return { c, vaultSession, tripId }; }
it("rejects an older category choice and permits an exact replay", async () => {
  const { c, vaultSession, tripId } = await fixture();
  await c.mutation(api.trips.update, { tripId, patch: { categories: ["nature"] }, expectedMetadataRevision: 0, vaultSession });
  await expect(c.mutation(api.trips.update, { tripId, patch: { categories: ["food"] }, expectedMetadataRevision: 0, vaultSession })).rejects.toThrow();
  await c.mutation(api.trips.update, { tripId, patch: { categories: ["nature"] }, expectedMetadataRevision: 0, vaultSession });
  const trip = (await c.query(api.trips.getFull, { tripId, vaultSession }))!.trip;
  expect(trip.categories).toEqual(["nature"]); expect(trip.metadataRevision).toBe(1);
});
it("does not allow a stale request after an away-and-back change", async () => {
  const { c, vaultSession, tripId } = await fixture();
  await c.mutation(api.trips.update, { tripId, patch: { mode: "trip" }, expectedMetadataRevision: 0, vaultSession });
  await c.mutation(api.trips.update, { tripId, patch: { mode: "planner" }, expectedMetadataRevision: 1, vaultSession });
  await expect(c.mutation(api.trips.update, { tripId, patch: { mode: "trip" }, expectedMetadataRevision: 0, vaultSession })).rejects.toThrow();
});
it("keeps metadata, notes and budget revisions independent and checks mixed patches atomically", async () => {
  const { c, vaultSession, tripId } = await fixture();
  await c.mutation(api.trips.update, { tripId, patch: { notes: "Owner", budgetGbp: 200 }, expectedNotesRevision: 0, expectedBudgetRevision: 0, vaultSession });
  await c.mutation(api.trips.update, { tripId, patch: { travelers: 2 }, expectedMetadataRevision: 0, vaultSession });
  await expect(c.mutation(api.trips.update, { tripId, patch: { travelers: 3, budgetGbp: 100 }, expectedMetadataRevision: 1, expectedBudgetRevision: 0, vaultSession })).rejects.toThrow();
  await expect(c.mutation(api.trips.update, { tripId, patch: { travelers: 3, notes: "Old" }, expectedMetadataRevision: 0, expectedNotesRevision: 1, vaultSession })).rejects.toThrow();
  const trip = (await c.query(api.trips.getFull, { tripId, vaultSession }))!.trip;
  expect(trip).toMatchObject({ travelers: 2, budgetGbp: 200, notes: "Owner", metadataRevision: 1, budgetRevision: 1, notesRevision: 1 });
});
it("invalidates an observed metadata revision when active selection changes", async () => {
  const { c, vaultSession, tripId } = await fixture();
  await c.mutation(api.trips.setActive, { tripId, expectedSelectionRevision: 0, vaultSession });
  await expect(c.mutation(api.trips.update, { tripId, patch: { title: "Stale" }, expectedMetadataRevision: 0, vaultSession })).rejects.toThrow();
  expect((await c.query(api.trips.getFull, { tripId, vaultSession }))!.trip).toMatchObject({ active: true, metadataRevision: 1 });
});
it("rejects unversioned or invalid metadata writes", async () => {
  const { c, vaultSession, tripId } = await fixture();
  for (const expectedMetadataRevision of [undefined, -1, Number.MAX_SAFE_INTEGER]) await expect(c.mutation(api.trips.update, { tripId, patch: { title: "Stale" }, expectedMetadataRevision, vaultSession })).rejects.toThrow();
});
