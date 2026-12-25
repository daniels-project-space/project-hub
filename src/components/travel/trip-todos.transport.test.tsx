// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { HubConflictError } from "@/lib/hub-realtime-client";
const state = vi.hoisted(() => ({ snapshot: null as unknown, add: vi.fn(), toggle: vi.fn(), remove: vi.fn(), reorder: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({
  useHubQuery: () => ({ data: state.snapshot }),
  useHubMutation: (ref: Parameters<typeof getFunctionName>[0]) => ({
    "tripExtras:addTodo": state.add, "tripExtras:toggleTodo": state.toggle,
    "tripExtras:removeTodo": state.remove, "tripExtras:reorderTodos": state.reorder,
  })[getFunctionName(ref)],
}));
import { TripTodos } from "./trip-todos";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as Id<"trips">, todoId = "fixture-todo" as Id<"tripTodos">;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<TripTodos tripId={tripId} />); }); return node; }
async function refresh() { await act(async () => { root!.render(<TripTodos tripId={tripId} />); }); }
function change(input: HTMLInputElement, value: string) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }
function button(node: HTMLElement, label: string) { const result = [...node.querySelectorAll("button")].find(b => b.textContent?.includes(label)); if (!result) throw Error(`Missing button ${label}`); return result; }
beforeEach(() => { window.sessionStorage.clear(); state.snapshot = { revision: 0, todos: [] }; });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; vi.restoreAllMocks(); vi.clearAllMocks(); window.sessionStorage.clear(); document.body.innerHTML = ""; });
it("preserves later typing and waits for the confirmed snapshot before a new add", async () => {
  let finish!: () => void;
  state.add.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(todoId);
  const node = await mount(), input = node.querySelector("input")!;
  await act(async () => { change(input, "First"); });
  await act(async () => { button(node, "Add").click(); });
  expect(state.add).toHaveBeenCalledWith({ tripId, text: "First", expectedRevision: 0, operationId: expect.any(String) });
  await act(async () => { change(input, "Second"); finish(); await Promise.resolve(); });
  expect(input.value).toBe("Second"); expect(button(node, "Add").disabled).toBe(true);
  state.snapshot = { revision: 1, todos: [] }; await refresh();
  expect(button(node, "Add").disabled).toBe(false);
  await act(async () => { button(node, "Add").click(); await Promise.resolve(); });
  expect(state.add).toHaveBeenLastCalledWith({ tripId, text: "Second", expectedRevision: 1, operationId: expect.any(String) });
});
it("retains the exact add identity after an uncertain response", async () => {
  state.add.mockRejectedValueOnce(new Error("lost response")).mockResolvedValue(todoId);
  const node = await mount(), input = node.querySelector("input")!;
  await act(async () => { change(input, "Task"); });
  await act(async () => { button(node, "Add").click(); await Promise.resolve(); });
  expect(input.value).toBe("Task"); expect(node.textContent).toContain("could not be confirmed");
  await act(async () => { change(input, "Later draft"); button(node, "Retry the same change").click(); await Promise.resolve(); });
  expect(state.add).toHaveBeenCalledTimes(2); expect(state.add.mock.calls[1]).toEqual(state.add.mock.calls[0]); expect(input.value).toBe("Later draft");
});
it("retains an add draft and waits for fresh data after a confirmed conflict", async () => {
  state.add.mockRejectedValueOnce(new HubConflictError());
  const node = await mount(), input = node.querySelector("input")!;
  await act(async () => { change(input, "Draft"); });
  await act(async () => { button(node, "Add").click(); await Promise.resolve(); });
  expect(input.value).toBe("Draft"); expect(node.textContent).toContain("changed elsewhere");
  expect(button(node, "Add").disabled).toBe(true);
  state.snapshot = { revision: 1, todos: [] }; await refresh(); expect(button(node, "Add").disabled).toBe(false);
});
it("hides data on sign-out and fences a late result while keeping the retry identity", async () => {
  let finish!: () => void;
  state.add.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(todoId);
  const node = await mount(), input = node.querySelector("input")!;
  await act(async () => { change(input, "Private task"); });
  await act(async () => { button(node, "Add").click(); window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: false } })); finish(); await Promise.resolve(); });
  expect(node.querySelector("input")).toBeNull(); expect(node.textContent).not.toContain("Private task");
  await act(async () => { window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: true } })); });
  expect(node.querySelector("input")?.value).toBe("Private task");
  await act(async () => { button(node, "Retry the same change").click(); await Promise.resolve(); });
  expect(state.add.mock.calls[1]).toEqual(state.add.mock.calls[0]);
});
it("sends toggle and delete with the observed revision and separate operation identities", async () => {
  state.snapshot = { revision: 4, todos: [{ _id: todoId, text: "Task", done: false, position: 0 }] };
  state.toggle.mockResolvedValue(todoId); state.remove.mockResolvedValue(undefined);
  const node = await mount();
  await act(async () => { node.querySelector<HTMLButtonElement>('[aria-label="mark done"]')!.click(); await Promise.resolve(); });
  const toggle = state.toggle.mock.calls[0][0]; expect(toggle).toMatchObject({ tripId, todoId, expectedRevision: 4 });
  state.snapshot = { revision: 5, todos: [{ _id: todoId, text: "Task", done: true, position: 0 }] }; await refresh();
  await act(async () => { node.querySelector<HTMLButtonElement>('[aria-label="delete todo"]')!.click(); await Promise.resolve(); });
  expect(state.remove.mock.calls[0][0]).toMatchObject({ tripId, todoId, expectedRevision: 5 });
  expect(state.remove.mock.calls[0][0].operationId).not.toBe(toggle.operationId);
});

