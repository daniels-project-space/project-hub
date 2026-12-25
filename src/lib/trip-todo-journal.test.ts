import { expect, it } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { emptyTodoJournal, readTodoJournal, writeTodoJournal, type TodoOperation } from "./trip-todo-journal";
const tripId = "fixture-trip" as Id<"trips">, todoId = "fixture-todo" as Id<"tripTodos">;
function storage() {
  const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } } as Storage;
}
it("round trips each operation without accepting a different trip or modified shape", () => {
  const store = storage();
  const base = { tripId, operationId: "fixture-operation-123456", expectedRevision: 2 };
  const operations: TodoOperation[] = [
    { ...base, kind: "add", text: "Private draft" }, { ...base, kind: "toggle", todoId },
    { ...base, kind: "remove", todoId }, { ...base, kind: "reorder", orderedIds: [todoId] },
  ];
  for (const pending of operations) {
    const record = { ...emptyTodoJournal(), draft: "Draft", pending, minimumRevision: 2 };
    writeTodoJournal(store, tripId, record); expect(readTodoJournal(store, tripId)).toEqual(record);
    expect(() => writeTodoJournal(store, "other" as Id<"trips">, record)).toThrow();
    expect(() => writeTodoJournal(store, tripId, { ...record, pending: { ...pending, extra: true } } as never)).toThrow();
  }
});
it("detects silent storage failures before allowing dispatch", () => {
  const store = { setItem: () => {}, getItem: () => null } as unknown as Storage;
  expect(() => writeTodoJournal(store, tripId, emptyTodoJournal())).toThrow();
});
