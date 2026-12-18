import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { LoginForm } from "@/components/auth/LoginForm";
import { t } from "@/i18n";

export const metadata: Metadata = { title: t("auth.signIn") };

export default function LoginPage() {
  return <AuthShell><LoginForm /></AuthShell>;
}
