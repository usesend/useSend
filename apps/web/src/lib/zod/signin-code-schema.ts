import { z } from "zod";

export const SIGN_IN_CODE_LENGTH = 8;

export const otpSchema = z.object({
  otp: z
    .string({ required_error: "OTP is required" })
    // Allow unexpired codes issued before the switch to eight characters.
    .min(5, "Invalid OTP")
    .max(SIGN_IN_CODE_LENGTH, "Invalid OTP")
    .regex(/^[a-z0-9]+$/i, "Invalid OTP")
    .toLowerCase(),
});
