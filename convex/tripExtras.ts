import { mutation, query, type MutationCtx } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import { requireHubDataAccess } from "./lib/hubDataAuth";
import { requireTrip } from "./lib/tripIntegrity";

const hubCredentials = { vaultToken: v.optional(v.string()), vaultSession: v.optional(v.string()) };

/** Reject non-finite numeric inputs (NaN/Infinity) before they reach the DB.
 *  Mirrors the guard in convex/trips.ts / todos.ts so callers get a clear
 *  error instead of a serialization 500. */
function assertFinite(name: string, value: number | undefined): void {
  if (value !== undefined && !Number.isFinite(value)) {
    throw new Error(`Invalid ${name}: must be a finite number`);
  }
}

/** Strip undefined values so ctx.db.patch only touches provided fields. */
function definedOnly<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(obj)) {
    if (val !== undefined) out[k] = val;
  }
  return out;
}

// ===========================================================================
// Trip todos (per-trip checklist) — ordered by `position`
// ===========================================================================

/** All todos for a trip, sorted by position (ascending). Reactive. */
export const listTodos = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId , vaultToken, vaultSession }): Promise<Doc<"tripTodos">[]> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    return (
      await ctx.db
        .query("tripTodos")
        .withIndex("by_trip", (q) => q.eq("tripId", tripId))
        .collect()
    ).sort((a, b) => a.position - b.position);
  },
});

// Optional validators preserve auth-first error handling for legacy callers;
// the shared handler requires both fields and rejects unversioned writes.
const todoOperationArgs = { operationId: v.optional(v.string()), expectedRevision: v.optional(v.number()) };
type TodoOperation = { tripId: Id<"trips">; operationId?: string; expectedRevision?: number };

async function beginTodoOperation(ctx: MutationCtx, args: TodoOperation, kind: string, payload: unknown) {
  const { operationId, expectedRevision, tripId } = args;
  if (!operationId || !/^[A-Za-z0-9_-]{16,128}$/.test(operationId)) throw new Error("Invalid checklist operation identity.");
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision! < 0) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
  const input = JSON.stringify([kind, tripId, expectedRevision, payload]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const fingerprint = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  const previous = await ctx.db.query("tripTodoOperations").withIndex("by_operation", q => q.eq("operationId", operationId)).unique();
  if (previous) {
    if (previous.tripId !== tripId || previous.fingerprint !== fingerprint) throw new Error("Checklist operation identity already used.");
    return { previous, fingerprint, operationId };
  }
  const trip = await ctx.db.get(tripId);
  const revision = trip?.todoRevision ?? 0;
  if (!trip || !Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER || revision !== expectedRevision) {
    throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
  }
  return { trip, revision, fingerprint, operationId };
}

async function finishTodoOperation(ctx: MutationCtx, tripId: Id<"trips">, revision: number, operationId: string, fingerprint: string, todoId?: Id<"tripTodos">) {
  await ctx.db.patch(tripId, { todoRevision: revision + 1 });
  await ctx.db.insert("tripTodoOperations", { tripId, operationId, fingerprint, ...(todoId ? { todoId } : {}), createdAt: Date.now() });
}

/** An atomic snapshot lets clients pair checklist content with its revision. */
export const getTodosState = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    const trip = await ctx.db.get(tripId);
    if (!trip) return null;
    const todos = await ctx.db.query("tripTodos").withIndex("by_trip", q => q.eq("tripId", tripId)).collect();
    return { revision: trip.todoRevision ?? 0, todos: todos.sort((a, b) => a.position - b.position) };
  },
});

export const addTodo = mutation({
  args: { ...hubCredentials, ...todoOperationArgs, tripId: v.id("trips"), text: v.string() },
  handler: async (ctx, { tripId, text, operationId, expectedRevision, vaultToken, vaultSession }): Promise<Id<"tripTodos">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const operation = await beginTodoOperation(ctx, { tripId, operationId, expectedRevision }, "add", { text });
    if (operation.previous) return operation.previous.todoId!;
    const existing = await ctx.db.query("tripTodos").withIndex("by_trip", q => q.eq("tripId", tripId)).collect();
    const position = existing.reduce((m, t) => Math.max(m, t.position), -1) + 1;
    const todoId = await ctx.db.insert("tripTodos", { tripId, text, done: false, position, createdAt: Date.now() });
    await finishTodoOperation(ctx, tripId, operation.revision!, operation.operationId, operation.fingerprint, todoId);
    return todoId;
  },
});