it("restores an uncertain operation and later draft after a remount", async () => {
  state.add.mockRejectedValueOnce(new Error("lost response")).mockResolvedValue(todoId);
  let node = await mount(), input = node.querySelector("input")!;
  await act(async () => { change(input, "Committed task"); });
  await act(async () => { button(node, "Add").click(); await Promise.resolve(); });
  const original = state.add.mock.calls[0][0];
  await act(async () => { change(input, "Later draft"); root!.unmount(); root = undefined; });
  node = await mount(); input = node.querySelector("input")!;
  expect(input.value).toBe("Later draft"); expect(node.textContent).toContain("could not be confirmed");
  await act(async () => { button(node, "Retry the same change").click(); await Promise.resolve(); });
  expect(state.add.mock.calls[1][0]).toEqual(original); expect(input.value).toBe("Later draft");
});
it("blocks a mutation when the write-ahead record cannot be stored", async () => {
  state.add.mockResolvedValue(todoId);
  const node = await mount(), input = node.querySelector("input")!;
  await act(async () => { change(input, "Task"); });
  const fail = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  await act(async () => { button(node, "Add").click(); await Promise.resolve(); });
  expect(state.add).not.toHaveBeenCalled(); expect(node.textContent).toContain("recovery storage is unavailable");
  fail.mockRestore();
  await act(async () => { button(node, "Retry storage").click(); });
  await act(async () => { button(node, "Retry the same change").click(); await Promise.resolve(); });
  expect(state.add).toHaveBeenCalledTimes(1);
});
it("does not overwrite a corrupt saved record", async () => {
  window.sessionStorage.setItem("project-hub:trip-todos:v1:" + tripId, "not-json");
  const node = await mount();
  expect(node.textContent).toContain("recovery storage is unavailable");
  expect(node.querySelector("input")!.disabled).toBe(true);
  await act(async () => { button(node, "Retry storage").click(); });
  expect(window.sessionStorage.getItem("project-hub:trip-todos:v1:" + tripId)).toBe("not-json");
});
it("retains an operation if clearing its receipt fails after the server confirms it", async () => {
  let finish!: () => void;
  state.add.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(todoId);
  const node = await mount(), input = node.querySelector("input")!;
  await act(async () => { change(input, "Committed task"); });
  await act(async () => { button(node, "Add").click(); });
  const original = state.add.mock.calls[0][0];
  const fail = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  await act(async () => { finish(); await Promise.resolve(); });
  expect(node.textContent).toContain("recovery storage is unavailable");
  expect(node.textContent).toContain("could not be confirmed");
  fail.mockRestore();
  await act(async () => { button(node, "Retry storage").click(); });
  await act(async () => { button(node, "Retry the same change").click(); await Promise.resolve(); });
  expect(state.add.mock.calls[1][0]).toEqual(original);
});
