// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
const state = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubMutation: () => state.save }));
import { CalendarExportControl } from "./calendar-export-control";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const trip = "trip-fixture" as Id<"trips">, other = "trip-other" as Id<"trips">;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<CalendarExportControl tripId={trip} hasItems />); }); return node; }
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.save.mockReset(); document.body.innerHTML = ""; });
it("prevents overlapping exports and reports prior deletion and ambiguous older events", async () => {
  let finish!: (value: object) => void;
  state.save.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const node = await mount(), button = node.querySelector("button")!;
  await act(async () => { button.click(); button.click(); });
  expect(state.save).toHaveBeenCalledTimes(1); expect(button.disabled).toBe(true);
  await act(async () => { finish({ inserted: 1, alreadyExported: 2, removed: 1, needsReview: 1, undated: 1 }); await Promise.resolve(); });
  expect(node.textContent).toContain("1 previously deleted");
  expect(node.textContent).toContain("1 item(s) need calendar review");
  expect(node.textContent).toContain("1 undated item(s) skipped");
});
it("keeps an uncertain result visible and does not attach it to a different trip", async () => {
  state.save.mockRejectedValue(new Error("lost response"));
  const node = await mount();
  await act(async () => { node.querySelector("button")!.click(); await Promise.resolve(); });
  expect(node.textContent).toContain("could not be confirmed");
  expect(state.save).toHaveBeenCalledTimes(1);
  await act(async () => { root!.render(<CalendarExportControl tripId={other} hasItems />); });
  expect(node.textContent).not.toContain("could not be confirmed");
});