export const toggleTodo = mutation({
  args: { ...hubCredentials, ...todoOperationArgs, tripId: v.optional(v.id("trips")), todoId: v.id("tripTodos") },
  handler: async (ctx, { tripId, todoId, operationId, expectedRevision, vaultToken, vaultSession }): Promise<Id<"tripTodos">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    if (!tripId) throw new Error("Trip identity required.");
    const operation = await beginTodoOperation(ctx, { tripId, operationId, expectedRevision }, "toggle", { todoId });
    if (operation.previous) return operation.previous.todoId!;
    const todo = await ctx.db.get(todoId);
    if (!todo || todo.tripId !== tripId) throw new Error("Checklist item unavailable.");
    await ctx.db.patch(todoId, { done: !todo.done });
    await finishTodoOperation(ctx, tripId, operation.revision!, operation.operationId, operation.fingerprint, todoId);
    return todoId;
  },
});

export const removeTodo = mutation({
  args: { ...hubCredentials, ...todoOperationArgs, tripId: v.optional(v.id("trips")), todoId: v.id("tripTodos") },
  handler: async (ctx, { tripId, todoId, operationId, expectedRevision, vaultToken, vaultSession }): Promise<void> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    if (!tripId) throw new Error("Trip identity required.");
    const operation = await beginTodoOperation(ctx, { tripId, operationId, expectedRevision }, "remove", { todoId });
    if (operation.previous) return;
    const todo = await ctx.db.get(todoId);
    if (!todo || todo.tripId !== tripId) throw new Error("Checklist item unavailable.");
    await ctx.db.delete(todoId);
    await finishTodoOperation(ctx, tripId, operation.revision!, operation.operationId, operation.fingerprint);
  },
});

export const reorderTodos = mutation({
  args: { ...hubCredentials, ...todoOperationArgs, tripId: v.id("trips"), orderedIds: v.array(v.id("tripTodos")) },
  handler: async (ctx, { tripId, orderedIds, operationId, expectedRevision, vaultToken, vaultSession }): Promise<void> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const operation = await beginTodoOperation(ctx, { tripId, operationId, expectedRevision }, "reorder", { orderedIds });
    if (operation.previous) return;
    const rows = await ctx.db.query("tripTodos").withIndex("by_trip", q => q.eq("tripId", tripId)).collect();
    const ids = new Set(rows.map(row => row._id));
    if (orderedIds.length !== ids.size || new Set(orderedIds).size !== ids.size || orderedIds.some(id => !ids.has(id))) {
      throw new Error("Checklist order must include each current item exactly once.");
    }
    for (let position = 0; position < orderedIds.length; position++) await ctx.db.patch(orderedIds[position], { position });
    await finishTodoOperation(ctx, tripId, operation.revision!, operation.operationId, operation.fingerprint);
  },
});

// ===========================================================================
// Trip legs (multi-destination stops) — ordered by `order`
// ===========================================================================

const legPatchValidator = v.object({
  order: v.optional(v.number()),
  city: v.optional(v.string()),
  lat: v.optional(v.number()),
  lng: v.optional(v.number()),
  countryCode: v.optional(v.string()),
  arriveDate: v.optional(v.string()),
  departDate: v.optional(v.string()),
  transportMode: v.optional(v.string()),
  routeDurationText: v.optional(v.string()),
  routeDistanceText: v.optional(v.string()),
  routePolyline: v.optional(v.string()),
});

function compareLegOrder(a: Doc<"tripLegs">, b: Doc<"tripLegs">): number {
  return a.order - b.order || a._creationTime - b._creationTime || a._id.localeCompare(b._id);
}
function nextLegRevision(leg: Doc<"tripLegs">, expected?: number): number {
  const revision = leg.revision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER || expected !== revision) {
    throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
  }
  return revision + 1;
}
async function orderedTripLegs(ctx: MutationCtx, tripId: Id<"trips">) {
  return (await ctx.db.query("tripLegs").withIndex("by_trip", q => q.eq("tripId", tripId)).collect()).sort(compareLegOrder);
}
const clearLegRoute = { routeDurationText: undefined, routeDistanceText: undefined, routePolyline: undefined };

/** All legs for a trip, sorted by order (ascending). Reactive. */
export const listLegs = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId , vaultToken, vaultSession }): Promise<Doc<"tripLegs">[]> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    return (
      await ctx.db
        .query("tripLegs")
        .withIndex("by_trip", (q) => q.eq("tripId", tripId))
        .collect()
    ).sort(compareLegOrder);
  },
});

