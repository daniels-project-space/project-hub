import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { requireHubDataAccess } from "./lib/hubDataAuth";

const credentials = { vaultToken: v.optional(v.string()), vaultSession: v.optional(v.string()) };

/** Reject non-finite numeric inputs (NaN/Infinity) before they reach the DB. */
function assertFinite(name: string, value: number | undefined): void {
  if (value !== undefined && !Number.isFinite(value)) {
    throw new Error(`Invalid ${name}: must be a finite number`);
  }
}

export const list = query({
  args: credentials,
  handler: async (ctx, auth) => {
    await requireHubDataAccess(ctx, auth, false);
    return await ctx.db
      .query("events")
      .withIndex("by_start")
      .order("asc")
      .collect();
  },
});

export const create = mutation({
  args: {
    ...credentials,
    title: v.string(),
    start: v.number(),
    end: v.optional(v.number()),
    allDay: v.optional(v.boolean()),
    color: v.optional(v.string()),
    location: v.optional(v.string()),
    notes: v.optional(v.string()),
    ownerId: v.optional(v.string()),
  },
  handler: async (ctx, { title, start, end, allDay, color, location, notes, ownerId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    assertFinite("start", start);
    assertFinite("end", end);
    return await ctx.db.insert("events", {
      title,
      start,
      end,
      allDay: allDay ?? false,
      color: color ?? "brass",
      location,
      notes,
      ownerId,
    });
  },
});

// Alias for engine-consistency (add == create).
export const add = create;

export const update = mutation({
  args: {
    ...credentials,
    id: v.id("events"),
    expectedRevision: v.number(),
    title: v.optional(v.string()),
    start: v.optional(v.number()),
    end: v.optional(v.number()),
    allDay: v.optional(v.boolean()),
    color: v.optional(v.string()),
    location: v.optional(v.string()),
    notes: v.optional(v.string()),
    ownerId: v.optional(v.string()),
  },
  handler: async (ctx, { id, expectedRevision, start, end, vaultToken, vaultSession, ...rest }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const current = await ctx.db.get(id);
    if (!current || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || (current.revision ?? 0) !== expectedRevision || expectedRevision >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Event changed or is no longer available. Review the current event before retrying.");
    }
    assertFinite("start", start);
    assertFinite("end", end);
    const patch: Record<string, unknown> = {};
    for (const [k, val] of Object.entries({ start, end, ...rest })) {
      if (val !== undefined) patch[k] = val;
    }
    await ctx.db.patch(id, { ...patch, revision: expectedRevision + 1 });
    return id;
  },
});

export const remove = mutation({
  args: { ...credentials, id: v.id("events"), expectedRevision: v.number() },
  handler: async (ctx, { id, expectedRevision, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const current = await ctx.db.get(id);
    if (!current || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || (current.revision ?? 0) !== expectedRevision) {
      throw new Error("Event changed or is no longer available. Review the current event before retrying.");
    }
    await ctx.db.delete(id);
  },
});
