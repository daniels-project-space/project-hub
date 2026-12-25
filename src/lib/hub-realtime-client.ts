import { convexToJson, jsonToConvex, type JSONValue, type Value } from "convex/values";
import { allowedHubFunction } from "./hub-transport-contract";

type HubArgs = Record<string, Value | undefined>;
export type HubSnapshot = { value?: Value; error?: string; ready: boolean };
type Entry = { id: string; name: string; args: JSONValue; snapshot: HubSnapshot; listeners: Set<(snapshot: HubSnapshot) => void> };

export class HubConflictError extends Error {
  constructor() { super("This item changed elsewhere."); this.name = "HubConflictError"; }
}

/** One connection per mounted Hub client; all active queries share it. */
export class HubRealtimeClient {
  private entries = new Map<string, Entry>();
  private generation = 0;
  private sequence = 0;
  private pending?: ReturnType<typeof setTimeout>;
  private abort?: AbortController;
  private closed = false;
  private failures = 0;

  watch(name: string, args: HubArgs, listener: (snapshot: HubSnapshot) => void): () => void {
    if (this.closed || !allowedHubFunction("query", name)) throw new Error("This Hub query is not available.");
    const encoded = convexToJson(args), key = name + ":" + JSON.stringify(encoded);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { id: `q${++this.sequence}`, name, args: encoded, snapshot: { ready: false }, listeners: new Set() };
      this.entries.set(key, entry);
      entry.listeners.add(listener);
      this.restart(30);
    } else entry.listeners.add(listener);
    listener(entry.snapshot);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      entry!.listeners.delete(listener);
      if (!entry!.listeners.size) { this.entries.delete(key); this.restart(30); }
    };
  }

  reconnect() { if (!this.closed && this.entries.size) this.restart(30); }

  signOut() {
    this.generation++;
    if (this.pending) clearTimeout(this.pending);
    this.abort?.abort();
    this.failures = 0;
    for (const entry of this.entries.values()) this.publish(entry, { ready: false, error: "Vault sign-in required." });
  }

  dispose() {
    this.closed = true;
    this.generation++;
    if (this.pending) clearTimeout(this.pending);
    this.abort?.abort();
    this.entries.clear();
  }

  async call(kind: "mutation" | "action", name: string, args: HubArgs): Promise<Value> {
    if (this.closed || !allowedHubFunction(kind, name)) throw new Error("This Hub operation is not available.");
    let response: Response;
    try {
      response = await fetch("/api/vault/hub/call", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, name, args: convexToJson(args) }) });
    } catch { throw new Error("The operation could not be confirmed. Check its current state before trying again."); }
    let body: { result?: JSONValue; error?: string; code?: string };
    try { body = await response.json(); } catch { throw new Error("The operation could not be confirmed. Check its current state before trying again."); }
    if (response.status === 409 && body.code === "HUB_REVISION_CONFLICT") throw new HubConflictError();
    if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "The operation could not be confirmed. Check its current state before trying again.");
    if (!("result" in body)) throw new Error("The operation could not be confirmed. Check its current state before trying again.");
    return jsonToConvex(body.result!);
  }

  private restart(delay: number) {
    const generation = ++this.generation;
    this.abort?.abort();
    if (this.pending) clearTimeout(this.pending);
    if (this.closed || !this.entries.size) return;
    this.pending = setTimeout(() => { this.pending = undefined; void this.open(generation); }, delay);
  }

  private publish(entry: Entry, snapshot: HubSnapshot) {
    entry.snapshot = snapshot;
    for (const listener of entry.listeners) listener(snapshot);
  }

  private async open(generation: number) {
    if (this.closed || generation !== this.generation || !this.entries.size) return;
    const entries = [...this.entries.values()], byId = new Map(entries.map(entry => [entry.id, entry]));
    const abort = new AbortController(); this.abort = abort;
    try {
      const response = await fetch("/api/vault/hub/stream", {
        method: "POST", credentials: "same-origin", cache: "no-store", signal: abort.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ queries: entries.map(({ id, name, args }) => ({ key: id, name, args })) }),
      });
      if (generation !== this.generation || this.closed) return;
      if (response.status === 401) {
        for (const entry of entries) this.publish(entry, { ready: false, error: "Vault sign-in required." });
        this.failures = 5;
        throw new Error("Session required");
      }
      if (!response.ok || !response.body) throw new Error("Stream unavailable");
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done || generation !== this.generation || this.closed) break;
          buffer += decoder.decode(value, { stream: true });
          if (buffer.length > 8 * 1024 * 1024) throw new Error("Stream frame too large");
          let newline: number;
          while ((newline = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
            if (!line) continue;
            const frame = JSON.parse(line) as { type?: string; key?: string; value?: JSONValue; message?: string };
            const entry = frame.key ? byId.get(frame.key) : undefined;
            if (!entry) continue;
            if (frame.type === "data" && "value" in frame) { this.failures = 0; this.publish(entry, { ready: true, value: jsonToConvex(frame.value!) }); }
            else if (frame.type === "error") this.publish(entry, { ready: false, error: "Hub data could not be loaded." });
          }
        }
      } finally { await reader.cancel().catch(() => {}); }
    } catch { /* Retry reads only. Mutations and actions are never retried. */ }
    if (!this.closed && generation === this.generation && this.entries.size) {
      const delay = Math.min(30_000, 500 * 2 ** Math.min(this.failures++, 6));
      this.restart(delay);
    }
  }
}
