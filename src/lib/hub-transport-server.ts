import { jsonToConvex, type JSONValue, type Value } from "convex/values";
import type { NextRequest } from "next/server";

const MAX_BODY_BYTES = 256 * 1024;

export function sameHubOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin"), host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    const url = new URL(origin);
    return url.origin === origin && url.host.toLowerCase() === host.toLowerCase()
      && (url.protocol === "https:" || (process.env.NODE_ENV !== "production" && url.protocol === "http:"));
  } catch { return false; }
}

export async function boundedHubBody(request: NextRequest): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) throw new Error("Invalid request");
  if (!request.body) throw new Error("Invalid request");
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) { await reader.cancel(); throw new Error("Invalid request"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export function decodeHubArgs(input: unknown): Record<string, Value> {
  if (!input || typeof input !== "object" || Array.isArray(input) || "vaultToken" in input || "vaultSession" in input) throw new Error("Invalid request");
  const args = jsonToConvex(input as JSONValue);
  if (!args || typeof args !== "object" || Array.isArray(args) || args instanceof ArrayBuffer) throw new Error("Invalid request");
  return args as Record<string, Value>;
}

export function hasJsonContentType(request: NextRequest): boolean {
  return /^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") ?? "");
}
