import type { Id } from "../../convex/_generated/dataModel";

export type TodoOperation =
  | { kind: "add"; tripId: Id<"trips">; operationId: string; expectedRevision: number; text: string }
  | { kind: "toggle"; tripId: Id<"trips">; operationId: string; expectedRevision: number; todoId: Id<"tripTodos"> }
  | { kind: "remove"; tripId: Id<"trips">; operationId: string; expectedRevision: number; todoId: Id<"tripTodos"> }
  | { kind: "reorder"; tripId: Id<"trips">; operationId: string; expectedRevision: number; orderedIds: Id<"tripTodos">[] };
export type TodoJournal = { version: 1; draft: string; pending: TodoOperation | null; minimumRevision: number };
const prefix = "project-hub:trip-todos:v1:";
export const emptyTodoJournal = (): TodoJournal => ({ version: 1, draft: "", pending: null, minimumRevision: 0 });

function validate(value: unknown, tripId: Id<"trips">): TodoJournal {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid saved checklist.");
  const item = value as Record<string, unknown>;
  if (Object.keys(item).sort().join() !== "draft,minimumRevision,pending,version" || item.version !== 1 || typeof item.draft !== "string" ||
      typeof item.minimumRevision !== "number" || !Number.isSafeInteger(item.minimumRevision) || item.minimumRevision < 0) throw new Error("Invalid saved checklist.");
  if (item.pending !== null) {
    if (!item.pending || typeof item.pending !== "object" || Array.isArray(item.pending)) throw new Error("Invalid saved checklist operation.");
    const op = item.pending as Record<string, unknown>;
    if (op.tripId !== tripId || typeof op.operationId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(op.operationId) ||
        typeof op.expectedRevision !== "number" || !Number.isSafeInteger(op.expectedRevision) || op.expectedRevision < 0) throw new Error("Invalid saved checklist operation.");
    if (op.kind === "add") {
      if (typeof op.text !== "string" || Object.keys(op).sort().join() !== "expectedRevision,kind,operationId,text,tripId") throw new Error("Invalid saved checklist operation.");
    } else if (op.kind === "toggle" || op.kind === "remove") {
      if (typeof op.todoId !== "string" || !op.todoId || Object.keys(op).sort().join() !== "expectedRevision,kind,operationId,todoId,tripId") throw new Error("Invalid saved checklist operation.");
    } else if (op.kind === "reorder") {
      if (!Array.isArray(op.orderedIds) || !op.orderedIds.every(id => typeof id === "string" && id.length > 0) ||
          Object.keys(op).sort().join() !== "expectedRevision,kind,operationId,orderedIds,tripId") throw new Error("Invalid saved checklist operation.");
    } else throw new Error("Invalid saved checklist operation.");
  }
  return value as TodoJournal;
}

export function readTodoJournal(storage: Storage, tripId: Id<"trips">): TodoJournal {
  const raw = storage.getItem(prefix + tripId);
  return raw === null ? emptyTodoJournal() : validate(JSON.parse(raw), tripId);
}

/** Complete and read back before dispatching any mutation. */
export function writeTodoJournal(storage: Storage, tripId: Id<"trips">, journal: TodoJournal): void {
  validate(journal, tripId);
  const encoded = JSON.stringify(journal), key = prefix + tripId;
  storage.setItem(key, encoded);
  if (storage.getItem(key) !== encoded) throw new Error("Checklist recovery could not be saved.");
}
