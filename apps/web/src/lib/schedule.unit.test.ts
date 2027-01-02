import { describe, expect, it } from "vitest";
import { isFutureSchedule, parseSchedule } from "~/lib/schedule";

describe("campaign schedule input", () => {
  const reference = new Date(2026, 0, 1, 10);
  it.each([
    "",
    "nonsense",
    "wrong tomorrow",
    "tomorrow 9am broken",
    "2027-02-29 10:00",
    "2027-10-10 25:01",
  ])("keeps %j unselected", (input) =>
    expect(parseSchedule(input, reference)).toBeNull(),
  );

  it("resolves local time, then rechecks the exact instant on submit", () => {
    const target = new Date(2026, 0, 2, 9);
    expect(parseSchedule("tomorrow 9am", reference)).toEqual(target);
    expect(parseSchedule("2026-01-02 09:00", reference)).toEqual(target);
    expect(isFutureSchedule(target, +reference)).toBe(true);
    expect(isFutureSchedule(target, +target)).toBe(false);
    expect(isFutureSchedule(reference, +target)).toBe(false);
    expect(isFutureSchedule(null, +target)).toBe(false);
    expect(isFutureSchedule(new Date(NaN), +target)).toBe(false);
  });
});
