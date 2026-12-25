// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
const state = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubMutation: () => state.update }));
import { TripNotes } from "./trip-notes";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as Id<"trips">;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<TripNotes tripId={tripId} notes="Original" notesRevision={0} />); }); return node; }
function change(input: HTMLTextAreaElement, value: string) { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }
beforeEach(() => vi.useFakeTimers());
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; vi.useRealTimers(); state.update.mockReset(); document.body.innerHTML = ""; });
it("serializes a later draft behind an in-flight save", async () => {
  let finish!: () => void;
  state.update.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(undefined);
  const node = await mount(), input = node.querySelector("textarea")!;
  await act(async () => { change(input, "First"); vi.advanceTimersByTime(700); });
  expect(state.update).toHaveBeenNthCalledWith(1, { tripId, patch: { notes: "First" }, expectedNotesRevision: 0 });
  await act(async () => { change(input, "Second"); vi.advanceTimersByTime(1000); });
  expect(state.update).toHaveBeenCalledTimes(1); expect(input.value).toBe("Second");
  await act(async () => { finish(); await Promise.resolve(); });
  await act(async () => { vi.advanceTimersByTime(700); await Promise.resolve(); });
  expect(state.update).toHaveBeenNthCalledWith(2, { tripId, patch: { notes: "Second" }, expectedNotesRevision: 1 });
  expect(input.value).toBe("Second");
});
it("retains a draft after uncertainty and retries the same operation before later edits", async () => {
  state.update.mockRejectedValueOnce(new Error("lost response")).mockResolvedValue(undefined);
  const node = await mount(), input = node.querySelector("textarea")!;
  await act(async () => { change(input, "First"); vi.advanceTimersByTime(700); await Promise.resolve(); });
  expect(node.textContent).toContain("could not be confirmed");
  await act(async () => { change(input, "Second"); vi.advanceTimersByTime(2000); });
  expect(state.update).toHaveBeenCalledTimes(1); expect(input.value).toBe("Second");
  await act(async () => { [...node.querySelectorAll("button")].find(button => button.textContent?.includes("Retry"))!.click(); await Promise.resolve(); });
  expect(state.update).toHaveBeenNthCalledWith(2, { tripId, patch: { notes: "First" }, expectedNotesRevision: 0 });
  await act(async () => { vi.advanceTimersByTime(700); await Promise.resolve(); });
  expect(state.update).toHaveBeenNthCalledWith(3, { tripId, patch: { notes: "Second" }, expectedNotesRevision: 1 });
});
it("does not replace a dirty draft with a newer remote value", async () => {
  state.update.mockRejectedValue(new Error("conflict"));
  const node = await mount(), input = node.querySelector("textarea")!;
  await act(async () => { change(input, "My draft"); });
  await act(async () => { root!.render(<TripNotes tripId={tripId} notes="Remote" notesRevision={1} />); });
  await act(async () => { vi.advanceTimersByTime(700); await Promise.resolve(); });
  expect(input.value).toBe("My draft");
  expect(state.update).toHaveBeenCalledWith({ tripId, patch: { notes: "My draft" }, expectedNotesRevision: 0 });
  expect(node.textContent).toContain("could not be confirmed");
});
it("hides notes on sign-out and does not send an unsaved draft until explicitly retried", async () => {
  state.update.mockResolvedValue(undefined);
  const node = await mount(), input = node.querySelector("textarea")!;
  await act(async () => { change(input, "Private draft"); window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: false } })); vi.advanceTimersByTime(2000); });
  expect(state.update).not.toHaveBeenCalled(); expect(node.querySelector("textarea")).toBeNull();
  expect(node.textContent).not.toContain("Private draft");
  await act(async () => { window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: true } })); });
  expect(node.querySelector("textarea")?.value).toBe("Private draft");
  expect(node.textContent).toContain("could not be confirmed");
  await act(async () => { [...node.querySelectorAll("button")].find(button => button.textContent?.includes("Retry"))!.click(); await Promise.resolve(); });
  expect(state.update).toHaveBeenCalledWith({ tripId, patch: { notes: "Private draft" }, expectedNotesRevision: 0 });
});
it("does not send a later draft after a previous save resolves across sign-out", async () => {
  let finish!: () => void;
  state.update.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(undefined);
  const node = await mount(), input = node.querySelector("textarea")!;
  await act(async () => { change(input, "First"); vi.advanceTimersByTime(700); });
  await act(async () => { change(input, "Second"); window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: false } })); finish(); await Promise.resolve(); vi.advanceTimersByTime(2000); });
  expect(state.update).toHaveBeenCalledTimes(1); expect(node.querySelector("textarea")).toBeNull();
  await act(async () => { window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: true } })); });
  expect(node.querySelector("textarea")?.value).toBe("Second");
  await act(async () => { [...node.querySelectorAll("button")].find(button => button.textContent?.includes("Retry"))!.click(); await Promise.resolve(); });
  expect(state.update).toHaveBeenNthCalledWith(2, { tripId, patch: { notes: "First" }, expectedNotesRevision: 0 });
  await act(async () => { vi.advanceTimersByTime(700); await Promise.resolve(); });
  expect(state.update).toHaveBeenNthCalledWith(3, { tripId, patch: { notes: "Second" }, expectedNotesRevision: 1 });
});
it("clears notes and cancels pending autosave on another tab's sign-out", async () => {
  state.update.mockResolvedValue(undefined);
  const node = await mount(), input = node.querySelector("textarea")!;
  await act(async () => {
    change(input, "Cross-tab draft");
    window.dispatchEvent(new StorageEvent("storage", { key: "project-hub-session-change", newValue: JSON.stringify({ authenticated: false }) }));
    vi.advanceTimersByTime(2000);
  });
  expect(state.update).not.toHaveBeenCalled();
  expect(node.querySelector("textarea")).toBeNull();
  expect(node.textContent).not.toContain("Cross-tab draft");
});
it("does not send queued notes after the editor unmounts", async () => {
  let finish!: () => void;
  state.update.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(undefined);
  const node = await mount(), input = node.querySelector("textarea")!;
  await act(async () => { change(input, "First"); vi.advanceTimersByTime(700); });
  await act(async () => { change(input, "Second"); root!.unmount(); root = undefined; finish(); await Promise.resolve(); vi.advanceTimersByTime(2000); });
  expect(state.update).toHaveBeenCalledTimes(1);
});
