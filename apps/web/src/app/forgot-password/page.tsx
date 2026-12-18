import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthShell } from "@/components/auth/AuthShell";
import { ForgotPassword } from "@/components/auth/ForgotPassword";
import { Spinner } from "@/components/ui/primitives";
import { t } from "@/i18n";

export const metadata: Metadata = { title: t("auth.forgotTitle"), robots: { index: false } };

export default function Page() {
  return (
    <AuthShell>
      {/* useSearchParams needs a Suspense boundary for static prerendering. */}
      <Suspense fallback={<Spinner />}>
        <ForgotPassword />
      </Suspense>
    </AuthShell>
  );
}
