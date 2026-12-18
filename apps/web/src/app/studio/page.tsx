import type { Metadata } from "next";
import { StudioView } from "@/components/studio/StudioView";
import { t } from "@/i18n";

export const metadata: Metadata = { title: t("studio.title") };

export default function StudioPage() {
  return <StudioView />;
}
