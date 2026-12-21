import { afterEach, describe, expect, it, vi } from "vitest";
import { previewSegment } from "~/server/service/segment-preview";
import { countAudience } from "~/server/service/contact-segment-filter";

const evaluate = vi.hoisted(() => vi.fn());
vi.mock("~/server/redis", () => ({
  getRedis: () => ({ eval: evaluate }),
  redisKey: (key: string) => key,
}));
vi.mock("~/server/service/contact-segment-filter", () => ({
  countAudience: vi.fn(async () => 6),
}));

const preview = () =>
  previewSegment(15, "readers", {
    conditions: [{ field: "plan", operator: "isSet" }],
  });
describe("segment previews", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });
  it("computes once if Redis is unreachable", async () => {
    evaluate.mockRejectedValueOnce(new Error("offline"));
    expect(await preview()).toBe(6);
    expect(countAudience).toHaveBeenCalledTimes(1);
  });
  it("doesn't wait indefinitely for a reconnect", async () => {
    vi.useFakeTimers();
    evaluate.mockReturnValueOnce(new Promise(() => {}));
    const result = preview();
    await vi.advanceTimersByTimeAsync(1600);
    expect(await result).toBe(6);
    expect(countAudience).toHaveBeenCalledTimes(1);
  });
  it("returns the completed count without rescanning if cache storage fails", async () => {
    evaluate
      .mockResolvedValueOnce("scan")
      .mockRejectedValueOnce(new Error("offline"));
    expect(await preview()).toBe(6);
    expect(countAudience).toHaveBeenCalledTimes(1);
  });
});
