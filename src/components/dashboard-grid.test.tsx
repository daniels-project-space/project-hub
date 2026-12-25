// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  widgets: [] as Array<{ _id: string; type: string; position: number; enabled: boolean; config: object }>,
  drag: undefined as undefined | ((event: unknown) => void),
  reorder: vi.fn(), other: vi.fn(async () => null),
}));
vi.mock("@/lib/hub-react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useHubQuery: () => ({ data: state.widgets }),
    useHubMutation: (ref: Parameters<typeof getFunctionName>[0]) => getFunctionName(ref) === "widgets:reorder" ? state.reorder : state.other,
  };
});
vi.mock("@dnd-kit/core", async () => {
  const React = await import("react");
  return {
    DndContext: ({ children, onDragEnd }: { children: React.ReactNode; onDragEnd: (event: unknown) => void }) => { state.drag = onDragEnd; return React.createElement(React.Fragment, null, children); },
    closestCenter: () => null, PointerSensor: class {}, useSensor: () => ({}), useSensors: () => [],
  };
});
vi.mock("@dnd-kit/sortable", async () => {
  const React = await import("react");
  return {
    SortableContext: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    arrayMove: (items: unknown[], from: number, to: number) => { const result = [...items], [item] = result.splice(from, 1); result.splice(to, 0, item); return result; },
    rectSortingStrategy: () => null,
    useSortable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, transform: null, transition: undefined, isDragging: false }),
  };
});
vi.mock("./widget-renderer", async () => {
  const React = await import("react");
  return { WIDGET_TYPES: ["notes", "calendar", "todo"], WIDGET_SOURCES: {}, WidgetRenderer: ({ type }: { type: string }) => React.createElement("span", null, type) };
});
import { DashboardGrid } from "./dashboard-grid";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.widgets = []; state.drag = undefined; state.reorder.mockReset(); state.other.mockClear(); document.body.innerHTML = ""; });

describe("dashboard layout recovery", () => {
  it("does not replace a newer live order with an older captured order after an uncertain reorder", async () => {
    const row = (id: string, type: string, position: number) => ({ _id: id, type, position, enabled: true, config: {} });
    const a = row("a", "notes", 0), b = row("b", "calendar", 1), c = row("c", "todo", 2);
    state.widgets = [a, b, c];
    let reject!: (error: Error) => void;
    state.reorder.mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    const container = document.createElement("div"); document.body.append(container);
    await act(async () => { root = createRoot(container); root.render(<DashboardGrid editMode />); });
    const order = () => [...container.querySelectorAll('[data-jarvis-id^="widget:"]')].map(element => element.id);
    expect(order()).toEqual(["w-notes", "w-calendar", "w-todo"]);
    await act(async () => { state.drag!({ active: { id: "a" }, over: { id: "b" } }); });
    expect(order()).toEqual(["w-calendar", "w-notes", "w-todo"]);
    state.widgets = [c, b, a];
    await act(async () => { root!.render(<DashboardGrid editMode />); });
    expect(order()).toEqual(["w-todo", "w-calendar", "w-notes"]);
    await act(async () => { reject(new Error("synthetic response lost")); await Promise.resolve(); });
    expect(order()).toEqual(["w-todo", "w-calendar", "w-notes"]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
    expect(state.reorder).toHaveBeenCalledTimes(1);
  });
});
