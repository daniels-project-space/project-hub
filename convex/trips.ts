import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { convexToJson, jsonToConvex, ConvexError, v, type Infer, type Value } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import { requireHubDataAccess } from "./lib/hubDataAuth";
import { requireHubTravelAction } from "./vaultAuth";
import { internal } from "./_generated/api";
import { newTripValidator } from "./lib/plannerShapes";
import { requireTrip, requireTripDay } from "./lib/tripIntegrity";

const hubCredentials = { vaultToken: v.optional(v.string()), vaultSession: v.optional(v.string()) };

async function selectionState(ctx: QueryCtx | MutationCtx) {
  const row = await ctx.db.query("tripSelection").withIndex("by_key", q => q.eq("key", "active")).unique();
  const revision = row?.revision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
  return { row, revision };
}

async function advanceSelection(ctx: MutationCtx, state: Awaited<ReturnType<typeof selectionState>>) {
  if (state.row) await ctx.db.patch(state.row._id, { revision: state.revision + 1 });
  else await ctx.db.insert("tripSelection", { key: "active", revision: state.revision + 1 });
}

async function activateTrip(ctx: MutationCtx, tripId: Id<"trips">, expected: number | undefined) {
  const state = await selectionState(ctx);
  const actives = await ctx.db.query("trips").withIndex("by_active", q => q.eq("active", true)).collect();
  const target = await ctx.db.get(tripId);
  if (!target || !Number.isSafeInteger(expected) || expected! < 0) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
  const alreadySelected = actives.length === 1 && actives[0]._id === tripId;
  if (state.revision !== expected) {
    if (state.revision === expected! + 1 && alreadySelected) return tripId;
    throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
  }
  if (alreadySelected) return tripId;
  const bump = (trip: Doc<"trips">) => {
    const revision = trip.metadataRevision ?? 0;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    return revision + 1;
  };
  for (const trip of actives) if (trip._id !== tripId) await ctx.db.patch(trip._id, { active: false, metadataRevision: bump(trip) });
  if (!target.active) await ctx.db.patch(tripId, { active: true, metadataRevision: bump(target) });
  await advanceSelection(ctx, state);
  return tripId;
}

/** Reject non-finite numeric inputs (NaN/Infinity) before they reach the DB.
 *  Mirrors the guard in convex/todos.ts / events.ts so callers get a clear
 *  error instead of a serialization 500. */
function assertFinite(name: string, value: number | undefined): void {
  if (value !== undefined && !Number.isFinite(value)) {
    throw new Error(`Invalid ${name}: must be a finite number`);
  }
}

// ---------------------------------------------------------------------------
// Validators (shared shapes — keep handlers small + DRY)
// ---------------------------------------------------------------------------

/** Patchable trip fields (everything except createdAt, which is immutable). */
const tripPatchValidator = v.object({
  title: v.optional(v.string()),
  startDate: v.optional(v.string()),
  endDate: v.optional(v.string()),
  budgetGbp: v.optional(v.number()),
  currency: v.optional(v.string()),
  originCity: v.optional(v.string()),
  destCity: v.optional(v.string()),
  destLat: v.optional(v.number()),
  destLng: v.optional(v.number()),
  destCountryCode: v.optional(v.string()),
  status: v.optional(v.string()),
  active: v.optional(v.boolean()),
  travelers: v.optional(v.number()), // permanent per-trip search preference
  stayStyle: v.optional(v.string()), // "villas" | "hotels" | "any"
  // v3 multi-mode (Stage 0) — so Stage 1 can persist these via trips.update.
  mode: v.optional(v.string()), // "planner" | "deal" | "trip"
  categories: v.optional(v.array(v.string())),
  notes: v.optional(v.string()),
});

/** Patchable item fields (everything except tripId/dayId, which are structural). */
const itemPatchValidator = v.object({
  kind: v.optional(v.string()),
  sortOrder: v.optional(v.number()),
  startTime: v.optional(v.string()),
  endTime: v.optional(v.string()),
  title: v.optional(v.string()),
  description: v.optional(v.string()),
  priceGbp: v.optional(v.number()),
  status: v.optional(v.string()),
  lat: v.optional(v.number()),
  lng: v.optional(v.number()),
  address: v.optional(v.string()),
  link: v.optional(v.string()),
  image: v.optional(v.string()),
  rating: v.optional(v.number()),
  tags: v.optional(v.array(v.string())),
  durationMin: v.optional(v.number()), // v3 (Stage 0) — resizable-timeline duration
});

/** Item shape accepted by the bulk replaceItinerary mutation (no ids — those
 *  are minted on insert; tripId/dayId/sortOrder are assigned by the handler). */
const bulkItemValidator = v.object({
  kind: v.string(),
  title: v.string(),
  startTime: v.optional(v.string()),
  endTime: v.optional(v.string()),
  description: v.optional(v.string()),
  priceGbp: v.optional(v.number()),
  status: v.optional(v.string()),
  lat: v.optional(v.number()),
  lng: v.optional(v.number()),
  address: v.optional(v.string()),
  link: v.optional(v.string()),
  image: v.optional(v.string()),
  rating: v.optional(v.number()),
  tags: v.optional(v.array(v.string())),
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Strip undefined values so ctx.db.patch only touches provided fields. */
function definedOnly<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(obj)) {
    if (val !== undefined) out[k] = val;
  }
  return out;
}

/** Delete every day + item belonging to a trip (cascade). Used by remove and
 *  replaceItinerary. */
async function deleteTripChildren(
  ctx: MutationCtx,
  tripId: Id<"trips">,
): Promise<void> {
  const items = await ctx.db
    .query("tripItems")
    .withIndex("by_trip", (q) => q.eq("tripId", tripId))
    .collect();
  for (const it of items) await ctx.db.delete(it._id);
  const days = await ctx.db
    .query("tripDays")
    .withIndex("by_trip", (q) => q.eq("tripId", tripId))
    .collect();
  for (const d of days) await ctx.db.delete(d._id);
}

/** Combine an ISO date (YYYY-MM-DD) + optional HH:MM time into epoch ms (UTC).
 *  Returns undefined when there's no date to anchor on. */
