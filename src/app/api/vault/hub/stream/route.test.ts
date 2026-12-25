// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createVaultSession, VAULT_SESSION_COOKIE } from "@/lib/vault-control";

const fake = vi.hoisted(() => ({
  calls: [] as Array<{ args: Record<string, unknown>; update: (value: unknown) => void; fail: () => void }>,
  unsubscribe: vi.fn(), close: vi.fn(async () => {}), constructed: vi.fn(),
  duringSubscribe: undefined as undefined | (() => void),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {},
  ConvexClient: class {
    constructor() { fake.constructed(); }
    onUpdate(_reference: unknown, args: Record<string, unknown>, update: (value: unknown) => void, fail: () => void) {
      fake.calls.push({ args, update, fail });
      fake.duringSubscribe?.();
      return fake.unsubscribe;
    }
    close() { return fake.close(); }
  },
}));

import { POST } from "./route";

function request(body: unknown, session?: string, opts: { origin?: string; signal?: AbortSignal } = {}) {
  return new NextRequest("https://hub.example/api/vault/hub/stream", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      host: "hub.example",
      origin: opts.origin ?? "https://hub.example",
      ...(session ? { cookie: `${VAULT_SESSION_COOKIE}=${session}` } : {}),
    },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
}
const query = { key: "notes", name: "notes:list", args: {} };

afterEach(() => {
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.clearAllMocks(); fake.calls.length = 0; fake.duringSubscribe = undefined;
});

describe("authenticated Hub subscription transport", () => {
  it("rejects anonymous, cross-origin, unknown, credential-supplied, duplicate, and oversized requests before opening a client", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    const session = createVaultSession();
    expect((await POST(request({ queries: [query] }))).status).toBe(401);
    expect((await POST(request({ queries: [query] }, session, { origin: "https://other.example" }))).status).toBe(403);
    expect((await POST(request({ queries: [{ ...query, name: "secrets:list" }] }, session))).status).toBe(400);
    expect((await POST(request({ queries: [{ ...query, args: { vaultSession: "forged" } }] }, session))).status).toBe(400);
    expect((await POST(request({ queries: [{ ...query, args: { vaultToken: "forged" } }] }, session))).status).toBe(400);
    expect((await POST(request({ queries: [query, query] }, session))).status).toBe(400);
    expect((await POST(request({ queries: [{ ...query, args: { value: "x".repeat(270_000) } }] }, session))).status).toBe(400);
    expect(fake.constructed).not.toHaveBeenCalled();
  });

  it("multiplexes authorized queries without exposing the session and closes every subscription on abort", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    const session = createVaultSession(), abort = new AbortController();
    const response = await POST(request({ queries: [query, { key: "events", name: "events:list", args: {} }] }, session, { signal: abort.signal }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(fake.constructed).toHaveBeenCalledTimes(1);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls.every(call => call.args.vaultSession === session)).toBe(true);
    const reader = response.body!.getReader();
    fake.calls[0].update([{ text: "synthetic note" }]);
    const frame = new TextDecoder().decode((await reader.read()).value);
    expect(JSON.parse(frame)).toEqual({ type: "data", key: "notes", value: [{ text: "synthetic note" }] });
    expect(frame).not.toContain(session);
    abort.abort();
    expect(fake.unsubscribe).toHaveBeenCalledTimes(2);
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect((await reader.read()).done).toBe(true);
  });

  it("closes a live subscription once the signed session expires", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    const session = createVaultSession(Date.now() - 8 * 60 * 60 * 1000 + 1_000);
    const response = await POST(request({ queries: [query] }, session));
    const reader = response.body!.getReader();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect((await reader.read()).done).toBe(true);
  });

  it("releases a subscription if the client disconnects while it is being registered", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    const abort = new AbortController();
    fake.duringSubscribe = () => abort.abort();
    const response = await POST(request({ queries: [query] }, createVaultSession(), { signal: abort.signal }));
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect((await response.body!.getReader().read()).done).toBe(true);
  });
});
