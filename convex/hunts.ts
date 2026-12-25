/**
 * Hunts — recurring LLM deal-hunt CRUD + scheduling glue (Phase D). Native,
 * ZERO Aria dependency. Logic ported from aria/lib/hunts.js:
 *   - add(): default schedule "0 9 * * *", default maxRuns 30, MAX_ACTIVE 10,
 *     runs starts at 0, active=true.
 *   - markRun(): bump runs, set lastResult (capped 500) + lastCheckedAt; if the
 *     LLM says "found" → stop (active:false); else if runs >= maxRuns → stop.
 *   - remove(): hard delete (aria soft-set status:"removed"; we delete the row).
 *
 * The actual LLM check lives in convex/huntActions.ts (a "use node" action,
 * since an LLM/web call can't run inside a query/mutation). This module holds
 * the DB-side CRUD + the internal helpers that action calls back into, and a
 * public `runNow` to kick a single hunt on demand from the widget.
 */
import { v } from "convex/values";
import {
  mutation,
  query,
  action,
  internalQuery,
  internalMutation,
  type MutationCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { requireHubDataAccess, requireHubHuntAction } from "./vaultAuth";

const hubCredentials = { vaultToken: v.optional(v.string()), vaultSession: v.optional(v.string()) };

const MAX_ACTIVE = 10; // aria parity
const DEFAULT_SCHEDULE = "0 9 * * *"; // aria default (daily 9am)
const DEFAULT_MAX_RUNS = 30; // aria default
const RESULT_MAX = 500;

/** Called in the same transaction that activates a hunt. */
async function assertHuntCapacity(ctx: MutationCtx): Promise<void> {
  const active = await ctx.db.query("hunts").withIndex("by_active", q => q.eq("active", true)).take(MAX_ACTIVE);
  if (active.length >= MAX_ACTIVE) throw new Error(`Max ${MAX_ACTIVE} active hunts. Remove or pause one first.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Schedule helpers — map an aria-style cron string to a check cadence (ms).
// We don't run a per-hunt cron (Convex has no such primitive); instead a fleet
// cron ticks and `_dueActive` selects hunts whose lastCheckedAt is older than
// this cadence. Covers the schedules the v1 widget offers + a sane default.
// ─────────────────────────────────────────────────────────────────────────────
function scheduleToMs(schedule?: string): number {
  const HOUR = 3_600_000;
  switch ((schedule ?? DEFAULT_SCHEDULE).trim()) {
    case "0 */2 * * *":
      return 2 * HOUR;
    case "0 */6 * * *":
      return 6 * HOUR;
    case "0 9,18 * * *":
      return 12 * HOUR;
    case "0 9 * * *":
    default:
      return 24 * HOUR;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CRUD (client-facing)
// ─────────────────────────────────────────────────────────────────────────────

export const list = query({
  args: hubCredentials,
  handler: async (ctx, auth) => {
    await requireHubDataAccess(ctx, auth, false);
    const rows = await ctx.db.query("hunts").collect();
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
});

export const add = mutation({
  args: {
    ...hubCredentials,
    query: v.string(),
    criteria: v.optional(v.string()),
    schedule: v.optional(v.string()),
    maxRuns: v.optional(v.number()),
    ownerId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireHubDataAccess(ctx, args, true);
    await requireHubHuntAction(ctx, args);
    await assertHuntCapacity(ctx);
    const q = args.query.trim();
    if (!q) throw new Error("hunt query required");
    return await ctx.db.insert("hunts", {
      query: q,
      criteria: args.criteria,
      schedule: args.schedule ?? DEFAULT_SCHEDULE,
      maxRuns: args.maxRuns ?? DEFAULT_MAX_RUNS,
      runs: 0,
      active: true,
      createdAt: Date.now(),
      ownerId: args.ownerId,
    });
  },
});

/** Pause/resume or edit schedule/maxRuns. */
export const update = mutation({
  args: {
    ...hubCredentials,
    id: v.id("hunts"),
    active: v.optional(v.boolean()),
    schedule: v.optional(v.string()),
    maxRuns: v.optional(v.number()),
    criteria: v.optional(v.string()),
  },
  handler: async (ctx, { id, active, schedule, maxRuns, criteria, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await requireHubHuntAction(ctx, { vaultToken, vaultSession });
    const current = await ctx.db.get(id);
    if (!current) throw new Error("Hunt not found.");
    if (current.runClaim && (active === true || schedule !== undefined || maxRuns !== undefined || criteria !== undefined)) {
      throw new Error("Hunt has an unresolved run; only pausing is available.");
    }
    if (active === true) {
      if (!current.active) await assertHuntCapacity(ctx);
    }
    const patch: Record<string, unknown> = {};
    if (active !== undefined) patch.active = active;
    if (schedule !== undefined) patch.schedule = schedule;
    if (maxRuns !== undefined) patch.maxRuns = maxRuns;
    if (criteria !== undefined) patch.criteria = criteria;
    if (Object.keys(patch).length > 0) await ctx.db.patch(id, { ...patch, revision: (current.revision ?? 0) + 1 });
    return id;
  },
});

export const remove = mutation({
  args: { ...hubCredentials, id: v.id("hunts") },
  handler: async (ctx, { id, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    const hunt = await ctx.db.get(id);
    if (hunt?.runClaim) throw new Error("Hunt has an unresolved run and cannot be removed.");
    await ctx.db.delete(id);
  },
});

/** Release only a claim that made no provider request; leave the hunt paused. */
export const clearBlocked = mutation({
  args: { ...hubCredentials, id: v.id("hunts"), expectedToken: v.string() },
  handler: async (ctx, { id, expectedToken, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, true);
    await requireHubHuntAction(ctx, { vaultToken, vaultSession });
    const hunt = await ctx.db.get(id);
    if (!hunt || hunt.runClaim?.state !== "blocked" || hunt.runClaim.token !== expectedToken) {
      throw new Error("Blocked hunt state changed; review it before trying again.");
    }
    await ctx.db.patch(id, { active: false, runClaim: undefined, revision: (hunt.revision ?? 0) + 1 });
    return { cleared: true, active: false };
  },
});

/** Read an exact manual operation without initiating or retrying provider work. */
export const getRunRequest = query({
  args: { ...hubCredentials, id: v.id("hunts"), requestId: v.string() },
  handler: async (ctx, { id, requestId, vaultToken, vaultSession }) => {
    await requireHubDataAccess(ctx, { vaultToken, vaultSession }, false);
    await requireHubHuntAction(ctx, { vaultToken, vaultSession });
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) throw new Error("Invalid hunt request identity.");
    const request = await ctx.db.query("huntRunRequests").withIndex("by_request", q => q.eq("requestId", requestId)).unique();
    if (!request) return null;
    if (request.huntId !== id) throw new Error("Hunt request identity belongs to another hunt.");
    return { state: request.state, result: request.result ?? null, expectedRevision: request.expectedRevision, createdAt: request.createdAt };
  },
});

/** Kick a single hunt check immediately from the widget ("check now"). */
export const runNow = action({
  args: { ...hubCredentials, id: v.id("hunts"), requestId: v.string(), expectedRevision: v.number() },
  handler: async (
    ctx,
    { id, requestId, expectedRevision, vaultToken, vaultSession },
  ): Promise<
    { skipped: boolean; reason?: string } | { found: boolean; summary: string }
  > => {
    await ctx.runQuery(internal.vaultAuth.authorizeHubDataWrite, { vaultToken, vaultSession });
    await ctx.runQuery(internal.vaultAuth.authorizeHuntAction, { vaultToken, vaultSession });
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) throw new Error("Invalid hunt request identity.");
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error("Invalid hunt revision.");
    return await ctx.runAction(internal.huntActions.runHunt, { huntId: id, requestId, expectedRevision });
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers (called by convex/huntActions.ts + the cron)
// ─────────────────────────────────────────────────────────────────────────────

export const _get = internalQuery({
  args: { id: v.id("hunts") },
  handler: async (ctx, { id }) => {
    return await ctx.db.get(id);
  },
});

/** A claim never expires automatically: an interrupted provider call may have cost money. */
export const _claimRun = internalMutation({
  args: { id: v.id("hunts"), token: v.string(), scheduled: v.boolean(), requestId: v.optional(v.string()), expectedRevision: v.optional(v.number()) },
  handler: async (ctx, { id, token, scheduled, requestId, expectedRevision }) => {
    if (scheduled && requestId) throw new Error("Invalid scheduled hunt request.");
    if (requestId) {
      if (expectedRevision === undefined || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error("Invalid hunt revision.");
      const previous = await ctx.db.query("huntRunRequests").withIndex("by_request", q => q.eq("requestId", requestId)).unique();
      if (previous) {
        if (previous.huntId !== id || previous.expectedRevision !== expectedRevision) throw new Error("Hunt request identity does not match.");
        return { replay: { state: previous.state, result: previous.result } };
      }
    }
    const hunt = await ctx.db.get(id);
    if (!hunt || !hunt.active || hunt.runClaim || (hunt.runs ?? 0) >= (hunt.maxRuns ?? DEFAULT_MAX_RUNS)) return null;
    if (requestId && (hunt.revision ?? 0) !== expectedRevision) return { stale: true as const };
    if (scheduled && hunt.lastCheckedAt != null && Date.now() - hunt.lastCheckedAt < scheduleToMs(hunt.schedule)) return null;
    if (requestId) await ctx.db.insert("huntRunRequests", { requestId, huntId: id, expectedRevision: expectedRevision!, token, createdAt: Date.now(), state: "running" });
    await ctx.db.patch(id, { runClaim: { token, startedAt: Date.now(), state: "running", ...(requestId ? { requestId } : {}) } });
    return { hunt };
  },
});

export const _markRunUncertain = internalMutation({
  args: { id: v.id("hunts"), token: v.string() },
  handler: async (ctx, { id, token }) => {
    const hunt = await ctx.db.get(id);
    if (hunt?.runClaim?.token === token) {
      if (hunt.runClaim.requestId) {
        const request = await ctx.db.query("huntRunRequests").withIndex("by_request", q => q.eq("requestId", hunt.runClaim!.requestId!)).unique();
        if (!request || request.token !== token || request.state !== "running") throw new Error("Hunt request is no longer current.");
        await ctx.db.patch(request._id, { state: "uncertain" });
      }
      await ctx.db.patch(id, { runClaim: { ...hunt.runClaim, state: "uncertain" } });
    }
  },
});

/** No provider request was made; keep a visible block until credentials are reviewed. */
export const _markRunBlocked = internalMutation({
  args: { id: v.id("hunts"), token: v.string() },
  handler: async (ctx, { id, token }) => {
    const hunt = await ctx.db.get(id);
    if (!hunt || hunt.runClaim?.token !== token || hunt.runClaim.state !== "running") throw new Error("Hunt run is no longer current.");
    if (hunt.runClaim.requestId) {
      const request = await ctx.db.query("huntRunRequests").withIndex("by_request", q => q.eq("requestId", hunt.runClaim!.requestId!)).unique();
      if (!request || request.token !== token || request.state !== "running") throw new Error("Hunt request is no longer current.");
      await ctx.db.patch(request._id, { state: "blocked" });
    }
    await ctx.db.patch(id, { runClaim: { ...hunt.runClaim, state: "blocked" } });
  },
});

/** Active hunts whose last check is older than their cadence (or never run). */
export const _dueActive = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const active = await ctx.db
      .query("hunts")
      .withIndex("by_active", (q) => q.eq("active", true))
      .collect();
    return active.filter((h) => {
      const cadence = scheduleToMs(h.schedule);
      return !h.runClaim && (h.lastCheckedAt == null || now - h.lastCheckedAt >= cadence);
    });
  },
});

/**
 * _recordRun — aria markRun() parity. Bump runs, stamp lastResult/lastCheckedAt;
 * auto-stop (active:false) when the LLM found the goal or maxRuns is reached.
 */
export const _recordRun = internalMutation({
  args: {
    id: v.id("hunts"),
    token: v.string(),
    result: v.string(),
    found: v.boolean(),
  },
  handler: async (ctx, { id, token, result, found }) => {
    const h = await ctx.db.get(id);
    if (!h || h.runClaim?.token !== token || h.runClaim.state !== "running") throw new Error("Hunt run is no longer current.");
    if (h.runClaim.requestId) {
      const request = await ctx.db.query("huntRunRequests").withIndex("by_request", q => q.eq("requestId", h.runClaim!.requestId!)).unique();
      if (!request || request.token !== token || request.state !== "running") throw new Error("Hunt request is no longer current.");
      await ctx.db.patch(request._id, { state: "completed", result: { found, summary: result.slice(0, RESULT_MAX) } });
    }
    const runs = (h.runs ?? 0) + 1;
    const maxRuns = h.maxRuns ?? DEFAULT_MAX_RUNS;
    const patch: Record<string, unknown> = {
      runs,
      lastCheckedAt: Date.now(),
      lastResult: (result || "").slice(0, RESULT_MAX),
      runClaim: undefined,
      revision: (h.revision ?? 0) + 1,
    };
    if (found || runs >= maxRuns) patch.active = false; // completed / expired
    await ctx.db.patch(id, patch);
    return { runs, active: patch.active ?? true, found };
  },
});