function toEpochMs(date: string | undefined, time: string | undefined): number | undefined {
  if (!date) return undefined;
  const t = time && /^\d{2}:\d{2}$/.test(time) ? time : "00:00";
  const ms = new Date(`${date}T${t}:00Z`).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** All trips, newest first. */
export const list = query({
  args: { ...hubCredentials,},
  handler: async (ctx, auth): Promise<Doc<"trips">[]> => {
    await requireHubDataAccess(ctx, auth, false);
    return await ctx.db
      .query("trips")
      .withIndex("by_createdAt")
      .order("desc")
      .collect();
  },
});

/** Small protected snapshot for revision-fenced budget controls. */
export const getBudget = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    const trip = await ctx.db.get(tripId);
    return trip ? { budgetGbp: trip.budgetGbp, revision: trip.budgetRevision ?? 0 } : null;
  },
});

/** Stable order shared by the read model and guarded reorder mutation. */
function compareItemOrder(a: Doc<"tripItems">, b: Doc<"tripItems">): number {
  return a.sortOrder - b.sortOrder || a._creationTime - b._creationTime || a._id.localeCompare(b._id);
}

/** Full reactive view of one trip: the trip plus its days (sorted by dayIndex)
 *  and items (sorted by dayId then sortOrder). Drives the live widget UI.
 *  Returns null when the trip doesn't exist. */
async function readTripFull(ctx: QueryCtx, tripId: Id<"trips">): Promise<{
    trip: Doc<"trips">;
    days: Doc<"tripDays">[];
    items: Doc<"tripItems">[];
  } | null> {
    const trip = await ctx.db.get(tripId);
    if (!trip) return null;

    const days = (
      await ctx.db
        .query("tripDays")
        .withIndex("by_trip", (q) => q.eq("tripId", tripId))
        .collect()
    ).sort((a, b) => a.dayIndex - b.dayIndex);

    const dayOrder = new Map<string, number>();
    days.forEach((d, i) => dayOrder.set(d._id, i));

    const items = (
      await ctx.db
        .query("tripItems")
        .withIndex("by_trip", (q) => q.eq("tripId", tripId))
        .collect()
    ).sort((a, b) => {
      const da = dayOrder.get(a.dayId) ?? Number.MAX_SAFE_INTEGER;
      const db = dayOrder.get(b.dayId) ?? Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
      return compareItemOrder(a, b);
    });

    return { trip, days, items };
}

export const getFull = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    return await readTripFull(ctx, tripId);
  },
});

export const _getFullForTravel = internalQuery({
  args: { tripId: v.id("trips") },
  handler: async (ctx, { tripId }) => await readTripFull(ctx, tripId),
});

// ---------------------------------------------------------------------------
// Trip mutations
// ---------------------------------------------------------------------------

/** Create a trip. Returns the new tripId. */
export const create = mutation({
  args: { ...hubCredentials,
    title: v.string(),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    budgetGbp: v.optional(v.number()),
    currency: v.optional(v.string()),
    originCity: v.optional(v.string()),
    destCity: v.optional(v.string()),
    destLat: v.optional(v.number()),
    destLng: v.optional(v.number()),
    destCountryCode: v.optional(v.string()),
    status: v.optional(v.string()),
    active: v.optional(v.boolean()),
  },
  handler: async (ctx, { vaultToken, vaultSession, ...args }): Promise<Id<"trips">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    if (args.active) throw new Error("Use the guarded active-trip selection after creating a trip");
    assertFinite("budgetGbp", args.budgetGbp);
    assertFinite("destLat", args.destLat);
    assertFinite("destLng", args.destLng);
    return await ctx.db.insert("trips", { ...args, createdAt: Date.now() });
  },
});

/** Patch a trip's fields (only provided keys are written). */
export const update = mutation({
  args: { ...hubCredentials, tripId: v.id("trips"), patch: tripPatchValidator, expectedNotesRevision: v.optional(v.number()), expectedBudgetRevision: v.optional(v.number()), expectedMetadataRevision: v.optional(v.number()) },
  handler: async (ctx, { tripId, patch, expectedNotesRevision, expectedBudgetRevision, expectedMetadataRevision, vaultToken, vaultSession }): Promise<Id<"trips">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    if (patch.active !== undefined) throw new Error("Use the guarded active-trip selection");
    assertFinite("budgetGbp", patch.budgetGbp);
    assertFinite("destLat", patch.destLat);
    assertFinite("destLng", patch.destLng);
    const changes = definedOnly(patch);
    const metadataKeys = Object.keys(changes).filter(key => key !== "notes" && key !== "budgetGbp");
    if (metadataKeys.length) {
      const current = await ctx.db.get(tripId), revision = current?.metadataRevision ?? 0;
      if (!current || !Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(expectedMetadataRevision) || expectedMetadataRevision! < 0) {
        throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
      }
      const same = metadataKeys.every(key => JSON.stringify(current[key as keyof Doc<"trips">]) === JSON.stringify(changes[key]));
      if (revision !== expectedMetadataRevision) {
        if (revision === expectedMetadataRevision! + 1 && metadataKeys.length === Object.keys(changes).length && same) return tripId;
        throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
      }
      if (!same) {
        if (revision >= Number.MAX_SAFE_INTEGER) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
        changes.metadataRevision = revision + 1;
      }
    }
    if (patch.notes !== undefined) {
      const current = await ctx.db.get(tripId);
      const revision = current?.notesRevision ?? 0;
      if (!current || !Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(expectedNotesRevision) || expectedNotesRevision! < 0) {
        throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
      }
      if (revision !== expectedNotesRevision) {
        if (revision === expectedNotesRevision! + 1 && Object.keys(changes).length === 1 && current.notes === patch.notes) return tripId;
        throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
      }
      if (current.notes !== patch.notes) {
        if (revision >= Number.MAX_SAFE_INTEGER) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
        changes.notesRevision = revision + 1;
      }
    }
    if (patch.budgetGbp !== undefined) {
      const current = await ctx.db.get(tripId);
      const revision = current?.budgetRevision ?? 0;
      if (!current || !Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(expectedBudgetRevision) || expectedBudgetRevision! < 0) {
        throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
      }
      if (revision !== expectedBudgetRevision) {
        if (revision === expectedBudgetRevision! + 1 && Object.keys(changes).length === 1 && current.budgetGbp === patch.budgetGbp) return tripId;
        throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
      }
      if (current.budgetGbp !== patch.budgetGbp) {
        if (revision >= Number.MAX_SAFE_INTEGER) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
        changes.budgetRevision = revision + 1;
      }
    }
    await ctx.db.patch(tripId, changes);
    return tripId;
  },
});

