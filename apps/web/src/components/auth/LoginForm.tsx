"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { GuestLogin, isGuestLoginDisabled } from "@/components/shell/GuestLogin";
import { Button, Panel } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useLogin } from "@/lib/api/hooks";
import { Field, PasswordField, apiErrorText } from "./AuthParts";

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [guest, setGuest] = useState(false);
  const [guestAvailable, setGuestAvailable] = useState(true);
  useEffect(() => setGuestAvailable(!isGuestLoginDisabled()), []);
  const login = useLogin();
  const err = login.error;
  const errorText = !err ? null : err instanceof ApiError && err.status === 401 ? t("auth.wrongCredentials") : apiErrorText(err);

  return (
    <>
      <Panel className="p-6">
        <h1 className="font-display text-xl font-medium">{t("auth.signInTitle")}</h1>
        <form className="mt-5 flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          login.mutate({ email: email.trim(), password }, { onSuccess: () => router.push("/") });
        }}>
          <Field label={t("auth.email")} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <PasswordField label={t("auth.password")} autoComplete="current-password" value={password} onChange={setPassword} />
          <Link href={email.includes("@") ? `/forgot-password?email=${encodeURIComponent(email.trim())}` : "/forgot-password"}
            className="-mt-2 self-end text-xs text-champagne underline-offset-2 hover:underline">{t("auth.forgotLink")}</Link>
          <Button type="submit" variant="primary" size="lg" disabled={login.isPending || !email || !password}>
            {login.isPending ? t("auth.signingIn") : t("auth.signIn")}
          </Button>
          {errorText && <p role="alert" className="text-sm text-danger">{errorText}</p>}
        </form>
        <p className="mt-5 text-sm text-platinum/60">
          {t("auth.noAccount")} <Link href="/register" className="text-champagne underline-offset-2 hover:underline">{t("auth.createAccount")}</Link>
        </p>
        {guestAvailable && !guest && (
          <div className="mt-4 border-t border-white/8 pt-4">
            <Button variant="ghost" size="sm" onClick={() => setGuest(true)}>{t("auth.tryGuest")}</Button>
          </div>
        )}
      </Panel>
      {guest && <GuestLogin onUnavailable={() => { setGuest(false); setGuestAvailable(false); }} />}
    </>
  );
}
