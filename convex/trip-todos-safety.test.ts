import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.*s"), vaultToken = "r".repeat(40);
beforeEach(() => vi.stubEnv("VAULT_ROOT_TOKEN", vaultToken));
afterEach(() => vi.unstubAllEnvs());
const op = (n: number) => `synthetic-operation-${n}`;

it("uses an operation identity to replay an add without suppressing a distinct identical add", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const add = (operationId: string, expectedRevision: number, text = "Synthetic task") => c.mutation(api.tripExtras.addTodo as never, { tripId, text, operationId, expectedRevision, vaultToken } as never);
  const first = await add(op(1), 0);
  expect(await add(op(1), 0)).toEqual(first);
  await expect(add(op(1), 0, "Different payload")).rejects.toThrow();
  await add(op(2), 1);
  expect(await c.query(api.tripExtras.listTodos, { tripId, vaultToken })).toHaveLength(2);
});

it("replays a toggle without reversing it, and rejects stale operations even after an ABA change", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const todoId = await c.mutation(api.tripExtras.addTodo as never, { tripId, text: "Synthetic task", operationId: op(1), expectedRevision: 0, vaultToken } as never);
  const toggle = (operationId: string, expectedRevision: number) => c.mutation(api.tripExtras.toggleTodo as never, { tripId, todoId, operationId, expectedRevision, vaultToken } as never);
  await toggle(op(2), 1);
  await toggle(op(2), 1);
  expect((await c.query(api.tripExtras.listTodos, { tripId, vaultToken }))[0].done).toBe(true);
  await toggle(op(3), 2);
  await expect(toggle(op(4), 1)).rejects.toThrow();
  expect((await c.query(api.tripExtras.listTodos, { tripId, vaultToken }))[0].done).toBe(false);
});

it("rejects stale reorders after competing reorder, add, or delete", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const add = (text: string, n: number, expectedRevision: number) => c.mutation(api.tripExtras.addTodo as never, { tripId, text, operationId: op(n), expectedRevision, vaultToken } as never);
  const a = await add("A", 1, 0), b = await add("B", 2, 1), d = await add("C", 3, 2);
  const reorder = (orderedIds: unknown[], n: number, expectedRevision: number) => c.mutation(api.tripExtras.reorderTodos as never, { tripId, orderedIds, operationId: op(n), expectedRevision, vaultToken } as never);
  await reorder([d, b, a], 4, 3);
  await reorder([d, b, a], 4, 3);
  await expect(reorder([b, a, d], 5, 3)).rejects.toThrow();
  expect((await c.query(api.tripExtras.listTodos, { tripId, vaultToken })).map(todo => todo._id)).toEqual([d, b, a]);
  const e = await add("D", 6, 4);
  await expect(reorder([a, b, d], 7, 4)).rejects.toThrow();
  await c.mutation(api.tripExtras.removeTodo as never, { tripId, todoId: e, operationId: op(8), expectedRevision: 5, vaultToken } as never);
  await expect(reorder([a, b, d, e], 9, 5)).rejects.toThrow();
  await expect(reorder([a, b, b], 10, 6)).rejects.toThrow();
});

it("rejects legacy writes, mismatched trips and reused operation IDs without affecting other data", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const other = await c.mutation(api.trips.create, { title: "Other trip", vaultToken });
  await expect(c.mutation(api.tripExtras.addTodo, { tripId, text: "Unsafe legacy", vaultToken })).rejects.toThrow();
  const todoId = await c.mutation(api.tripExtras.addTodo, { tripId, text: "Task", operationId: op(1), expectedRevision: 0, vaultToken });
  await expect(c.mutation(api.tripExtras.toggleTodo, { tripId: other, todoId, operationId: op(2), expectedRevision: 0, vaultToken })).rejects.toThrow();
  await expect(c.mutation(api.tripExtras.addTodo, { tripId: other, text: "Task", operationId: op(1), expectedRevision: 0, vaultToken })).rejects.toThrow();
  expect(await c.query(api.tripExtras.getTodosState, { tripId, vaultToken })).toMatchObject({ revision: 1, todos: [{ _id: todoId, done: false }] });
  expect(await c.query(api.tripExtras.getTodosState, { tripId: other, vaultToken })).toMatchObject({ revision: 0, todos: [] });
});

it("preserves operation receipts after deletion to prevent an old add replay from resurrecting data", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const args = { tripId, text: "Task", operationId: op(1), expectedRevision: 0, vaultToken };
  const todoId = await c.mutation(api.tripExtras.addTodo, args);
  await c.mutation(api.trips.remove, { tripId, vaultToken });
  expect(await c.mutation(api.tripExtras.addTodo, args)).toBe(todoId);
  expect(await c.query(api.tripExtras.getTodosState, { tripId, vaultToken })).toBeNull();
  await expect(c.mutation(api.tripExtras.addTodo, { ...args, operationId: op(2) })).rejects.toThrow();
});

it("replays a removal without deleting a later item and rejects legacy toggle, remove and reorder calls", async () => {
  const c = convexTest(schema, modules);
  const tripId = await c.mutation(api.trips.create, { title: "Synthetic trip", vaultToken });
  const todoId = await c.mutation(api.tripExtras.addTodo, { tripId, text: "One", operationId: op(1), expectedRevision: 0, vaultToken });
  await expect(c.mutation(api.tripExtras.toggleTodo, { todoId, vaultToken })).rejects.toThrow();
  await expect(c.mutation(api.tripExtras.removeTodo, { todoId, vaultToken })).rejects.toThrow();
  await expect(c.mutation(api.tripExtras.reorderTodos, { tripId, orderedIds: [todoId], vaultToken })).rejects.toThrow();
  const removal = { tripId, todoId, operationId: op(2), expectedRevision: 1, vaultToken };
  await c.mutation(api.tripExtras.removeTodo, removal);
  const replacement = await c.mutation(api.tripExtras.addTodo, { tripId, text: "One", operationId: op(3), expectedRevision: 2, vaultToken });
  await c.mutation(api.tripExtras.removeTodo, removal);
  expect(await c.query(api.tripExtras.getTodosState, { tripId, vaultToken })).toMatchObject({ revision: 3, todos: [{ _id: replacement }] });
});