/** Delete a trip and cascade-delete ALL its per-trip rows: days + items (shared
 *  helper) plus the v3 extras (todos / legs / flights / stays). Each extra table
 *  is read via its `by_trip` index. Kept separate from deleteTripChildren so
 *  replaceItinerary (which only rewrites days/items) never wipes the extras. */
export const remove = mutation({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId , vaultToken, vaultSession }): Promise<void> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const trip = await ctx.db.get(tripId);
    if (trip?.active) await advanceSelection(ctx, await selectionState(ctx));
    await deleteTripChildren(ctx, tripId);
    for (const table of [
      "tripTodos",
      "tripLegs",
      "tripFlights",
      "tripStays",
    ] as const) {
      const rows = await ctx.db
        .query(table)
        .withIndex("by_trip", (q) => q.eq("tripId", tripId))
        .collect();
      for (const row of rows) await ctx.db.delete(row._id);
    }
    await ctx.db.delete(tripId);
  },
});

export const getActiveSelection = query({
  args: hubCredentials,
  handler: async (ctx, { vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    return { revision: (await selectionState(ctx)).revision };
  },
});

/** Mark one trip active, clearing active on all others. */
export const setActive = mutation({
  args: { ...hubCredentials, tripId: v.id("trips"), expectedSelectionRevision: v.optional(v.number()) },
  handler: async (ctx, { tripId, expectedSelectionRevision, vaultToken, vaultSession }): Promise<Id<"trips">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    return await activateTrip(ctx, tripId, expectedSelectionRevision);
  },
});

// ---------------------------------------------------------------------------
// Day mutations
// ---------------------------------------------------------------------------

/** Append a day to a trip. Returns the new dayId. */
export const addDay = mutation({
  args: { ...hubCredentials,
    tripId: v.id("trips"),
    date: v.optional(v.string()),
    dayIndex: v.number(),
    summary: v.optional(v.string()),
    weather: v.optional(v.any()),
  },
  handler: async (ctx, { vaultToken, vaultSession, ...args }): Promise<Id<"tripDays">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    assertFinite("dayIndex", args.dayIndex);
    await requireTrip(ctx, args.tripId);
    return await ctx.db.insert("tripDays", args);
  },
});

// ---------------------------------------------------------------------------
// Item mutations
// ---------------------------------------------------------------------------

/** Append an item to a day. sortOrder auto-assigned as max+1 within that day. */
export const addItem = mutation({
  args: { ...hubCredentials,
    tripId: v.id("trips"),
    dayId: v.id("tripDays"),
    kind: v.string(),
    title: v.string(),
    startTime: v.optional(v.string()),
    endTime: v.optional(v.string()),
    description: v.optional(v.string()),
    priceGbp: v.optional(v.number()),
    status: v.optional(v.string()),
    lat: v.optional(v.number()),
    lng: v.optional(v.number()),
    address: v.optional(v.string()),
    link: v.optional(v.string()),
    image: v.optional(v.string()),
    rating: v.optional(v.number()),
    tags: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { vaultToken, vaultSession, ...args }): Promise<Id<"tripItems">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    assertFinite("priceGbp", args.priceGbp);
    assertFinite("lat", args.lat);
    assertFinite("lng", args.lng);
    assertFinite("rating", args.rating);
    await requireTripDay(ctx, args.tripId, args.dayId);
    const siblings = await ctx.db
      .query("tripItems")
      .withIndex("by_day", (q) => q.eq("dayId", args.dayId))
      .collect();
    const maxSort = siblings.reduce((m, it) => Math.max(m, it.sortOrder), -1);
    return await ctx.db.insert("tripItems", { ...args, sortOrder: maxSort + 1 });
  },
});

async function updateTripItem(ctx: MutationCtx, itemId: Id<"tripItems">, patch: Infer<typeof itemPatchValidator>) {
    assertFinite("priceGbp", patch.priceGbp);
    assertFinite("lat", patch.lat);
    assertFinite("lng", patch.lng);
    assertFinite("rating", patch.rating);
    assertFinite("sortOrder", patch.sortOrder);
    assertFinite("durationMin", patch.durationMin);
    await ctx.db.patch(itemId, definedOnly(patch));
    return itemId;
}

/** Patch an item's fields (only provided keys are written). */
export const updateItem = mutation({
  args: { ...hubCredentials, itemId: v.id("tripItems"), patch: itemPatchValidator },
  handler: async (ctx, { itemId, patch, vaultToken, vaultSession }): Promise<Id<"tripItems">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    if (patch.sortOrder !== undefined) throw new Error("Use the guarded itinerary reorder operation.");
    return await updateTripItem(ctx, itemId, patch);
  },
});

/** Serialize public and scheduled provider work without expiring an uncertain run. */
export const _claimPlaceEnrichment = internalMutation({
  args: { tripId: v.id("trips"), token: v.string() },
  handler: async (ctx, { tripId, token }) => {
    if (!await ctx.db.get(tripId)) return { claimed: false, reason: "trip not found" };
    const running = await ctx.db.query("placeEnrichmentRuns").withIndex("by_trip", q => q.eq("tripId", tripId)).unique();
    if (running) return { claimed: false, reason: "enrichment already in progress" };
    await ctx.db.insert("placeEnrichmentRuns", { tripId, token, startedAt: Date.now(), phase: "prepared" });
    return { claimed: true };
  },
});

/** This transition fences a worker whose prepared claim was recovered. */
export const _startPlaceEnrichmentProvider = internalMutation({
  args: { tripId: v.id("trips"), token: v.string() },
  handler: async (ctx, { tripId, token }) => {
    const running = await ctx.db.query("placeEnrichmentRuns").withIndex("by_trip", q => q.eq("tripId", tripId)).unique();
    if (!running || running.token !== token || running.phase !== "prepared") return false;
    await ctx.db.patch(running._id, { phase: "provider_started" });
    return true;
  },
});

