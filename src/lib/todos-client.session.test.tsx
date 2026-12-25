// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TodosProvider, useTodos } from "./todos-client";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "./hub-session-events";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
const todo = { _id: "fixture", text: "Private synthetic todo", done: false, priority: 0, tags: [], position: 0, createdAt: 1 };
function View() {
  const { todos, access, refresh, add } = useTodos();
  return <><output>{access}:{todos?.map(t => t.text).join(",")}</output><button onClick={() => void refresh()}>refresh</button><button onClick={() => void add({ text: "Synthetic" })}>add</button></>;
}
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; vi.unstubAllGlobals(); document.body.innerHTML = ""; });
const tick = () => new Promise(resolve => setTimeout(resolve, 20));

it("clears on same-tab logout, rejects a late refresh, and reloads after sign-in", async () => {
  let release!: (response: Response) => void;
  let calls = 0;
  const fetchMock = vi.fn(async (url: string) => {
    if (url === "/api/vault/session") return Response.json({ authenticated: true });
    calls++;
    if (calls === 2) return new Promise<Response>(resolve => { release = resolve; });
    return Response.json({ todos: [todo] });
  });
  vi.stubGlobal("fetch", fetchMock);
  const node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  await act(async () => { root!.render(<TodosProvider><View /></TodosProvider>); await tick(); });
  await act(async () => { await tick(); });
  expect(node.textContent).toContain("ready:Private synthetic todo");
  await act(async () => { node.querySelector("button")!.click(); await tick(); });
  expect(release).toBeTypeOf("function");
  await act(async () => { window.dispatchEvent(new CustomEvent(HUB_SESSION_EVENT, { detail: { authenticated: false } })); });
  expect(node.textContent).toContain("unauthorized:");
  expect(node.textContent).not.toContain(todo.text);
  const requestsAtLogout = fetchMock.mock.calls.length;
  await act(async () => { node.querySelectorAll("button")[1].click(); await tick(); });
  expect(fetchMock).toHaveBeenCalledTimes(requestsAtLogout);
  await act(async () => { release(Response.json({ todos: [todo] })); await tick(); });
  expect(node.textContent).toContain("unauthorized:");
  expect(node.textContent).not.toContain(todo.text);
  await act(async () => { window.dispatchEvent(new CustomEvent(HUB_SESSION_EVENT, { detail: { authenticated: true } })); await tick(); });
  expect(node.textContent).toContain("ready:Private synthetic todo");
});

it("clears on a different tab's logout notification", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url === "/api/vault/session" ? Response.json({ authenticated: true }) : Response.json({ todos: [todo] })));
  const node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  await act(async () => { root!.render(<TodosProvider><View /></TodosProvider>); await tick(); });
  await act(async () => { await tick(); });
  expect(node.textContent).toContain(todo.text);
  await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: HUB_SESSION_STORAGE_KEY, newValue: JSON.stringify({ authenticated: false, nonce: "fixture" }) })); });
  expect(node.textContent).toContain("unauthorized:");
  expect(node.textContent).not.toContain(todo.text);
});

it("keeps the newest refresh if an earlier read finishes later", async () => {
  let release!: (response: Response) => void; let reads = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/vault/session") return Response.json({ authenticated: true });
    reads++;
    if (reads === 2) return new Promise<Response>(resolve => { release = resolve; });
    return Response.json({ todos: [{ ...todo, text: reads === 3 ? "Newer synthetic todo" : todo.text }] });
  }));
  const node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  await act(async () => { root!.render(<TodosProvider><View /></TodosProvider>); await tick(); });
  await act(async () => { await tick(); });
  await act(async () => { node.querySelectorAll("button")[0].click(); await tick(); });
  await act(async () => { node.querySelectorAll("button")[0].click(); await tick(); });
  expect(node.textContent).toContain("Newer synthetic todo");
  await act(async () => { release(Response.json({ todos: [todo] })); await tick(); });
  expect(node.textContent).toContain("Newer synthetic todo");
  expect(node.textContent).not.toContain(todo.text);
});

it("ignores a prior session's late write response after a new sign-in", async () => {
  let release!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/vault/session") return Response.json({ authenticated: true });
    if (init?.method === "POST") return new Promise<Response>(resolve => { release = resolve; });
    return Response.json({ todos: [todo] });
  }));
  const node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  await act(async () => { root!.render(<TodosProvider><View /></TodosProvider>); await tick(); });
  await act(async () => { await tick(); });
  await act(async () => { node.querySelectorAll("button")[1].click(); await tick(); });
  await act(async () => { window.dispatchEvent(new CustomEvent(HUB_SESSION_EVENT, { detail: { authenticated: false } })); });
  await act(async () => { window.dispatchEvent(new CustomEvent(HUB_SESSION_EVENT, { detail: { authenticated: true } })); await tick(); });
  expect(node.textContent).toContain("ready:Private synthetic todo");
  await act(async () => { release(Response.json({ error: "old session" }, { status: 401 })); await tick(); });
  expect(node.textContent).toContain("ready:Private synthetic todo");
});
