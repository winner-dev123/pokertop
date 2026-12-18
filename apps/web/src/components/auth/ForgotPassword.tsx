"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button, Panel } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { useForgotPassword } from "@/lib/api/hooks";
import { DevMailbox, Field, apiErrorText } from "./AuthParts";

export function ForgotPassword() {
  const prefill = useSearchParams().get("email") ?? "";
  const [email, setEmail] = useState(prefill);
  const forgot = useForgotPassword();
  return (
    <>
      <Panel className="p-6">
        <h1 className="font-display text-xl font-medium">{t("auth.forgotTitle")}</h1>
        <p className="mt-2 text-sm text-platinum/70">{t("auth.forgotSubtitle")}</p>
        <form className="mt-5 flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          forgot.mutate(email.trim());
        }}>
          <Field label={t("auth.email")} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" variant="primary" size="lg" disabled={forgot.isPending || !email.includes("@")}>
            {forgot.isPending ? t("auth.resending") : t("auth.forgotSubmit")}
          </Button>
          {forgot.isSuccess && <p role="status" className="text-sm text-[#7fd9b9]">{t("auth.forgotSent")}</p>}
          {forgot.isError && <p role="alert" className="text-sm text-danger">{apiErrorText(forgot.error)}</p>}
        </form>
        <p className="mt-5 text-sm">
          <Link href="/login" className="text-champagne underline-offset-2 hover:underline">{t("auth.backToSignIn")}</Link>
        </p>
      </Panel>
      <DevMailbox />
    </>
  );
}