/** An owner can inspect a claim without exposing its worker token. */
export const getPlaceEnrichmentState = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    const run = await ctx.db.query("placeEnrichmentRuns").withIndex("by_trip", q => q.eq("tripId", tripId)).unique();
    return run ? { runId: run._id, startedAt: run.startedAt, phase: run.phase ?? "provider_started" } : null;
  },
});

/** Never clear a run that might have reached a paid provider. */
export const clearPreparedPlaceEnrichment = mutation({
  args: { ...hubCredentials, tripId: v.id("trips"), expectedRunId: v.id("placeEnrichmentRuns") },
  handler: async (ctx, { tripId, expectedRunId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const run = await ctx.db.query("placeEnrichmentRuns").withIndex("by_trip", q => q.eq("tripId", tripId)).unique();
    if (!run || run._id !== expectedRunId || run.phase !== "prepared") return false;
    await ctx.db.delete(run._id);
    return true;
  },
});

export const _releasePlaceEnrichment = internalMutation({
  args: { tripId: v.id("trips"), token: v.string() },
  handler: async (ctx, { tripId, token }) => {
    const running = await ctx.db.query("placeEnrichmentRuns").withIndex("by_trip", q => q.eq("tripId", tripId)).unique();
    if (!running || running.token !== token) return false;
    await ctx.db.delete(running._id);
    return true;
  },
});

export const _applyPlaceEnrichment = internalMutation({
  args: {
    tripId: v.id("trips"), itemId: v.id("tripItems"),
    expected: v.object({ title: v.string(), kind: v.string(), address: v.optional(v.string()), destCity: v.string() }),
    patch: v.object({ image: v.optional(v.string()), link: v.optional(v.string()) }),
    uploadedImageId: v.optional(v.id("_storage")),
  },
  handler: async (ctx, { tripId, itemId, expected, patch, uploadedImageId }) => {
    const encodedRequest = JSON.stringify([tripId, itemId, expected.title, expected.kind, expected.address ?? null, expected.destCity, patch.image ?? null, patch.link ?? null]);
    const requestDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(encodedRequest));
    const request = Array.from(new Uint8Array(requestDigest), byte => byte.toString(16).padStart(2, "0")).join("");
    if (uploadedImageId) {
      const receipt = await ctx.db.query("placeEnrichmentReceipts").withIndex("by_storage", q => q.eq("storageId", uploadedImageId)).unique();
      if (receipt) {
        if (receipt.request !== request) throw new Error("Upload already belongs to a different enrichment request.");
        return { applied: receipt.applied };
      }
    }
    const item = await ctx.db.get(itemId);
    const trip = await ctx.db.get(tripId);
    const eligible = item && trip && item.tripId === tripId && item.title === expected.title && item.kind === expected.kind &&
      item.address === expected.address && (trip.destCity ?? "") === expected.destCity;
    const changes: { image?: string; link?: string } = {};
    if (eligible && !item.image && patch.image) changes.image = patch.image;
    if (eligible && !item.link && patch.link) changes.link = patch.link;
    const applied = !!(changes.image || changes.link);
    // The receipt, file decision and item patch belong to the same transaction.
    // An uncertain replay therefore cannot delete a previously accepted image.
    if (uploadedImageId) {
      if (!changes.image) await ctx.storage.delete(uploadedImageId);
      await ctx.db.insert("placeEnrichmentReceipts", { storageId: uploadedImageId, request, applied });
    }
    if (applied) await ctx.db.patch(itemId, changes);
    return { applied };
  },
});

/** Delete a single item. */
export const removeItem = mutation({
  args: { ...hubCredentials, itemId: v.id("tripItems") },
  handler: async (ctx, { itemId , vaultToken, vaultSession }): Promise<void> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await ctx.db.delete(itemId);
  },
});

/** Compare the full observed day order before applying a complete permutation. */
export const reorderItems = mutation({
  args: { ...hubCredentials, dayId: v.id("tripDays"), orderedItemIds: v.array(v.id("tripItems")), expectedOrderedItemIds: v.optional(v.array(v.id("tripItems"))) },
  handler: async (ctx, { dayId, orderedItemIds, expectedOrderedItemIds, vaultToken, vaultSession }): Promise<void> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const day = await ctx.db.get(dayId);
    if (!day) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    await requireTrip(ctx, day.tripId);
    const items = await ctx.db.query("tripItems").withIndex("by_day", q => q.eq("dayId", dayId)).collect();
    if (items.some(item => item.tripId !== day.tripId)) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    const current = items.sort(compareItemOrder).map(item => item._id);
    const currentSet = new Set(current);
    const valid = (ids: Id<"tripItems">[] | undefined) => !!ids && ids.length === current.length && new Set(ids).size === current.length && ids.every(id => currentSet.has(id));
    if (!valid(expectedOrderedItemIds) || !valid(orderedItemIds)) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    const same = (left: Id<"tripItems">[], right: Id<"tripItems">[]) => left.every((id, i) => id === right[i]);
    // A replay of the exact resulting order is harmless even after a lost response.
    if (same(current, orderedItemIds)) return;
    if (!same(current, expectedOrderedItemIds!)) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    for (let order = 0; order < orderedItemIds.length; order++) await ctx.db.patch(orderedItemIds[order], { sortOrder: order });
  },
});

/** Set an item's planned→done→skip status. */
export const setItemStatus = mutation({
  args: { ...hubCredentials,
    itemId: v.id("tripItems"),
    status: v.union(v.literal("planned"), v.literal("done"), v.literal("skip")),
  },
  handler: async (ctx, { itemId, status , vaultToken, vaultSession }): Promise<Id<"tripItems">> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await ctx.db.patch(itemId, { status });
    return itemId;
  },
});

// ---------------------------------------------------------------------------
// Save → calendar
// ---------------------------------------------------------------------------

/** Insert a calendar `events` row for every dated/timed item in the trip.
 *  Maps onto the existing events schema:
 *    title    ← item.title
 *    start    ← epoch ms from (day.date + item.startTime), required to emit
 *    end      ← epoch ms from (day.date + item.endTime) when present
 *    allDay   ← true when the item has no startTime
 *    color    ← "brass" (events default)
 *    location ← item.address
 *    notes    ← item.description
 *    source   ← "trip" (additive tag so trip-sourced events are identifiable)
 *  Items without a resolvable date are reported as skipped. Existing exports,
 *  removals and ambiguous or changed events are reported without overwriting. */
