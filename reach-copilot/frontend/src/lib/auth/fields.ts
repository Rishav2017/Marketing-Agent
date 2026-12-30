import { z } from "zod";

// Only obvious slips are caught here. The backend makes the real check.

const MIN_PASSWORD_LENGTH = 12;

export const emailField = z
  .string()
  .trim()
  .min(1, "Enter your email address.")
  .regex(/^[^\s@]+@[^\s@]+$/, "Enter a full email address, such as name@example.com.");

export const currentPasswordField = z.string().min(1, "Enter your password.");

export const newPasswordField = z
  .string()
  .min(1, "Choose a password.")
  // Counts characters like the backend does, so an emoji is one.
  .refine((password) => [...password].length >= MIN_PASSWORD_LENGTH, {
    message: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
  });

export const NEW_PASSWORD_HINT = `At least ${MIN_PASSWORD_LENGTH} characters. Unrelated words work well.`;
