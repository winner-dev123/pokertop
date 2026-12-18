import type { Metadata } from "next";
import { CaptureClient } from "@/components/capture/CaptureClient";
import { t } from "@/i18n";

export const metadata: Metadata = { title: t("capture.title"), robots: { index: false } };

export default async function CapturePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <CaptureClient token={decodeURIComponent(token)} />;
}
