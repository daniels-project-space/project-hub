import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.*s"), vaultToken = "r".repeat(40);
beforeEach(() => vi.stubEnv("VAULT_ROOT_TOKEN", vaultToken));
afterEach(() => vi.unstubAllEnvs());

// These expected failures reproduce existing behavior until the shared operation
// and revision contract is implemented; remove .fails when fixing each case.
it.fails("does not duplicate creation on response-loss replay", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  await c.mutation(api.tripExtras.addTodo, { tripId, text: "Synthetic task", vaultToken });
  await c.mutation(api.tripExtras.addTodo, { tripId, text: "Synthetic task", vaultToken });
  expect(await c.query(api.tripExtras.listTodos, { tripId, vaultToken })).toHaveLength(1);
});

it.fails("does not reverse a toggle on response-loss replay", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const todoId = await c.mutation(api.tripExtras.addTodo, { tripId, text: "Synthetic task", vaultToken });
  await c.mutation(api.tripExtras.toggleTodo, { todoId, vaultToken });
  await c.mutation(api.tripExtras.toggleTodo, { todoId, vaultToken });
  const todos = await c.query(api.tripExtras.listTodos, { tripId, vaultToken });
  expect(todos.find(todo => todo._id === todoId)?.done).toBe(true);
});

it.fails("does not let a stale reorder overwrite a newer ordering", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const ids = await Promise.all(["A", "B", "C"].map(text => c.mutation(api.tripExtras.addTodo, { tripId, text, vaultToken })));
  await c.mutation(api.tripExtras.reorderTodos, { tripId, orderedIds: [ids[2], ids[1], ids[0]], vaultToken });
  await c.mutation(api.tripExtras.reorderTodos, { tripId, orderedIds: [ids[1], ids[0], ids[2]], vaultToken });
  expect((await c.query(api.tripExtras.listTodos, { tripId, vaultToken })).map(todo => todo._id)).toEqual([ids[2], ids[1], ids[0]]);
});
