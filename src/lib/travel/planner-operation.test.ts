import { describe, expect, it, vi } from "vitest";
import { clearPlannerOperation, getPlannerOperation } from "./planner-operation";

function fixtureStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() { return entries.size; },
    clear: () => entries.clear(),
    getItem: key => entries.get(key) ?? null,
    key: index => [...entries.keys()][index] ?? null,
    removeItem: key => { entries.delete(key); },
    setItem: (key, value) => { entries.set(key, value); },
  };
}

describe("planner operation identity", () => {
  it("reuses the identity until a successful operation is cleared", () => {
    const storage = fixtureStorage();
    const create = vi.fn().mockReturnValueOnce("synthetic-operation-0001").mockReturnValueOnce("synthetic-operation-0002");
    const first = getPlannerOperation(storage, "new", create);
    expect(getPlannerOperation(storage, "new", create)).toBe(first);
    expect(create).toHaveBeenCalledTimes(1);
    clearPlannerOperation(storage, "new", "different-operation-0000");
    expect(getPlannerOperation(storage, "new", create)).toBe(first);
    clearPlannerOperation(storage, "new", first);
    expect(getPlannerOperation(storage, "new", create)).toBe("synthetic-operation-0002");
  });

  it("fails closed if the identity cannot be stored", () => {
    const storage = fixtureStorage();
    storage.setItem = () => {};
    expect(() => getPlannerOperation(storage, "new", () => "synthetic-operation-0001")).toThrow("retain");
  });
});
