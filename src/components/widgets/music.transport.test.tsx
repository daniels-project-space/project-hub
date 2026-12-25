// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ data: undefined as unknown, error: undefined as string | undefined, names: [] as string[] }));
vi.mock("@/lib/hub-react", async () => {
  const { getFunctionName } = await import("convex/server");
  return { useHubQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
    state.names.push(getFunctionName(ref));
    return { data: state.data, error: state.error };
  } };
});
import { MusicWidget } from "./music-widget";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined; state.data = undefined; state.error = undefined; state.names = [];
  document.body.innerHTML = "";
});

it("distinguishes locked, loading, empty and income data without displaying false balances", async () => {
  const node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  const render = async () => { await act(async () => { root!.render(<MusicWidget />); }); };
  await render(); expect(node.textContent).toContain("Loading");
  state.error = "Vault sign-in required."; await render();
  expect(node.querySelector('[role="alert"]')?.textContent).toContain(state.error);
  expect(node.textContent).not.toContain("Awaiting first poll");
  expect(node.textContent).not.toContain("No earnings reported yet");
  state.error = undefined; state.data = null; await render();
  expect(node.textContent).toContain("Awaiting first poll");
  state.data = { streamsTotal: 0, balanceUsd: 0, balanceGbp: 0, estUsd: 0, history: [], fetchedAt: Date.now() }; await render();
  expect(node.textContent).toContain("No earnings reported yet");
  state.data = { streamsTotal: 12345, balanceUsd: 4.5, balanceGbp: 3.5, estUsd: 43.2, history: [], fetchedAt: Date.now() }; await render();
  expect(node.textContent).toContain("12,345"); expect(node.textContent).toContain("$4.50");
  await act(async () => { node.querySelector<HTMLButtonElement>('button[aria-label="Expand"]')!.click(); });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("12,345");
  expect(new Set(state.names)).toEqual(new Set(["wealth:getAiIncome"]));
});
