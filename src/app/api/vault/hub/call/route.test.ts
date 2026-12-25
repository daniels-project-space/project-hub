// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ConvexError } from "convex/values";
import { createVaultSession, VAULT_SESSION_COOKIE } from "@/lib/vault-control";
const fake = vi.hoisted(() => ({ mutation: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => "fixture-id"), action: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null), constructed: vi.fn() }));
vi.mock("convex/browser", () => ({ ConvexHttpClient: class {
  constructor() { fake.constructed(); }
  mutation(reference: unknown, args: unknown) { return fake.mutation(reference, args); }
  action(reference: unknown, args: unknown) { return fake.action(reference, args); }
} }));
import { POST } from "./route";

const body = { kind: "mutation", name: "notes:add", args: { text: "Synthetic" } };
function request(value: unknown, session?: string, origin = "https://hub.example") {
  return new NextRequest("https://hub.example/api/vault/hub/call", { method: "POST", headers: {
    host: "hub.example", origin, "content-type": "application/json", ...(session ? { cookie: `${VAULT_SESSION_COOKIE}=${session}` } : {}),
  }, body: JSON.stringify(value) });
}
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); fake.mutation.mockReset().mockResolvedValue("fixture-id"); fake.action.mockReset().mockResolvedValue(null); });

describe("authenticated Hub operation transport", () => {
  it("returns a successful JSON null for a mutation with no return value", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    fake.mutation.mockResolvedValueOnce(undefined);
    const response = await POST(request({ kind: "mutation", name: "trips:reorderItems", args: {} }, createVaultSession()));
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ result: null });
  });
  it("returns a successful JSON null for an action with no return value", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    fake.action.mockResolvedValueOnce(undefined);
    const response = await POST(request({ kind: "action", name: "travelActions:flightStatus", args: {} }, createVaultSession()));
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ result: null });
  });
  it("reports only a recognized revision conflict as confirmed, without exposing error details", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    const session = createVaultSession();
    const event = { kind: "mutation", name: "events:update", args: { id: "fixture", expectedRevision: 0 } };
    fake.mutation.mockRejectedValueOnce(new ConvexError({ code: "HUB_REVISION_CONFLICT", secret: "must-not-leak" }));
    const conflict = await POST(request(event, session));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ code: "HUB_REVISION_CONFLICT", error: "This item changed elsewhere. Review the current item before trying again." });
    fake.mutation.mockRejectedValueOnce(new ConvexError({ code: "HUB_REVISION_CONFLICT", secret: "must-not-leak" }));
    const trip = await POST(request({ kind: "mutation", name: "trips:update", args: { tripId: "fixture", patch: { notes: "Draft" }, expectedNotesRevision: 0 } }, session));
    expect(trip.status).toBe(409);
    expect(await trip.json()).toEqual({ code: "HUB_REVISION_CONFLICT", error: "This item changed elsewhere. Review the current item before trying again." });
    for (const name of ["trips:reorderItems", "tripExtras:addTodo", "tripExtras:toggleTodo", "tripExtras:removeTodo", "tripExtras:reorderTodos"]) {
      fake.mutation.mockRejectedValueOnce(new ConvexError({ code: "HUB_REVISION_CONFLICT", secret: "must-not-leak" }));
      const response = await POST(request({ kind: "mutation", name, args: {} }, session));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ code: "HUB_REVISION_CONFLICT", error: "This item changed elsewhere. Review the current item before trying again." });
    }
    fake.mutation.mockRejectedValueOnce(new ConvexError({ code: "HUB_REVISION_CONFLICT" }));
    expect((await POST(request(body, session))).status).toBe(502);
    fake.mutation.mockRejectedValueOnce(new Error("HUB_REVISION_CONFLICT"));
    expect((await POST(request(event, session))).status).toBe(502);
  });
  it("rejects unauthorized, cross-origin, non-allowlisted and supplied-credential calls before connecting", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    const session = createVaultSession();
    expect((await POST(request(body))).status).toBe(401);
    expect((await POST(request(body, session, "https://other.example"))).status).toBe(403);
    expect((await POST(request({ ...body, name: "secrets:upsertOne" }, session))).status).toBe(400);
    expect((await POST(request({ ...body, args: { text: "x", vaultToken: "forged" } }, session))).status).toBe(400);
    expect(fake.constructed).not.toHaveBeenCalled();
  });
  it("injects the owner session server-side, returns the result, and never forwards a raw failure", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    const session = createVaultSession();
    const response = await POST(request(body, session));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "fixture-id" });
    expect(fake.mutation).toHaveBeenCalledTimes(1);
    expect(fake.mutation.mock.calls[0][1]).toEqual({ text: "Synthetic", vaultSession: session });
    fake.mutation.mockRejectedValueOnce(new Error("synthetic-secret-provider-error"));
    const failed = await POST(request(body, session));
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain("synthetic-secret-provider-error");
    expect(fake.mutation).toHaveBeenCalledTimes(2);
  });
});
