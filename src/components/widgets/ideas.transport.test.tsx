// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ data: undefined as unknown, error: undefined as string | undefined, names: [] as string[] }));
vi.mock("@/lib/hub-react", async () => {
  const { getFunctionName } = await import("convex/server");
  return { useHubQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
    state.names.push(getFunctionName(ref));
    return { data: state.data, error: state.error };
  } };
});
import { IdeaWidget } from "./idea-widget";
import { ChannelIdeaWidget } from "./channel-idea-widget";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined; state.data = undefined; state.error = undefined; state.names = [];
  document.body.innerHTML = "";
});

describe.each([
  ["idea", IdeaWidget, "Synthetic product idea", "No idea yet"],
  ["channel", ChannelIdeaWidget, "Synthetic channel idea", "No channel idea yet"],
] as const)("%s widget owner transport", (_name, Widget, content, empty) => {
  it("distinguishes locked, loading, empty and live data in both views", async () => {
    const node = document.createElement("div"); document.body.append(node);
    const render = async () => { await act(async () => { root!.render(<Widget />); }); };
    root = createRoot(node);
    await render();
    expect(node.textContent).toContain("Loading");
    expect(node.textContent).not.toContain(empty);
    state.error = "Vault sign-in required."; await render();
    expect(node.querySelector('[role="alert"]')?.textContent).toContain(state.error);
    expect(node.textContent).not.toContain(empty);
    await act(async () => { node.querySelector<HTMLButtonElement>('button[aria-label="Expand"]')!.click(); });
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(state.error);
    state.error = undefined; state.data = null; await render();
    expect(node.textContent).toContain(empty);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(empty);
    state.data = { day: "2030-01-01", generatedAt: Date.now(), ideaText: "Synthetic product idea", channelLogline: "Synthetic channel idea" };
    await render();
    expect(node.textContent).toContain(content);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(content);
    expect(new Set(state.names)).toEqual(new Set(["ideas:latest"]));
  });
});
