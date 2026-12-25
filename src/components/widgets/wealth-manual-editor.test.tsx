// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
const state = vi.hoisted(() => ({ setValue: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubMutation: () => state.setValue }));
import { EditValueButton, SavingsCheckinCard } from "./wealth-widget";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const id = "asset-fixture" as Id<"assets">;
let root: Root | undefined;
async function mount(node: React.ReactNode) {
  const container = document.createElement("div"); document.body.append(container);
  await act(async () => { root = createRoot(container); root.render(node); }); return container;
}
function change(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.setValue.mockReset(); document.body.innerHTML = ""; });
it("keeps an inline asset draft tied to the version originally opened", async () => {
  const asset = { _id: id, revision: 0, label: "Stocks", category: "stocks", lastValueGBP: 12.34 };
  const node = await mount(<EditValueButton asset={asset} />);
  state.setValue.mockRejectedValue(new Error("conflict"));
  await act(async () => { node.querySelector("button")!.click(); });
  await act(async () => { root!.render(<EditValueButton asset={{ ...asset, revision: 1, lastValueGBP: 50 }} />); });
  await act(async () => { node.querySelector<HTMLButtonElement>('button[aria-label="Save value"]')!.click(); await Promise.resolve(); });
  expect(state.setValue).toHaveBeenCalledWith({ id, expectedRevision: 0, label: "Stocks", category: "stocks", valueGBP: 12.34 });
  expect(node.querySelector("input")?.value).toBe("12.34");
  expect(node.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
});
it("keeps a savings check-in tied to the version present when typing began", async () => {
  const onSave = vi.fn().mockRejectedValue(new Error("conflict"));
  const node = await mount(<SavingsCheckinCard savingsGbp={10} target={{ id, revision: 0 }} due={true} onSave={onSave} />);
  await act(async () => { change(node.querySelector("input")!, "12.34"); });
  await act(async () => { root!.render(<SavingsCheckinCard savingsGbp={50} target={{ id, revision: 1 }} due={true} onSave={onSave} />); });
  await act(async () => { node.querySelector("button")!.click(); await Promise.resolve(); });
  expect(onSave).toHaveBeenCalledWith(12.34, { id, revision: 0 });
  expect(node.querySelector("input")?.value).toBe("12.34");
  expect(node.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
});
it("keeps a savings draft visible when another tab completes the check-in", async () => {
  const onSave = vi.fn().mockRejectedValue(new Error("conflict"));
  const node = await mount(<SavingsCheckinCard savingsGbp={10} target={{ id, revision: 0 }} due={true} onSave={onSave} />);
  await act(async () => { change(node.querySelector("input")!, "12.34"); });
  await act(async () => { root!.render(<SavingsCheckinCard savingsGbp={50} target={{ id, revision: 1 }} due={false} onSave={onSave} />); });
  expect(node.querySelector("input")?.value).toBe("12.34");
  await act(async () => { node.querySelector("button")!.click(); await Promise.resolve(); });
  expect(onSave).toHaveBeenCalledWith(12.34, { id, revision: 0 });
});
it("hides a completed savings prompt when no draft is open", async () => {
  const node = await mount(<SavingsCheckinCard savingsGbp={10} target={{ id, revision: 0 }} due={false} onSave={vi.fn()} />);
  expect(node.querySelector("input")).toBeNull();
});