export const saveToCalendar = mutation({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId , vaultToken, vaultSession }): Promise<{ inserted: number; alreadyExported: number; removed: number; needsReview: number; undated: number }> => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await requireTrip(ctx, tripId);
    const days = await ctx.db
      .query("tripDays")
      .withIndex("by_trip", (q) => q.eq("tripId", tripId))
      .collect();
    const dateByDay = new Map<string, string | undefined>();
    for (const d of days) dateByDay.set(d._id, d.date);

    const items = await ctx.db
      .query("tripItems")
      .withIndex("by_trip", (q) => q.eq("tripId", tripId))
      .collect();
    const calendarIdentities = new Set<string>();
    for (const item of items) {
      const identity = item.calendarItemId ?? item._id;
      if (calendarIdentities.has(identity)) throw new Error("Trip export identities need review.");
      calendarIdentities.add(identity);
    }

    let inserted = 0, alreadyExported = 0, removed = 0, needsReview = 0, undated = 0;
    for (const it of items) {
      const date = dateByDay.get(it.dayId);
      const start = toEpochMs(date, it.startTime);
      const end = toEpochMs(date, it.endTime);
      const calendarItemId = it.calendarItemId ?? it._id;
      const originalItem = it.calendarItemId ? await ctx.db.get(it.calendarItemId) : null;
      if (originalItem && originalItem.tripId !== tripId) throw new Error("Trip export identity does not match.");
      const receipt = await ctx.db.query("tripCalendarExports").withIndex("by_item", q => q.eq("itemId", calendarItemId)).unique();
      if (receipt) {
        if (receipt.tripId !== tripId) throw new Error("Trip export identity does not match.");
        const event = await ctx.db.get(receipt.eventId);
        if (!event) removed++;
        else if (start === undefined || event.title !== it.title || event.start !== start ||
          (event.end ?? null) !== (end ?? null) || event.allDay !== !it.startTime ||
          (event.location ?? null) !== (it.address ?? null) || (event.notes ?? null) !== (it.description ?? null)) needsReview++;
        else alreadyExported++;
        continue;
      }
      if (start === undefined) { undated++; continue; }
      // Older exports have no item identity. An exact match is ambiguous; do
      // not guess ownership or overwrite the existing event. Large same-time
      // sets also need review instead of an unbounded scan or false certainty.
      const sameTime = await ctx.db.query("events").withIndex("by_start", q => q.eq("start", start)).take(101);
      if (sameTime.length > 100 || sameTime.some(event => event.source === "trip" && event.title === it.title)) {
        needsReview++;
        continue;
      }
      const eventId = await ctx.db.insert("events", {
        title: it.title,
        start,
        end,
        allDay: !it.startTime,
        color: "brass",
        location: it.address,
        notes: it.description,
        source: "trip",
      });
      await ctx.db.insert("tripCalendarExports", { tripId, itemId: calendarItemId, eventId, createdAt: Date.now() });
      inserted += 1;
    }
    return { inserted, alreadyExported, removed, needsReview, undated };
  },
});

// ---------------------------------------------------------------------------
// Bulk replace (planner action target)
// ---------------------------------------------------------------------------

/** Atomically replace a trip's whole itinerary: delete existing days + items,
 *  then insert the provided day/item structure. sortOrder is assigned from each
 *  item's array position. The wave-2a planner action calls this with the LLM's
 *  validated output. */
const plannedDaysValidator = v.array(
  v.object({
    date: v.optional(v.string()),
    dayIndex: v.number(),
    summary: v.optional(v.string()),
    weather: v.optional(v.any()),
    items: v.array(bulkItemValidator),
  }),
);

type PlannedDays = Infer<typeof plannedDaysValidator>;

async function writeItinerary(ctx: MutationCtx, tripId: Id<"trips">, days: PlannedDays): Promise<{ days: number; items: number }> {
    await requireTrip(ctx, tripId);
    await deleteTripChildren(ctx, tripId);

    let itemCount = 0;
    for (const day of days) {
      assertFinite("dayIndex", day.dayIndex);
      const dayId = await ctx.db.insert("tripDays", {
        tripId,
        date: day.date,
        dayIndex: day.dayIndex,
        summary: day.summary,
        weather: day.weather,
      });
      let sortOrder = 0;
      for (const item of day.items) {
        assertFinite("priceGbp", item.priceGbp);
        assertFinite("lat", item.lat);
        assertFinite("lng", item.lng);
        assertFinite("rating", item.rating);
        await ctx.db.insert("tripItems", {
          tripId,
          dayId,
          sortOrder,
          kind: item.kind,
          title: item.title,
          startTime: item.startTime,
          endTime: item.endTime,
          description: item.description,
          priceGbp: item.priceGbp,
          status: item.status,
          lat: item.lat,
          lng: item.lng,
          address: item.address,
          link: item.link,
          image: item.image,
          rating: item.rating,
          tags: item.tags,
        });
        sortOrder += 1;
        itemCount += 1;
      }
    }
    return { days: days.length, items: itemCount };
}

