"use client";
import { Segmented, SectionTitle } from "@/components/ui/primitives";
import { t } from "@/i18n";
import type { GraphicsQuality } from "@/lib/graphics";
import { type ReducedMotionPref, useSettings } from "@/lib/stores/settings";

export function GraphicsSettings() {
  const graphics = useSettings((s) => s.graphics);
  const setGraphics = useSettings((s) => s.setGraphics);
  return (
    <div className="flex flex-col gap-2">
      <Segmented<GraphicsQuality> label={t("graphics.quality")} value={graphics} onChange={setGraphics}
        options={(["low", "medium", "high"] as const).map((q) => ({ value: q, label: t(`graphics.${q}`) }))} />
      <p className="text-xs text-platinum/50">{t("graphics.hint")}</p>
    </div>
  );
}

export function AccessibilitySettings() {
  const pref = useSettings((s) => s.reducedMotion);
  const set = useSettings((s) => s.setReducedMotion);
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm">{t("a11y.reducedMotion")}</span>
      <Segmented<ReducedMotionPref> label={t("a11y.reducedMotion")} value={pref} onChange={set}
        options={[
          { value: "system", label: t("a11y.reducedMotion.system") },
          { value: "on", label: t("common.on") },
          { value: "off", label: t("common.off") },
        ]} />
      <p className="text-xs text-platinum/50">{t("a11y.reducedMotionHint")}</p>
    </div>
  );
}

export function SettingsPanel() {
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3"><SectionTitle>{t("table.graphics")}</SectionTitle><GraphicsSettings /></section>
      <section className="flex flex-col gap-3"><SectionTitle>{t("table.accessibility")}</SectionTitle><AccessibilitySettings /></section>
    </div>
  );
}
