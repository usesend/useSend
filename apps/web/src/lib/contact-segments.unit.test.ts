import { describe, expect, it } from "vitest";
import {
  contactSegmentDefinitionSchema,
  describeContactSegmentDefinition,
  normalizeContactSegmentDefinition,
} from "~/lib/contact-segments";

describe("contact-segments", () => {
  it("normalizes condition fields to canonical variable names", () => {
    expect(
      normalizeContactSegmentDefinition(
        {
          conditions: [
            {
              field: "Plan",
              operator: "equals",
              value: "paid",
            },
          ],
        },
        ["plan", "lifecycleStage"],
      ),
    ).toEqual({
      conditions: [
        {
          field: "plan",
          operator: "equals",
          value: "paid",
        },
      ],
    });
  });

  it("rejects empty rule sets and blank contains values that could match everyone", () => {
    expect(
      contactSegmentDefinitionSchema.safeParse({ conditions: [] }).success,
    ).toBe(false);
    expect(
      contactSegmentDefinitionSchema.safeParse({
        conditions: [{ field: "plan", operator: "contains", value: " " }],
      }).success,
    ).toBe(false);
  });

  it("describes the segment definition for the UI", () => {
    expect(
      describeContactSegmentDefinition({
        conditions: [
          {
            field: "plan",
            operator: "equals",
            value: "free",
          },
          {
            field: "company",
            operator: "isSet",
          },
        ],
      }),
    ).toBe('plan is "free" and company is set');
  });
});
