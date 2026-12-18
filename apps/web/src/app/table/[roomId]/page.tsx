import type { Metadata } from "next";
import { TableView } from "@/components/table/TableView";
import { t } from "@/i18n";

export const metadata: Metadata = { title: t("table.table") };

export default async function TablePage({ params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  return <TableView roomId={decodeURIComponent(roomId)} />;
}
