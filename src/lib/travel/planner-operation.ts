const prefix = "project-hub:planner-operation:";
const validId = /^[A-Za-z0-9_-]{16,128}$/;

/** Keep the same request identity after an ambiguous error or page reload. */
export function getPlannerOperation(storage: Storage, slot: string, createId: () => string): string {
  const key = prefix + slot;
  const existing = storage.getItem(key);
  if (existing !== null) {
    if (!validId.test(existing)) throw new Error("The saved planner request needs reconciliation.");
    return existing;
  }
  const id = createId();
  if (!validId.test(id)) throw new Error("Could not create a planner request ID.");
  storage.setItem(key, id);
  if (storage.getItem(key) !== id) throw new Error("Could not retain the planner request ID.");
  return id;
}

/** Do not erase a newer request if another caller has already replaced it. */
export function clearPlannerOperation(storage: Storage, slot: string, id: string): void {
  const key = prefix + slot;
  if (storage.getItem(key) === id) storage.removeItem(key);
}
