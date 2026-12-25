import { expect, it } from "vitest";
import { reorderVisibleItems } from "./reorder-visible-items";
it("moves visible items through their slots without dropping hidden items", () => {
  expect(reorderVisibleItems(["a", "hidden-1", "b", "hidden-2", "c"], ["a", "b", "c"], "c", "a")).toEqual(["c", "hidden-1", "a", "hidden-2", "b"]);
});
it("rejects malformed or unavailable drag data", () => {
  expect(reorderVisibleItems(["a", "b"], ["a", "missing"], "a", "missing")).toBeNull();
  expect(reorderVisibleItems(["a", "a"], ["a"], "a", "a")).toBeNull();
  expect(reorderVisibleItems(["a", "b"], ["a", "a"], "a", "a")).toBeNull();
  expect(reorderVisibleItems(["a", "b"], ["b", "a"], "b", "a")).toBeNull();
  expect(reorderVisibleItems(["a", "b"], ["a", "b"], "a", "a")).toBeNull();
});
