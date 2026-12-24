import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { requireHubDataAccess } from "./lib/hubDataAuth";

const credentials = { vaultToken: v.optional(v.string()), vaultSession: v.optional(v.string()) };

export const list = query({
  args: credentials,
  handler: async (ctx, auth) => {
    await requireHubDataAccess(ctx, auth, false);
    return await ctx.db
      .query("notes")
      .withIndex("by_position")
      .order("asc")
      .collect();
  },
});

export const add = mutation({
  args: {
    ...credentials,
    text: v.string(),
    color: v.optional(v.string()),
    pinned: v.optional(v.boolean()),
    ownerId: v.optional(v.string()),
  },
  handler: async (ctx, { vaultToken, vaultSession, text, color, pinned, ownerId }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const existing = await ctx.db.query("notes").collect();
    const maxPos = existing.reduce((m, n) => Math.max(m, n.position), -1);
    return await ctx.db.insert("notes", {
      text,
      color: color ?? "amber",
      pinned: pinned ?? false,
      position: maxPos + 1,
      updatedAt: Date.now(),
      ownerId,
    });
  },
});

export const update = mutation({
  args: {
    ...credentials,
    id: v.id("notes"),
    text: v.optional(v.string()),
    color: v.optional(v.string()),
    pinned: v.optional(v.boolean()),
    ownerId: v.optional(v.string()),
  },
  handler: async (ctx, { vaultToken, vaultSession, id, ownerId, ...rest }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const patch: Record<string, unknown> = { updatedAt: Date.now() };
    for (const [k, val] of Object.entries(rest)) {
      if (val !== undefined) patch[k] = val;
    }
    if (ownerId !== undefined) patch.ownerId = ownerId;
    await ctx.db.patch(id, patch);
    return id;
  },
});

export const remove = mutation({
  args: { ...credentials, id: v.id("notes") },
  handler: async (ctx, { vaultToken, vaultSession, id }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await ctx.db.delete(id);
  },
});

export const reorder = mutation({
  args: { ...credentials, ids: v.array(v.id("notes")) },
  handler: async (ctx, { vaultToken, vaultSession, ids }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    for (let i = 0; i < ids.length; i++) {
      await ctx.db.patch(ids[i], { position: i });
    }
  },
});
