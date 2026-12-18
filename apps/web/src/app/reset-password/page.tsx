import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthShell } from "@/components/auth/AuthShell";
import { ResetPassword } from "@/components/auth/ResetPassword";
import { Spinner } from "@/components/ui/primitives";
import { t } from "@/i18n";

export const metadata: Metadata = { title: t("auth.resetTitle"), robots: { index: false }, referrer: "no-referrer" };

export default function Page() {
  return (
    <AuthShell>
      {/* useSearchParams needs a Suspense boundary for static prerendering. */}
      <Suspense fallback={<Spinner />}>
        <ResetPassword />
      </Suspense>
    </AuthShell>
  );
}