const legAddArgs = {
  tripId: v.id("trips"), operationId: v.optional(v.string()), city: v.string(),
  lat: v.optional(v.number()), lng: v.optional(v.number()), countryCode: v.optional(v.string()),
  arriveDate: v.optional(v.string()), departDate: v.optional(v.string()),
};
type LegAddInput = { tripId: Id<"trips">; city: string; lat?: number; lng?: number; countryCode?: string; arriveDate?: string; departDate?: string };
async function legAddFingerprint(args: LegAddInput) {
  assertFinite("lat", args.lat); assertFinite("lng", args.lng);
  const input = JSON.stringify([args.tripId, args.city, args.lat ?? null, args.lng ?? null, args.countryCode ?? null, args.arriveDate ?? null, args.departDate ?? null]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function legAddReceipt(ctx: MutationCtx, operationId: string | undefined, args: LegAddInput) {
  if (!operationId || !/^[A-Za-z0-9_-]{16,128}$/.test(operationId)) throw new Error("Invalid stop operation identity.");
  const fingerprint = await legAddFingerprint(args);
  const previous = await ctx.db.query("tripLegAddOperations").withIndex("by_operation", q => q.eq("operationId", operationId)).unique();
  if (previous && (previous.tripId !== args.tripId || previous.fingerprint !== fingerprint)) throw new Error("Stop operation identity already used.");
  return { operationId, fingerprint, previous };
}

/** Append once for each operation identity, even after a lost response. */
export const addLeg = mutation({
  args: { ...hubCredentials, ...legAddArgs },
  handler: async (ctx, { vaultToken, vaultSession, operationId, ...args }): Promise<Id<"tripLegs">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const receipt = await legAddReceipt(ctx, operationId, args);
    if (receipt.previous) {
      if (receipt.previous.state === "cancelled" || !receipt.previous.legId) throw new Error("Stop request was cancelled.");
      return receipt.previous.legId;
    }
    await requireTrip(ctx, args.tripId);
    const existing = await ctx.db.query("tripLegs").withIndex("by_trip", q => q.eq("tripId", args.tripId)).collect();
    const maxOrder = existing.reduce((m, l) => Math.max(m, l.order), -1);
    const legId = await ctx.db.insert("tripLegs", { ...args, order: maxOrder + 1 });
    await ctx.db.insert("tripLegAddOperations", { operationId: receipt.operationId, tripId: args.tripId, fingerprint: receipt.fingerprint, state: "added", legId, createdAt: Date.now() });
    return legId;
  },
});

/** Atomically fence a pending add, or report that it already committed. */
export const cancelLegAdd = mutation({
  args: { ...hubCredentials, ...legAddArgs },
  handler: async (ctx, { vaultToken, vaultSession, operationId, ...args }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const receipt = await legAddReceipt(ctx, operationId, args);
    if (receipt.previous) return receipt.previous.state === "added" ? { status: "added" as const, legId: receipt.previous.legId } : { status: "cancelled" as const };
    await ctx.db.insert("tripLegAddOperations", { operationId: receipt.operationId, tripId: args.tripId, fingerprint: receipt.fingerprint, state: "cancelled", createdAt: Date.now() });
    return { status: "cancelled" as const };
  },
});

/** Update only an observed leg; route results have a separate fenced entry. */
export const updateLeg = mutation({
  args: { ...hubCredentials, legId: v.id("tripLegs"), expectedRevision: v.optional(v.number()), patch: legPatchValidator },
  handler: async (ctx, { legId, expectedRevision, patch, vaultToken, vaultSession }): Promise<Id<"tripLegs">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    if (patch.order !== undefined || patch.routeDurationText !== undefined || patch.routeDistanceText !== undefined || patch.routePolyline !== undefined) throw new Error("Use the guarded leg route or reorder operation.");
    assertFinite("lat", patch.lat); assertFinite("lng", patch.lng);
    const leg = await ctx.db.get(legId);
    if (!leg) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    const revision = nextLegRevision(leg, expectedRevision);
    const locationChanged = (patch.city !== undefined && patch.city !== leg.city) || (patch.lat !== undefined && patch.lat !== leg.lat) || (patch.lng !== undefined && patch.lng !== leg.lng);
    const modeChanged = patch.transportMode !== undefined && patch.transportMode !== leg.transportMode;
    if (locationChanged) {
      const legs = await orderedTripLegs(ctx, leg.tripId);
      const next = legs[legs.findIndex(row => row._id === legId) + 1];
      if (next) await ctx.db.patch(next._id, { ...clearLegRoute, revision: nextLegRevision(next, next.revision ?? 0) });
    }
    await ctx.db.patch(legId, { ...definedOnly(patch), ...(locationChanged || modeChanged ? clearLegRoute : {}), revision });
    return legId;
  },
});

