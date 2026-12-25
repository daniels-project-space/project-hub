// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubConflictError, HubRealtimeClient } from "./hub-realtime-client";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const flush = async () => { for (let i=0; i<5; i++) await Promise.resolve(); };

describe("Hub realtime client", () => {
  it("distinguishes confirmed revision conflicts from uncertain failures without retrying", async () => {
    const fetch = vi.fn(async () => Response.json({ code: "HUB_REVISION_CONFLICT", error: "Changed" }, { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    const client = new HubRealtimeClient();
    await expect(client.call("mutation", "events:update", { id: "fixture", expectedRevision: 0 })).rejects.toBeInstanceOf(HubConflictError);
    expect(fetch).toHaveBeenCalledTimes(1);
    client.dispose();
  });
  it("deduplicates queries, multiplexes subscriptions and clears values on sign-out", async () => {
    vi.useFakeTimers();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const fetch = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(c) { controller = c; } })));
    vi.stubGlobal("fetch", fetch);
    const client = new HubRealtimeClient(), first = vi.fn(), duplicate = vi.fn(), events = vi.fn();
    const stop1 = client.watch("notes:list", {}, first);
    const stop2 = client.watch("notes:list", {}, duplicate);
    const stop3 = client.watch("events:list", {}, events);
    await vi.advanceTimersByTimeAsync(30);
    expect(fetch).toHaveBeenCalledTimes(1);
    const options = fetch.mock.calls[0][1] as unknown as RequestInit;
    const body = JSON.parse(options.body as string);
    expect(body.queries).toHaveLength(2);
    const notesId = body.queries.find((x: { name: string }) => x.name === "notes:list").key;
    const eventsId = body.queries.find((x: { name: string }) => x.name === "events:list").key;
    controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "data", key: notesId, value: [{ text: "Synthetic" }] }) + "\n" + JSON.stringify({ type: "data", key: eventsId, value: [] }) + "\n"));
    await flush();
    expect(first).toHaveBeenLastCalledWith({ ready: true, value: [{ text: "Synthetic" }] });
    expect(duplicate).toHaveBeenLastCalledWith({ ready: true, value: [{ text: "Synthetic" }] });
    expect(events).toHaveBeenLastCalledWith({ ready: true, value: [] });
    client.signOut();
    expect(first).toHaveBeenLastCalledWith({ ready: false, error: "Vault sign-in required." });
    expect((options.signal as AbortSignal).aborted).toBe(true);
    controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "data", key: notesId, value: [{ text: "stale" }] }) + "\n"));
    await flush();
    expect(first).toHaveBeenLastCalledWith({ ready: false, error: "Vault sign-in required." });
    stop1(); stop2(); stop3(); client.dispose();
  });

  it("never automatically repeats a mutation after an uncertain network failure", async () => {
    const fetch = vi.fn(async () => { throw new Error("Synthetic network loss"); });
    vi.stubGlobal("fetch", fetch);
    const client = new HubRealtimeClient();
    await expect(client.call("mutation", "notes:add", { text: "Synthetic" })).rejects.toThrow("could not be confirmed");
    expect(fetch).toHaveBeenCalledTimes(1);
    client.dispose();
  });
});
