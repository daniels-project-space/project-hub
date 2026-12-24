import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { requireHubDataAccess } from "./lib/hubDataAuth";

const hubCredentials = { vaultToken: v.optional(v.string()), vaultSession: v.optional(v.string()) };

function validateProjectLinks(vercelUrl?: string, accessInfoUrl?: string) {
  if (vercelUrl !== undefined) {
    let deploymentUrl: URL;
    try {
      deploymentUrl = new URL(vercelUrl);
    } catch {
      throw new Error("Vercel URL must be an absolute HTTPS deployment URL, not a local listener.");
    }
    const hostname = deploymentUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const loopback = hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "::1" || hostname === "0.0.0.0" || /^127(?:\.\d{1,3}){3}$/.test(hostname);
    if (deploymentUrl.protocol !== "https:" || deploymentUrl.username || deploymentUrl.password || loopback) {
      throw new Error("Vercel URL must be an absolute HTTPS deployment URL, not a local listener.");
    }
  }

  if (accessInfoUrl !== undefined) {
    try {
      const hubOrigin = "https://project-hub.invalid";
      const infoUrl = new URL(accessInfoUrl, hubOrigin);
      if (!accessInfoUrl.startsWith("/") || accessInfoUrl.startsWith("//") || accessInfoUrl.includes("\\") || /[?#]/.test(accessInfoUrl) || infoUrl.origin !== hubOrigin) {
        throw new Error();
      }
    } catch {
      throw new Error("Access information URL must be a same-origin Hub path.");
    }
  }
}

export const list = query({
  args: hubCredentials,
  handler: async (ctx, auth) => {
    await requireHubDataAccess(ctx, auth, false);
    return await ctx.db.query("projects").collect();
  },
});

export const getBySlug = query({
  args: { ...hubCredentials, slug: v.string() },
  handler: async (ctx, { slug, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    return await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
  },
});

export const upsert = mutation({
  args: {
    slug: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    vercelUrl: v.optional(v.string()),
    accessInfoUrl: v.optional(v.string()),
    githubUrl: v.optional(v.string()),
    status: v.string(),
    vaultToken: v.optional(v.string()),
    vaultSession: v.optional(v.string()),
  },
  handler: async (ctx, { vaultToken, vaultSession, ...args }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    validateProjectLinks(args.vercelUrl, args.accessInfoUrl);
    const existing = await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, args);
      return existing._id;
    }
    return await ctx.db.insert("projects", args);
  },
});
