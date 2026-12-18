"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button, Panel } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useResetPassword } from "@/lib/api/hooks";
import { PasswordField, apiErrorText } from "./AuthParts";

const INVALID_LINK = /invalid or has expired/i;

export function ResetPassword() {
  const router = useRouter();
  const token = useSearchParams().get("token");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState(false);
  const reset = useResetPassword();

  const tooShort = password.length > 0 && password.length < 10;
  const mismatch = touched && confirm.length > 0 && confirm !== password;
  const err = reset.error;
  const linkDead = err instanceof ApiError && err.status === 400 && INVALID_LINK.test(err.message);

  return (
    <Panel className="p-6">
      <h1 className="font-display text-xl font-medium">{t("auth.resetTitle")}</h1>
      {!token ? (
        <p className="mt-3 text-sm text-platinum/75">{t("auth.resetMissing")}</p>
      ) : reset.isSuccess ? (
        <p role="status" className="mt-3 text-sm text-[#7fd9b9]">{t("auth.resetDone")}</p>
      ) : linkDead ? (
        <p role="alert" className="mt-3 text-sm text-danger">{t("auth.resetFailed")}</p>
      ) : (
        <form className="mt-5 flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (password !== confirm || password.length < 10) return;
          reset.mutate({ token, password }, { onSuccess: () => setTimeout(() => router.replace("/"), 1200) });
        }}>
          <PasswordField label={t("auth.newPassword")} autoComplete="new-password" value={password} onChange={setPassword}
            hint={t("auth.passwordHint")} error={tooShort && touched ? t("auth.err.password") : null} />
          <PasswordField label={t("auth.confirmPassword")} autoComplete="new-password" value={confirm}
            onChange={(v) => { setConfirm(v); setTouched(true); }} error={mismatch ? t("auth.err.mismatch") : null} />
          <Button type="submit" variant="primary" size="lg" disabled={reset.isPending || !password || !confirm}>
            {reset.isPending ? t("auth.resetting") : t("auth.resetSubmit")}
          </Button>
          {err && !linkDead && <p role="alert" className="text-sm text-danger">{apiErrorText(err)}</p>}
        </form>
      )}
      {(!token || linkDead) && (
        <p className="mt-5 text-sm">
          <Link href="/forgot-password" className="text-champagne underline-offset-2 hover:underline">{t("auth.requestNewLink")}</Link>
        </p>
      )}
    </Panel>
  );
}
