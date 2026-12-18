import Link from "next/link";
import { t } from "@/i18n";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
      <p className="font-display text-5xl text-champagne">404</p>
      <Link href="/" className="text-sm text-platinum/80 underline-offset-2 hover:underline">{t("nav.lobby")}</Link>
    </main>
  );
}
