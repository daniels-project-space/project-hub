import { afterEach, describe, expect, it, vi } from "vitest";
import { pollMusicIncomeCron, pollRentalRevenueCron, refreshLive, snapshot } from "./wealthActions";

const fixtureSecret = "synthetic-provider-error-private-value";
const logText = (calls: unknown[][]) => calls.flat().map(value => value instanceof Error ? `${value.message}\n${value.stack ?? ""}` : JSON.stringify(value)).join("\n");
afterEach(() => vi.restoreAllMocks());

describe("scheduled wealth error handling", () => {
  it.each([pollRentalRevenueCron, pollMusicIncomeCron])("does not log upstream exception details in a poll wrapper", async action => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = { runAction: vi.fn().mockRejectedValue(new Error(fixtureSecret)) };
    await (action as unknown as { _handler: (context: typeof ctx, args: object) => Promise<void> })._handler(ctx, {});
    expect(ctx.runAction).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    expect(logText(warn.mock.calls)).not.toContain(fixtureSecret);
  });

  it("keeps the cached snapshot path while omitting both refresh errors", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = {
      runAction: vi.fn().mockRejectedValue(new Error(fixtureSecret)),
      runMutation: vi.fn().mockResolvedValue({ totalGBP: 42 }),
    };
    const result = await (snapshot as unknown as { _handler: (context: typeof ctx, args: object) => Promise<{ totalGBP: number }> })._handler(ctx, {});
    expect(result).toEqual({ totalGBP: 42 });
    expect(ctx.runAction).toHaveBeenCalledTimes(2);
    expect(ctx.runMutation).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(logText(warn.mock.calls)).not.toContain(fixtureSecret);
  });

  it("returns the live snapshot when refresh and alert checks fail without logging details", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = {
      runAction: vi.fn().mockRejectedValue(new Error(fixtureSecret)),
      runMutation: vi.fn().mockResolvedValueOnce({ totalGBP: 42, usdPerGbp: null }).mockRejectedValueOnce(new Error(fixtureSecret)),
    };
    const result = await (refreshLive as unknown as { _handler: (context: typeof ctx, args: object) => Promise<{ totalGBP: number; usdPerGbp: number | null }> })._handler(ctx, {});
    expect(result).toEqual({ totalGBP: 42, usdPerGbp: null });
    expect(ctx.runAction).toHaveBeenCalledTimes(2);
    expect(ctx.runMutation).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(logText(warn.mock.calls)).not.toContain(fixtureSecret);
  });
});
