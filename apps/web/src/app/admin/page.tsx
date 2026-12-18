import type { Metadata } from "next";
import { AdminView } from "@/components/admin/AdminView";
import { t } from "@/i18n";

export const metadata: Metadata = { title: t("admin.title"), robots: { index: false, follow: false } };

export default function AdminPage() {
  return <AdminView />;
}