export const replaceItinerary = mutation({
  args: { ...hubCredentials, tripId: v.id("trips"), days: plannedDaysValidator, expectedItineraryVersion: v.optional(v.string()) },
  handler: async (ctx, { tripId, days, expectedItineraryVersion, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    if (!expectedItineraryVersion || !/^[a-f0-9]{64}$/.test(expectedItineraryVersion)) {
      throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    }
    const versions = await itineraryVersion(ctx, tripId);
    if (!versions || (versions.versioned !== expectedItineraryVersion && versions.legacy !== expectedItineraryVersion)) {
      throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    }
    return await writeItinerary(ctx, tripId, days);
  },
});

// Read the parent and children inside the committing transaction so concurrent
// changes cause Convex to retry the comparison before any replacement.
async function plannerSnapshotValue(ctx: QueryCtx, tripId: Id<"trips">) {
  const trip = await ctx.db.get(tripId);
  if (!trip) return null;
  const days = await ctx.db.query("tripDays").withIndex("by_trip", q => q.eq("tripId", tripId)).collect();
  const items = await ctx.db.query("tripItems").withIndex("by_trip", q => q.eq("tripId", tripId)).collect();
  days.sort((a, b) => a._id.localeCompare(b._id));
  items.sort((a, b) => a._id.localeCompare(b._id));
  return { trip, days, items };
}

function isLegacySnapshot(snapshot: string): boolean {
  let envelope: { version?: unknown; data?: unknown };
  try { envelope = JSON.parse(snapshot); } catch { return false; }
  return !envelope || envelope.version !== 1;
}

function legacyPlannerSnapshotValue(snapshot: { trip: Doc<"trips">; days: Doc<"tripDays">[]; items: Doc<"tripItems">[] }): string {
  return JSON.stringify({ trip: snapshot.trip, days: snapshot.days, items: snapshot.items });
}

async function plannerSnapshot(ctx: QueryCtx, tripId: Id<"trips">): Promise<{ versioned: string; legacy: string } | null> {
  const snapshot = await plannerSnapshotValue(ctx, tripId);
  if (snapshot === null) return null;
  const versioned = JSON.stringify({ version: 1, data: convexToJson(snapshot as unknown as Value) });
  const legacy = legacyPlannerSnapshotValue(snapshot);
  return { versioned, legacy };
}

async function itineraryVersion(ctx: QueryCtx, tripId: Id<"trips">): Promise<{ versioned: string; legacy: string } | null> {
  const snapshot = await plannerSnapshot(ctx, tripId);
  if (snapshot === null) return null;
  const versionedDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(snapshot.versioned));
  const versionedHash = Array.from(new Uint8Array(versionedDigest), byte => byte.toString(16).padStart(2, "0")).join("");
  const legacyDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(snapshot.legacy));
  const legacyHash = Array.from(new Uint8Array(legacyDigest), byte => byte.toString(16).padStart(2, "0")).join("");
  return { versioned: versionedHash, legacy: legacyHash };
}

/** An opaque version of the trip and its itinerary for safe whole-plan replacement. */
export const getItineraryVersion = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    const versions = await itineraryVersion(ctx, tripId);
    return versions ? versions.versioned : null;
  },
});

const plannerIdentityArgs = { operationId: v.string(), requestFingerprint: v.string(), tripId: v.optional(v.id("trips")) };

async function findPlannerOperation(ctx: QueryCtx, { operationId, requestFingerprint, tripId }: { operationId: string; requestFingerprint: string; tripId?: Id<"trips"> }) {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(operationId) || !/^[a-f0-9]{64}$/.test(requestFingerprint)) throw new Error("Invalid planner operation identity");
  const previous = await ctx.db.query("plannerDrafts").withIndex("by_operation_id", q => q.eq("operationId", operationId)).unique();
  if (!previous) return null;
  if (previous.requestFingerprint !== requestFingerprint || (previous.kind === "existing" ? previous.tripId !== tripId : !!tripId)) {
    throw new Error("Planner operation ID already belongs to a different request");
  }
  return { draftId: previous._id, state: previous.state, tripId: previous.tripId, claimed: false as const };
}

export const findExistingPlannerOperation = internalQuery({
  args: plannerIdentityArgs,
  handler: findPlannerOperation,
});

export const beginPlannerDraft = internalMutation({
  args: plannerIdentityArgs,
  handler: async (ctx, identity) => {
    const previous = await findPlannerOperation(ctx, identity);
    if (previous) return previous;
    const { operationId, requestFingerprint, tripId } = identity;
    const snapshot = tripId ? await plannerSnapshot(ctx, tripId) : undefined;
    if (snapshot === null) throw new Error("Trip not found");
    const baseSnapshot = snapshot?.versioned;
    const baseSelectionRevision = tripId ? undefined : (await selectionState(ctx)).revision;
    const draftId = await ctx.db.insert("plannerDrafts", { operationId, requestFingerprint, kind: tripId ? "existing" : "new", tripId, baseSnapshot, baseSelectionRevision, state: "pending", createdAt: Date.now() });
    return { draftId, state: "pending" as const, tripId, claimed: true };
  },
});

export const savePlannerDraft = internalMutation({
  args: { draftId: v.id("plannerDrafts"), days: plannedDaysValidator, newTrip: v.optional(newTripValidator) },
  handler: async (ctx, { draftId, days, newTrip }) => {
    const draft = await ctx.db.get(draftId);
    if (!draft) throw new Error("Planner draft not found");
    if ((draft.kind === "new") !== !!newTrip) throw new Error("Planner draft target does not match result");
    if (newTrip) {
      assertFinite("budgetGbp", newTrip.budgetGbp);
      assertFinite("destLat", newTrip.destLat);
      assertFinite("destLng", newTrip.destLng);
    }
    if (draft.state !== "pending") {
      if (JSON.stringify(draft.days) === JSON.stringify(days) && JSON.stringify(draft.newTrip) === JSON.stringify(newTrip)) return;
      throw new Error("Planner draft already has a different result");
    }
    await ctx.db.patch(draftId, { days, newTrip, state: "ready" });
  },
});

