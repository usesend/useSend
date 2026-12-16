import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { previewSegment } from "~/server/service/segment-preview";
import { countAudience } from "~/server/service/contact-segment-filter";
import {
  closeIntegrationConnections,
  integrationEnabled,
} from "~/test/integration/helpers";

vi.mock("~/server/service/contact-segment-filter", () => ({
  countAudience: vi.fn(),
}));

describe.skipIf(!integrationEnabled)(
  "segment preview Redis coordination",
  () => {
    afterAll(closeIntegrationConnections);

    it("serializes scans per team and caches zero counts across equivalent rule orders and field casing", async () => {
      const scan = vi.mocked(countAudience);
      const book = randomUUID();
      const plan = {
        field: "plan",
        operator: "equals" as const,
        value: "paid",
      };
      const country = { field: "country", operator: "isSet" as const };
      const rules = { conditions: [plan, country] };
      let release!: (count: number) => void;
      const blocked = new Promise<number>((resolve) => {
        release = resolve;
      });
      scan.mockResolvedValue(12).mockReturnValueOnce(blocked);
      const first = previewSegment(11, book, rules);
      try {
        await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1));
        expect(await previewSegment(11, book, rules)).toBeNull();
        expect(
          await previewSegment(11, `${book}-other`, { conditions: [plan] }),
        ).toBeNull();
        expect(await previewSegment(12, book, rules)).toBe(12);
        expect(scan).toHaveBeenCalledTimes(2);
      } finally {
        release(0);
        await first;
      }
      expect(
        await previewSegment(11, book, {
          conditions: [country, { ...plan, field: "Plan" }],
        }),
      ).toBe(0);
      expect(scan).toHaveBeenCalledTimes(2);
      expect(await previewSegment(11, `${book}-other`, rules)).toBe(12);
      expect(
        await previewSegment(11, book, {
          conditions: [{ ...plan, value: "Paid" }, country],
        }),
      ).toBe(12);
      expect(scan).toHaveBeenCalledTimes(4);
    });

    it("releases a failed scan without caching its result", async () => {
      const book = randomUUID();
      const rules = {
        conditions: [{ field: "country", operator: "isSet" as const }],
      };
      vi.mocked(countAudience)
        .mockRejectedValueOnce(new Error("scan failed"))
        .mockResolvedValueOnce(7);
      await expect(previewSegment(11, book, rules)).rejects.toThrow(
        "scan failed",
      );
      expect(await previewSegment(11, book, rules)).toBe(7);
    });
  },
);
