import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { RegisterForm } from "@/components/auth/RegisterForm";
import { t } from "@/i18n";

export const metadata: Metadata = { title: t("auth.createAccount") };

export default function RegisterPage() {
  return <AuthShell><RegisterForm /></AuthShell>;
}
