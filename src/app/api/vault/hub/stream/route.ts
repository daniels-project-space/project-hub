import { ConvexClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { convexToJson, type Value } from "convex/values";
import { NextRequest, NextResponse } from "next/server";
import { allowedHubFunction } from "@/lib/hub-transport-contract";
import { boundedHubBody, decodeHubArgs, hasJsonContentType, sameHubOrigin } from "@/lib/hub-transport-server";
import { hasValidVaultSession, VAULT_SESSION_COOKIE } from "@/lib/vault-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_QUERIES = 128;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const STREAM_LIFETIME_MS = 240_000;
const encoder = new TextEncoder();
type Subscription = { key: string; name: string; args: Record<string, Value> };

function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

function subscriptions(body: unknown): Subscription[] {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).join() !== "queries") throw new Error("Invalid request");
  const queries = (body as { queries?: unknown }).queries;
  if (!Array.isArray(queries) || !queries.length || queries.length > MAX_QUERIES) throw new Error("Invalid request");
  const keys = new Set<string>();
  return queries.map((item): Subscription => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid request");
    const obj = item as Record<string, unknown>;
    if (Object.keys(obj).sort().join() !== "args,key,name" || typeof obj.key !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(obj.key) || keys.has(obj.key) || typeof obj.name !== "string" || !allowedHubFunction("query", obj.name)) throw new Error("Invalid request");
    const args = decodeHubArgs(obj.args);
    keys.add(obj.key);
    return { key: obj.key, name: obj.name, args };
  });
}

export async function POST(request: NextRequest) {
  const session = request.cookies.get(VAULT_SESSION_COOKIE)?.value;
  try { if (!hasValidVaultSession(session)) return error(401, "Vault sign-in required."); }
  catch { return error(503, "Vault control is not configured."); }
  if (!sameHubOrigin(request)) return error(403, "Cross-site requests are blocked.");
  if (!hasJsonContentType(request)) return error(415, "JSON is required.");
  let queries: Subscription[];
  try { queries = subscriptions(await boundedHubBody(request)); }
  catch { return error(400, "Invalid subscription request."); }
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) return error(503, "Hub data is not configured.");

  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const client = new ConvexClient(url, { logger: false });
      const unsubscribers: Array<() => void> = [];
      let closed = false;
      const timers: { heartbeat?: ReturnType<typeof setInterval>; deadline?: ReturnType<typeof setTimeout> } = {};
      const close = () => {
        if (closed) return;
        closed = true;
        request.signal.removeEventListener("abort", close);
        if (timers.heartbeat) clearInterval(timers.heartbeat);
        if (timers.deadline) clearTimeout(timers.deadline);
        for (const unsubscribe of unsubscribers) { try { unsubscribe(); } catch { /* Continue cleaning other subscriptions. */ } }
        void client.close().catch(() => {});
        try { controller.close(); } catch { /* Stream was already cancelled. */ }
      };
      cleanup = close;
      const write = (value: object) => {
        if (closed) return;
        try {
          if (!hasValidVaultSession(session)) { close(); return; }
          controller.enqueue(encoder.encode(JSON.stringify(value) + "\n"));
          if ((controller.desiredSize ?? 0) < 0) close();
        } catch { close(); }
      };
      request.signal.addEventListener("abort", close, { once: true });
      if (request.signal.aborted) { close(); return; }
      timers.heartbeat = setInterval(() => write({ type: "heartbeat" }), 15_000);
      timers.deadline = setTimeout(close, STREAM_LIFETIME_MS);
      try {
        for (const query of queries) {
          const reference = makeFunctionReference<"query">(query.name);
          const unsubscribe = client.onUpdate(reference, { ...query.args, vaultSession: session },
            value => write({ type: "data", key: query.key, value: convexToJson(value) }),
            () => write({ type: "error", key: query.key, message: "Hub data could not be loaded." }));
          if (closed) { unsubscribe(); break; }
          unsubscribers.push(unsubscribe);
        }
      } catch { close(); }
    },
    cancel() { cleanup(); },
  }, { highWaterMark: MAX_BUFFER_BYTES, size: chunk => chunk.byteLength });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Content-Type-Options": "nosniff" } });
}