/** Apply a route only to the same adjacent, unchanged pair and selected mode. */
export const applyLegRoute = mutation({
  args: { ...hubCredentials, tripId: v.id("trips"), previousLegId: v.id("tripLegs"), legId: v.id("tripLegs"), expectedPreviousRevision: v.number(), expectedRevision: v.number(), mode: v.string(), route: v.object({ duration: v.string(), distance: v.string(), polyline: v.string() }) },
  handler: async (ctx, { tripId, previousLegId, legId, expectedPreviousRevision, expectedRevision, mode, route, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const legs = await orderedTripLegs(ctx, tripId), index = legs.findIndex(row => row._id === legId);
    const leg = legs[index], previous = legs[index - 1];
    if (!leg || !previous || previous._id !== previousLegId || (previous.revision ?? 0) !== expectedPreviousRevision || leg.transportMode !== mode) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    const revision = nextLegRevision(leg, expectedRevision);
    await ctx.db.patch(legId, { routeDurationText: route.duration, routeDistanceText: route.distance, routePolyline: route.polyline, revision });
    return legId;
  },
});

/** Deleting an observed leg invalidates the next leg's previous route. */
export const removeLeg = mutation({
  args: { ...hubCredentials, legId: v.id("tripLegs"), expectedRevision: v.optional(v.number()) },
  handler: async (ctx, { legId, expectedRevision, vaultToken, vaultSession }): Promise<void> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const leg = await ctx.db.get(legId);
    if (!leg) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    nextLegRevision(leg, expectedRevision);
    const legs = await orderedTripLegs(ctx, leg.tripId), next = legs[legs.findIndex(row => row._id === legId) + 1];
    if (next) await ctx.db.patch(next._id, { ...clearLegRoute, revision: nextLegRevision(next, next.revision ?? 0) });
    await ctx.db.delete(legId);
  },
});

/** Reorder the complete observed leg list, rejecting partial or stale requests. */
export const reorderLegs = mutation({
  args: { ...hubCredentials, tripId: v.id("trips"), orderedIds: v.array(v.id("tripLegs")), expectedOrderedIds: v.optional(v.array(v.id("tripLegs"))) },
  handler: async (ctx, { tripId, orderedIds, expectedOrderedIds, vaultToken, vaultSession }): Promise<void> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await requireTrip(ctx, tripId);
    const legs = await orderedTripLegs(ctx, tripId), current = legs.map(leg => leg._id), ids = new Set(current);
    const valid = (value: Id<"tripLegs">[] | undefined) => !!value && value.length === current.length && new Set(value).size === current.length && value.every(id => ids.has(id));
    const same = (left: Id<"tripLegs">[], right: Id<"tripLegs">[]) => left.every((id, i) => id === right[i]);
    if (!valid(orderedIds) || !valid(expectedOrderedIds)) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    if (same(current, orderedIds)) return;
    if (!same(current, expectedOrderedIds!)) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    const byId = new Map(legs.map(leg => [leg._id, leg]));
    for (const [order, id] of orderedIds.entries()) {
      const leg = byId.get(id)!;
      await ctx.db.patch(id, { order, ...clearLegRoute, revision: nextLegRevision(leg, leg.revision ?? 0) });
    }
  },
});

// ===========================================================================
// Trip flights (connecting journeys) — ordered by `order`
// ===========================================================================

const flightSegmentValidator = v.object({
  from: v.string(),
  to: v.string(),
  depart: v.optional(v.string()),
  arrive: v.optional(v.string()),
  carrier: v.optional(v.string()),
  flightNo: v.optional(v.string()),
});

/** All flights for a trip, sorted by order (ascending). Reactive. */
export const listFlights = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId , vaultToken, vaultSession }): Promise<Doc<"tripFlights">[]> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    return (
      await ctx.db
        .query("tripFlights")
        .withIndex("by_trip", (q) => q.eq("tripId", tripId))
        .collect()
    ).sort((a, b) => a.order - b.order);
  },
});

/** Append a flight (one journey, possibly multi-segment). order auto-assigned
 *  as max+1 within the trip. */