export const applyPlannerDraft = mutation({
  args: { ...hubCredentials, draftId: v.id("plannerDrafts") },
  handler: async (ctx, { draftId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await requireHubTravelAction(ctx, { vaultToken, vaultSession });
    const draft = await ctx.db.get(draftId);
    if (!draft) throw new Error("Planner draft not found");
    if (draft.state === "applied") {
      if (!draft.tripId) throw new Error("Applied planner draft has no trip");
      return { applied: true, tripId: draft.tripId };
    }
    if (draft.state === "conflict") return { applied: false, tripId: draft.tripId };
    if (draft.state !== "ready" || !draft.days) throw new Error("Planner result is not ready");
    if (draft.kind === "new") {
      if (!draft.newTrip || draft.tripId) throw new Error("Invalid new-trip planner draft");
      if (draft.newTrip.active && (draft.baseSelectionRevision === undefined || (await selectionState(ctx)).revision !== draft.baseSelectionRevision)) {
        await ctx.db.patch(draftId, { state: "conflict" });
        return { applied: false, tripId: undefined };
      }
      const { active, ...newTrip } = draft.newTrip;
      const tripId = await ctx.db.insert("trips", { ...newTrip, createdAt: Date.now() });
      if (active) await activateTrip(ctx, tripId, draft.baseSelectionRevision);
      await writeItinerary(ctx, tripId, draft.days as PlannedDays);
      await ctx.db.patch(draftId, { state: "applied", tripId });
      await ctx.scheduler.runAfter(0, internal.travelActions.enrichTripPlacesInternal, { tripId });
      return { applied: true, tripId };
    }
    if (!draft.tripId || !draft.baseSnapshot) throw new Error("Invalid existing-trip planner draft");
    const versions = await plannerSnapshot(ctx, draft.tripId);
    let matches = false;
    if (versions) {
      if (draft.baseSnapshot === versions.versioned) {
        matches = true;
      } else if (isLegacySnapshot(draft.baseSnapshot)) {
        matches = draft.baseSnapshot === versions.legacy;
      }
    }
    if (!matches) {
      await ctx.db.patch(draftId, { state: "conflict" });
      return { applied: false, tripId: draft.tripId };
    }
    await writeItinerary(ctx, draft.tripId, draft.days as PlannedDays);
    await ctx.db.patch(draftId, { state: "applied" });
    await ctx.scheduler.runAfter(0, internal.travelActions.enrichTripPlacesInternal, { tripId: draft.tripId });
    return { applied: true, tripId: draft.tripId };
  },
});

/** Recover a saved new-trip result as a separate trip, without changing selection. */
export const recoverNewPlannerDraft = mutation({
  args: { ...hubCredentials, draftId: v.id("plannerDrafts") },
  handler: async (ctx, { draftId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await requireHubTravelAction(ctx, { vaultToken, vaultSession });
    const draft = await ctx.db.get(draftId);
    if (!draft || draft.kind !== "new") throw new Error("New-trip draft not found");
    if (draft.state === "applied") {
      if (!draft.tripId || !await ctx.db.get(draft.tripId)) throw new Error("The saved trip is no longer available");
      return { tripId: draft.tripId };
    }
    if ((draft.state !== "ready" && draft.state !== "conflict") || !draft.newTrip || !draft.days || draft.tripId) throw new Error("Planner result is not ready to recover");
    const newTrip = { ...draft.newTrip, active: false };
    const tripId = await ctx.db.insert("trips", { ...newTrip, createdAt: Date.now() });
    await writeItinerary(ctx, tripId, draft.days as PlannedDays);
    await ctx.db.patch(draftId, { state: "applied", tripId });
    await ctx.scheduler.runAfter(0, internal.travelActions.enrichTripPlacesInternal, { tripId });
    return { tripId };
  },
});

/** Review reads the proposal and its exact current target in one snapshot. */
export const getPlannerReview = query({
  args: { ...hubCredentials, draftId: v.id("plannerDrafts") },
  handler: async (ctx, { draftId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    const draft = await ctx.db.get(draftId);
    if (!draft || draft.kind !== "existing" || !draft.tripId || !draft.days) return null;
    const current = await readTripFull(ctx, draft.tripId);
    const version = await itineraryVersion(ctx, draft.tripId);
    if (!current || !version) return null;
    return { draftId, tripId: draft.tripId, operationId: draft.operationId, state: draft.state, proposedDays: draft.days, current, itineraryVersion: version.versioned };
  },
});

/** Explicitly apply a proposal against the exact itinerary the owner reviewed. */
export const applyReviewedPlannerDraft = mutation({
  args: { ...hubCredentials, draftId: v.id("plannerDrafts"), expectedItineraryVersion: v.string() },
  handler: async (ctx, { draftId, expectedItineraryVersion, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await requireHubTravelAction(ctx, { vaultToken, vaultSession });
    const draft = await ctx.db.get(draftId);
    if (!draft || draft.kind !== "existing" || !draft.tripId) throw new Error("Existing-trip draft not found");
    if (draft.state === "applied") {
      if (!await ctx.db.get(draft.tripId)) throw new Error("The trip is no longer available");
      return { tripId: draft.tripId };
    }
    if ((draft.state !== "ready" && draft.state !== "conflict") || !draft.days) throw new Error("Planner result is not ready to review");
    if (!/^[a-f0-9]{64}$/.test(expectedItineraryVersion)) {
      throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    }
    const versions = await itineraryVersion(ctx, draft.tripId);
    if (!versions || (versions.versioned !== expectedItineraryVersion && versions.legacy !== expectedItineraryVersion)) {
      throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    }
    const snapshotValue = await plannerSnapshotValue(ctx, draft.tripId);
    if (!snapshotValue) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    await writeItinerary(ctx, draft.tripId, draft.days as PlannedDays);
    const reviewedSnapshot = JSON.stringify({ version: 1, data: convexToJson(snapshotValue as unknown as Value) });
    await ctx.db.patch(draftId, { state: "applied", reviewedSnapshot });
    await ctx.scheduler.runAfter(0, internal.travelActions.enrichTripPlacesInternal, { tripId: draft.tripId });
    return { tripId: draft.tripId };
  },
});

type PlannerSnapshot = NonNullable<Awaited<ReturnType<typeof plannerSnapshotValue>>>;
function decodePlannerSnapshot(value: string | undefined, tripId: Id<"trips">): PlannerSnapshot {
  if (!value) throw new Error("No restorable itinerary snapshot is available");
  let envelope: { version?: unknown; data?: unknown };
  try { envelope = JSON.parse(value); } catch { throw new Error("Itinerary snapshot needs manual review"); }
  if (!envelope || envelope.version !== 1 || envelope.data === undefined) throw new Error("Older itinerary snapshot needs manual review");
  let snapshot: PlannerSnapshot;
  try { snapshot = jsonToConvex(envelope.data as Parameters<typeof jsonToConvex>[0]) as unknown as PlannerSnapshot; }
  catch { throw new Error("Itinerary snapshot needs manual review"); }
  if (!snapshot || snapshot.trip?._id !== tripId || !Array.isArray(snapshot.days) || !Array.isArray(snapshot.items)) throw new Error("Itinerary snapshot needs manual review");
  const days = new Set<string>(), items = new Set<string>(), calendarIdentities = new Set<string>();
  for (const day of snapshot.days) {
    if (!day || typeof day._id !== "string" || day.tripId !== tripId || days.has(day._id)) throw new Error("Itinerary snapshot needs manual review");
    days.add(day._id);
  }
  for (const item of snapshot.items) {
    if (!item || typeof item._id !== "string" || item.tripId !== tripId || !days.has(item.dayId) || items.has(item._id)) throw new Error("Itinerary snapshot needs manual review");
    const identity = item.calendarItemId ?? item._id;
    if (typeof identity !== "string" || calendarIdentities.has(identity)) throw new Error("Itinerary snapshot needs manual review");
    calendarIdentities.add(identity);
    items.add(item._id);
  }
  return snapshot;
}

export const getPlannerRestoreReview = query({
  args: { ...hubCredentials, draftId: v.id("plannerDrafts") },
  handler: async (ctx, { draftId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    const draft = await ctx.db.get(draftId);
    if (!draft || draft.kind !== "existing" || draft.state !== "applied" || !draft.tripId) return null;
    const current = await readTripFull(ctx, draft.tripId);
    const version = await itineraryVersion(ctx, draft.tripId);
    if (!current || !version) return null;
    const saved = decodePlannerSnapshot(draft.reviewedSnapshot ?? draft.baseSnapshot, draft.tripId);
    return { draftId, tripId: draft.tripId, restoreOperationId: draft.restoreOperationId, current, saved, itineraryVersion: version.versioned };
  },
});

export const restoreReviewedPlannerSnapshot = mutation({
  args: { ...hubCredentials, draftId: v.id("plannerDrafts"), expectedItineraryVersion: v.string(), operationId: v.string() },
  handler: async (ctx, { draftId, expectedItineraryVersion, operationId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(operationId)) throw new Error("Invalid restore operation identity");
    const draft = await ctx.db.get(draftId);
    if (!draft || draft.kind !== "existing" || draft.state !== "applied" || !draft.tripId) throw new Error("Saved itinerary not found");
    if (draft.restoreOperationId) {
      if (draft.restoreOperationId !== operationId) throw new Error("This saved itinerary has already been restored");
      const versions = await itineraryVersion(ctx, draft.tripId);
      const currentMatches = !!versions && (versions.versioned === expectedItineraryVersion || versions.legacy === expectedItineraryVersion);
      if (draft.restoreExpectedVersion !== expectedItineraryVersion && !currentMatches) throw new Error("Restore operation belongs to a different reviewed itinerary");
      if (!await ctx.db.get(draft.tripId)) throw new Error("The trip is no longer available");
      return { tripId: draft.tripId };
    }
    if (!/^[a-f0-9]{64}$/.test(expectedItineraryVersion)) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    const versions = await itineraryVersion(ctx, draft.tripId);
    if (!versions || (versions.versioned !== expectedItineraryVersion && versions.legacy !== expectedItineraryVersion)) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    const saved = decodePlannerSnapshot(draft.reviewedSnapshot ?? draft.baseSnapshot, draft.tripId);
    const snapshotValue = await plannerSnapshotValue(ctx, draft.tripId);
    if (!snapshotValue) throw new ConvexError({ code: "HUB_REVISION_CONFLICT" });
    const beforeRestoreSnapshot = JSON.stringify({ version: 1, data: convexToJson(snapshotValue as unknown as Value) });
    for (const item of saved.items) {
      const oldId = ctx.db.normalizeId("tripItems", item._id);
      if (!oldId) throw new Error("Itinerary snapshot needs manual review");
      if (item.calendarItemId && !ctx.db.normalizeId("tripItems", item.calendarItemId)) throw new Error("Itinerary snapshot needs manual review");
    }
    await deleteTripChildren(ctx, draft.tripId);
    const dayIds = new Map<string, Id<"tripDays">>();
    for (const day of saved.days) {
      const { _id, _creationTime, tripId: savedTripId, ...fields } = day;
      if (!Number.isFinite(_creationTime) || !ctx.db.normalizeId("tripDays", _id) || savedTripId !== draft.tripId) throw new Error("Itinerary snapshot needs manual review");
      dayIds.set(_id, await ctx.db.insert("tripDays", { ...fields, tripId: draft.tripId }));
    }
    for (const item of saved.items) {
      const { _id, _creationTime, tripId: savedTripId, dayId: savedDayId, ...fields } = item;
      const dayId = dayIds.get(savedDayId);
      if (!Number.isFinite(_creationTime) || !dayId || savedTripId !== draft.tripId) throw new Error("Itinerary snapshot needs manual review");
      await ctx.db.insert("tripItems", { ...fields, tripId: draft.tripId, dayId, calendarItemId: item.calendarItemId ?? _id });
    }
    await ctx.db.patch(draftId, { restoreOperationId: operationId, restoreExpectedVersion: expectedItineraryVersion, beforeRestoreSnapshot });
    return { tripId: draft.tripId };
  },
});

export const listPlannerDrafts = query({
  args: { ...hubCredentials, tripId: v.id("trips") },
  handler: async (ctx, { tripId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    const drafts = await ctx.db.query("plannerDrafts").withIndex("by_trip", q => q.eq("tripId", tripId)).order("desc").take(50);
    return drafts.map(({ _id, _creationTime, operationId, tripId: id, state, days, createdAt }) => ({
      _id, _creationTime, operationId, tripId: id, state, days, createdAt,
    }));
  },
});

export const listNewPlannerDrafts = query({
  args: hubCredentials,
  handler: async (ctx, { vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    const drafts = await Promise.all((["pending", "ready", "applied", "conflict"] as const).map(state =>
      ctx.db.query("plannerDrafts").withIndex("by_kind_state", q => q.eq("kind", "new").eq("state", state)).order("desc").take(50),
    ));
    return drafts.flat().sort((a, b) => b._creationTime - a._creationTime).slice(0, 50).map(({ _id, _creationTime, operationId, tripId, state, days, newTrip, createdAt }) => ({
      _id, _creationTime, operationId, tripId, state, days, newTrip, createdAt,
    }));
  },
});

export const getPlannerDraftByOperation = query({
  args: { ...hubCredentials, operationId: v.string() },
  handler: async (ctx, { operationId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(operationId)) throw new Error("Invalid planner operation identity");
    const draft = await ctx.db.query("plannerDrafts").withIndex("by_operation_id", q => q.eq("operationId", operationId)).unique();
    if (!draft) return null;
    const { _id, _creationTime, kind, tripId, state, days, newTrip, createdAt } = draft;
    return { _id, _creationTime, operationId, kind, tripId, state, days, newTrip, createdAt };
  },
});
