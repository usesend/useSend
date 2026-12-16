import { describe, expect, it } from "vitest";
import { otpSchema } from "./signin-code-schema";

describe("email sign-in form", () => {
  it.each(["0AB12CD3", "0AB12"])("accepts and normalizes %s", (otp) => {
    expect(otpSchema.parse({ otp }).otp).toBe(otp.toLowerCase());
  });

  it.each(["abcd", "123456789", "abc-1234"])("rejects %s", (otp) => {
    expect(otpSchema.safeParse({ otp }).success).toBe(false);
  });
});