export const addFlight = mutation({
  args: { ...hubCredentials,
    tripId: v.id("trips"),
    segments: v.array(flightSegmentValidator),
    priceGbp: v.optional(v.number()),
    bookLink: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { tripId, segments, priceGbp, bookLink , vaultToken, vaultSession },
  ): Promise<Id<"tripFlights">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await requireTrip(ctx, tripId);
    assertFinite("priceGbp", priceGbp);
    const existing = await ctx.db
      .query("tripFlights")
      .withIndex("by_trip", (q) => q.eq("tripId", tripId))
      .collect();
    const maxOrder = existing.reduce((m, f) => Math.max(m, f.order), -1);
    return await ctx.db.insert("tripFlights", {
      tripId,
      order: maxOrder + 1,
      segments,
      ...(priceGbp !== undefined ? { priceGbp } : {}),
      ...(bookLink !== undefined ? { bookLink } : {}),
    });
  },
});

/** Patch a flight: optional new order and/or a full segments replacement. */
export const updateFlight = mutation({
  args: { ...hubCredentials,
    flightId: v.id("tripFlights"),
    order: v.optional(v.number()),
    segments: v.optional(v.array(flightSegmentValidator)),
  },
  handler: async (ctx, { flightId, order, segments , vaultToken, vaultSession }): Promise<Id<"tripFlights">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    assertFinite("order", order);
    await ctx.db.patch(flightId, definedOnly({ order, segments }));
    return flightId;
  },
});

/** Delete a single flight. */
export const removeFlight = mutation({
  args: { ...hubCredentials, flightId: v.id("tripFlights") },
  handler: async (ctx, { flightId , vaultToken, vaultSession }): Promise<void> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await ctx.db.delete(flightId);
  },
});

// ===========================================================================
// Trip stays (saved deal options) — newest first
// ===========================================================================

/** All stays for a trip, newest first (by createdAt). Reactive. */
/** Lock/unlock a stay as THE booking for its period (2026-07-03). The
 *  trips-overview timeline treats locked stays as committed blocks. */
export const setStayLocked = mutation({
  args: { ...hubCredentials,
    stayId: v.id("tripStays"),
    locked: v.boolean(),
    checkIn: v.optional(v.string()),
    checkOut: v.optional(v.string()),
  },
  handler: async (ctx, { stayId, locked, checkIn, checkOut , vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const patch: Record<string, unknown> = { locked, saved: true };
    if (checkIn !== undefined) patch.checkIn = checkIn;
    if (checkOut !== undefined) patch.checkOut = checkOut;
    await ctx.db.patch(stayId, patch);
    return stayId;
  },
});

export const listStays = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId , vaultToken, vaultSession }): Promise<Doc<"tripStays">[]> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    return (
      await ctx.db
        .query("tripStays")
        .withIndex("by_trip", (q) => q.eq("tripId", tripId))
        .collect()
    ).sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** Insert a stay option (a search result or a manually-saved card). */
export const saveStay = mutation({
  args: { ...hubCredentials,
    tripId: v.id("trips"),
    name: v.string(),
    provider: v.optional(v.string()),
    priceGbp: v.optional(v.number()),
    image: v.optional(v.string()),
    link: v.optional(v.string()),
    freeCancellation: v.optional(v.boolean()),
    payLater: v.optional(v.boolean()),
    lat: v.optional(v.number()),
    lng: v.optional(v.number()),
    checkIn: v.optional(v.string()),
    checkOut: v.optional(v.string()),
    saved: v.optional(v.boolean()),
    locked: v.optional(v.boolean()),
  },
  handler: async (ctx, { vaultToken, vaultSession, ...args }): Promise<Id<"tripStays">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await requireTrip(ctx, args.tripId);
    assertFinite("priceGbp", args.priceGbp);
    assertFinite("lat", args.lat);
    assertFinite("lng", args.lng);
    return await ctx.db.insert("tripStays", { ...args, createdAt: Date.now() });
  },
});

/** Delete a single stay. */
export const removeStay = mutation({
  args: { ...hubCredentials, stayId: v.id("tripStays") },
  handler: async (ctx, { stayId , vaultToken, vaultSession }): Promise<void> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await ctx.db.delete(stayId);
  },
});

/** Toggle/set a stay's `saved` (shortlist) flag. */
export const setStaySaved = mutation({
  args: { ...hubCredentials, stayId: v.id("tripStays"), saved: v.boolean() },
  handler: async (ctx, { stayId, saved , vaultToken, vaultSession }): Promise<Id<"tripStays">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await ctx.db.patch(stayId, { saved });
    return stayId;
  },
});
