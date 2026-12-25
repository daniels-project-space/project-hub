import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";
const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllEnvs());
it("does not duplicate a stop when an uncertain add is repeated", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession });
  const args = { tripId, city: "Synthetic stop", operationId: "synthetic-stop-add-0001", vaultSession };
  const first = await c.mutation(api.tripExtras.addLeg, args), second = await c.mutation(api.tripExtras.addLeg, args);
  expect(second).toBe(first); expect(await c.query(api.tripExtras.listLegs, { tripId, vaultSession })).toHaveLength(1);
});

it("permits intentional duplicates with distinct identities and rejects identity reuse", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession });
  const first = await c.mutation(api.tripExtras.addLeg, { tripId, city: "Same", operationId: "synthetic-stop-add-0001", vaultSession });
  const second = await c.mutation(api.tripExtras.addLeg, { tripId, city: "Same", operationId: "synthetic-stop-add-0002", vaultSession });
  expect(first).not.toBe(second);
  await expect(c.mutation(api.tripExtras.addLeg, { tripId, city: "Different", operationId: "synthetic-stop-add-0001", vaultSession })).rejects.toThrow();
  await expect(c.mutation(api.tripExtras.addLeg, { tripId, city: "Same", vaultSession })).rejects.toThrow();
  expect(await c.query(api.tripExtras.listLegs, { tripId, vaultSession })).toHaveLength(2);
});
it("does not recreate a removed stop on exact replay", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession });
  const args = { tripId, city: "Synthetic stop", operationId: "synthetic-stop-add-0001", vaultSession };
  const id = await c.mutation(api.tripExtras.addLeg, args);
  await c.mutation(api.tripExtras.removeLeg, { legId: id, expectedRevision: 0, vaultSession });
  expect(await c.mutation(api.tripExtras.addLeg, args)).toBe(id);
  expect(await c.query(api.tripExtras.listLegs, { tripId, vaultSession })).toHaveLength(0);
});
it("cancels a pending identity and fences a later add", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession });
  const args = { tripId, city: "Synthetic stop", operationId: "synthetic-stop-add-0001", vaultSession };
  expect(await c.mutation(api.tripExtras.cancelLegAdd, args)).toEqual({ status: "cancelled" });
  expect(await c.mutation(api.tripExtras.cancelLegAdd, args)).toEqual({ status: "cancelled" });
  await expect(c.mutation(api.tripExtras.addLeg, args)).rejects.toThrow("cancelled");
  expect(await c.query(api.tripExtras.listLegs, { tripId, vaultSession })).toHaveLength(0);
});
it("reports an already committed add instead of deleting it", async () => {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultSession });
  const args = { tripId, city: "Synthetic stop", operationId: "synthetic-stop-add-0001", vaultSession };
  const legId = await c.mutation(api.tripExtras.addLeg, args);
  expect(await c.mutation(api.tripExtras.cancelLegAdd, args)).toEqual({ status: "added", legId });
  expect(await c.query(api.tripExtras.listLegs, { tripId, vaultSession })).toHaveLength(1);
});
