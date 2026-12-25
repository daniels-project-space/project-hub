import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { ConvexError, convexToJson } from "convex/values";
import { NextRequest, NextResponse } from "next/server";
import { allowedHubFunction } from "@/lib/hub-transport-contract";
import { boundedHubBody, decodeHubArgs, hasJsonContentType, sameHubOrigin } from "@/lib/hub-transport-server";
import { hasValidVaultSession, VAULT_SESSION_COOKIE } from "@/lib/vault-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const error = (status: number, message: string) => NextResponse.json({ error: message }, { status, headers });

export async function POST(request: NextRequest) {
  const session = request.cookies.get(VAULT_SESSION_COOKIE)?.value;
  try { if (!hasValidVaultSession(session)) return error(401, "Vault sign-in required."); }
  catch { return error(503, "Vault control is not configured."); }
  if (!sameHubOrigin(request)) return error(403, "Cross-site requests are blocked.");
  if (!hasJsonContentType(request)) return error(415, "JSON is required.");
  let kind: "mutation" | "action", name: string, args: ReturnType<typeof decodeHubArgs>;
  try {
    const body = await boundedHubBody(request);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).sort().join() !== "args,kind,name") throw new Error("Invalid request");
    const value = body as Record<string, unknown>;
    if ((value.kind !== "mutation" && value.kind !== "action") || typeof value.name !== "string" || !allowedHubFunction(value.kind, value.name)) throw new Error("Invalid request");
    kind = value.kind; name = value.name; args = decodeHubArgs(value.args);
  } catch { return error(400, "Invalid Hub request."); }
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) return error(503, "Hub data is not configured.");
  try {
    const client = new ConvexHttpClient(url);
    const callArgs = { ...args, vaultSession: session };
    const result = kind === "mutation"
      ? await client.mutation(makeFunctionReference<"mutation">(name), callArgs)
      : await client.action(makeFunctionReference<"action">(name), callArgs);
    return NextResponse.json({ result: result === undefined ? null : convexToJson(result) }, { headers });
  } catch (failure) {
    const revisionCalls = ["events:update", "events:remove", "expenses:update", "expenses:remove", "trips:update", "trips:reorderItems", "tripExtras:addTodo", "tripExtras:toggleTodo", "tripExtras:removeTodo", "tripExtras:reorderTodos"];
    if (kind === "mutation" && revisionCalls.includes(name) && failure instanceof ConvexError &&
        failure.data && typeof failure.data === "object" && !Array.isArray(failure.data) && failure.data.code === "HUB_REVISION_CONFLICT") {
      return NextResponse.json({ code: "HUB_REVISION_CONFLICT", error: "This item changed elsewhere. Review the current item before trying again." }, { status: 409, headers });
    }
    // The operation may have committed even if the response was lost. Never retry here.
    return error(502, "The operation could not be confirmed. Check its current state before trying again.");
  }
}
