"use client";
import QRCode from "qrcode";
import { useCallback, useEffect, useState } from "react";
import { Button, Modal, Spinner } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { useCreatePairing, useRevokePairing } from "@/lib/api/hooks";
import type { PairingResponse } from "@/lib/api/types";
import { useTracking } from "@/lib/stores/tracking";

export function parseExpiry(expiresAt: string | number): number {
  return typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);
}

export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function PairingModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreatePairing();
  const revoke = useRevokePairing();
  const phoneActive = useTracking((s) => s.phoneActive);
  const [pairing, setPairing] = useState<PairingResponse | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);

  const generate = useCallback(() => {
    setQr(null);
    create.mutate(undefined, {
      onSuccess: async (p) => {
        setPairing(p);
        setQr(await QRCode.toDataURL(p.captureUrl, { margin: 1, width: 240, color: { dark: "#0b0e13", light: "#e9edf2" }, errorCorrectionLevel: "M" }));
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (open && !pairing && !create.isPending) generate();
    if (!open) { setPairing(null); setQr(null); revoke.reset(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [open]);

  const remaining = pairing ? parseExpiry(pairing.expiresAt) - now : 0;
  const expired = pairing !== null && remaining <= 0;

  return (
    <Modal open={open} onClose={onClose} title={t("pairing.title")}>
      <div className="flex flex-col items-center gap-4 text-sm">
        <p className="text-platinum/70">{t("pairing.body")}</p>
        {phoneActive && <p role="status" className="text-[#7fd9b9]">{t("pairing.phoneActive")}</p>}
        {create.isPending && <Spinner />}
        {create.isError && <p role="alert" className="text-danger">{create.error.message || t("pairing.error")}</p>}
        {pairing && qr && !expired && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr} alt={pairing.captureUrl} width={240} height={240} className="rounded-xl" />
            <p className="font-mono text-xs text-platinum/60" aria-live="polite">{t("pairing.expiresIn", { time: formatCountdown(remaining) })}</p>
            <Button size="sm" variant="ghost" onClick={() => {
              void navigator.clipboard?.writeText(pairing.captureUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
            }}>{copied ? t("pairing.copied") : t("pairing.copy")}</Button>
          </>
        )}
        {expired && (
          <div className="flex flex-col items-center gap-2">
            <p className="text-platinum/70">{t("pairing.expired")}</p>
            <Button variant="primary" onClick={generate}>{t("pairing.newCode")}</Button>
          </div>
        )}
        <div className="mt-2 flex w-full flex-col items-center gap-2 border-t border-white/10 pt-4">
          <Button variant="danger" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate()}>{t("pairing.revoke")}</Button>
          {revoke.isSuccess && <p role="status" className="text-xs text-platinum/60">{t("pairing.revoked")}</p>}
          {revoke.isError && <p role="alert" className="text-xs text-danger">{revoke.error.message}</p>}
        </div>
      </div>
    </Modal>
  );
}
