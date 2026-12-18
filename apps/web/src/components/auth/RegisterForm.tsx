"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Panel } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { useRegister } from "@/lib/api/hooks";
import { validateRegistration } from "@/lib/auth";
import { Field, PasswordField, apiErrorText } from "./AuthParts";

/** Email + password only. On success the player is signed in and taken to the lobby. */
export function RegisterForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const register = useRegister();
  const errors = validateRegistration({ email, password });
  const show = (k: keyof typeof errors) => (touched && errors[k] ? t(errors[k]!) : null);

  return (
    <Panel className="p-6">
      <h1 className="font-display text-xl font-medium">{t("auth.registerTitle")}</h1>
      <form noValidate className="mt-5 flex flex-col gap-4" onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (Object.keys(errors).length) return;
        register.mutate({ email: email.trim(), password }, { onSuccess: () => router.push("/") });
      }}>
        <Field label={t("auth.email")} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={show("email")} />
        <PasswordField label={t("auth.password")} autoComplete="new-password" value={password} onChange={setPassword}
          hint={t("auth.passwordHint")} error={show("password")} />
        <Button type="submit" variant="primary" size="lg" disabled={register.isPending}>
          {register.isPending ? t("auth.registering") : t("auth.register")}
        </Button>
        {register.isError && <p role="alert" className="text-sm text-danger">{apiErrorText(register.error)}</p>}
        <p className="text-[11px] text-platinum/50">{t("auth.termsNotice")}</p>
      </form>
      <p className="mt-5 text-sm text-platinum/60">
        {t("auth.haveAccount")} <Link href="/login" className="text-champagne underline-offset-2 hover:underline">{t("auth.signIn")}</Link>
      </p>
    </Panel>
  );
}
