import type { MessageKey } from "@/i18n";

export const MIN_PASSWORD = 10;

export type RegisterField = "email" | "password";

export interface RegisterInput {
  email: string;
  password: string;
}

/** Client-side pre-validation mirroring the server rules (the server stays authoritative). */
export function validateRegistration(v: RegisterInput): Partial<Record<RegisterField, MessageKey>> {
  const errors: Partial<Record<RegisterField, MessageKey>> = {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) errors.email = "auth.err.email";
  if (v.password.length < MIN_PASSWORD) errors.password = "auth.err.password";
  return errors;
}
