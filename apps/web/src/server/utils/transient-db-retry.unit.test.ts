import { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "~/server/logger/log";
import { withTransientDbRetry } from "~/server/utils/transient-db-retry";

vi.mock("~/server/logger/log", () => ({ logger: { warn: vi.fn() } }));

function requestError(code: string) {
  return new Prisma.PrismaClientKnownRequestError("Read failed", {
    code,
    clientVersion: "test",
  });
}

describe("withTransientDbRetry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the first successful read without a warning", async () => {
    const read = vi.fn().mockResolvedValue(42);
    await expect(withTransientDbRetry(read)).resolves.toBe(42);
    expect(read).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["P1017", requestError("P1017")],
    [
      "P1001",
      new Prisma.PrismaClientInitializationError("Down", "test", "P1001"),
    ],
    ["P1002", requestError("P1002")],
  ])("retries %s and warns once on recovery", async (code, error) => {
    const read = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(42);
    const result = withTransientDbRetry(read);
    await vi.advanceTimersByTimeAsync(199);
    expect(read).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(101);
    expect(read).toHaveBeenCalledTimes(2);
    await expect(result).resolves.toBe(42);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { code, retries: 1 },
      expect.any(String),
    );
  });

  it("propagates the last error after three attempts", async () => {
    const last = requestError("P1017");
    const read = vi
      .fn()
      .mockRejectedValueOnce(requestError("P1001"))
      .mockRejectedValue(last);
    const failure = expect(withTransientDbRetry(read)).rejects.toBe(last);
    await vi.advanceTimersByTimeAsync(799);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(201);
    expect(read).toHaveBeenCalledTimes(3);
    await failure;
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    requestError("P2002"),
    new Prisma.PrismaClientInitializationError(
      "Bad credentials",
      "test",
      "P1000",
    ),
    new Error("P1017"),
  ])("does not retry unrelated errors: %s", async (error) => {
    const read = vi.fn().mockRejectedValue(error);
    await expect(withTransientDbRetry(read)).rejects.toBe(error);
    expect(read).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
