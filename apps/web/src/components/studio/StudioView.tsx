"use client";
import {
  ACCESSORIES, AVATAR_MODELS, type Accessory, type AvatarConfig, BLENDSHAPE_INDEX, DEFAULT_AVATAR, FACIAL_HAIR, HAIRSTYLES, OUTFITS,
  createBlendshapeVector, getAvatarModel, sanitizeAvatarConfig,
} from "@pokertop/shared";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { AuthPrompt } from "@/components/auth/AuthPrompt";
import { Brand } from "@/components/shell/Brand";
import { TrackingControls } from "@/components/shell/TrackingControls";
import { Badge, Button, ColorField, Panel, Segmented, Slider, Spinner, cx } from "@/components/ui/primitives";
import { type MessageKey, t } from "@/i18n";
import { useAvatarConfig, useSaveAvatar } from "@/lib/api/hooks";
import { EYE_COLORS, HAIR_COLORS, OUTFIT_COLORS, PRESETS, type PresetId, SKIN_TONES } from "@/lib/avatar/presets";
import { localDriver } from "@/lib/face/localTracking";
import { useRealtimePresence } from "@/lib/realtime/useRealtime";
import { useSession } from "@/lib/stores/session";
import { useReducedMotion } from "@/lib/useReducedMotion";
import type { StudioView as View } from "./StudioScene";

const StudioScene = dynamic(() => import("./StudioScene"), { ssr: false });

type Tab = "appearance" | "face" | "body" | "outfit" | "accessories" | "expression";
const TABS: Tab[] = ["appearance", "face", "body", "outfit", "accessories", "expression"];

const FACE_KEYS = Object.keys(DEFAULT_AVATAR.face) as Array<keyof AvatarConfig["face"]>;
const BODY_KEYS = Object.keys(DEFAULT_AVATAR.body) as Array<keyof AvatarConfig["body"]>;

/** Expression test sliders → blendshape channels they drive. */
const EXPRESSIONS: Array<{ key: MessageKey; channels: Array<keyof typeof BLENDSHAPE_INDEX> }> = [
  { key: "expr.jawOpen", channels: ["jawOpen"] },
  { key: "expr.smile", channels: ["mouthSmileLeft", "mouthSmileRight", "cheekSquintLeft", "cheekSquintRight"] },
  { key: "expr.browInnerUp", channels: ["browInnerUp", "browOuterUpLeft", "browOuterUpRight"] },
  { key: "expr.browDown", channels: ["browDownLeft", "browDownRight"] },
  { key: "expr.blink", channels: ["eyeBlinkLeft", "eyeBlinkRight"] },
  { key: "expr.cheekPuff", channels: ["cheekPuff"] },
  { key: "expr.pucker", channels: ["mouthPucker"] },
];

function OptionGrid<T extends string>({ label, value, options, prefix, onChange }: { label: string; value: T; options: readonly T[]; prefix: string; onChange: (v: T) => void }) {
  return (
    <fieldset>
      <legend className="mb-2 text-xs text-platinum/75">{label}</legend>
      <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {options.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={o === value} onClick={() => onChange(o)}
            className={cx("rounded-lg border px-2 py-2 text-xs transition-colors",
              o === value ? "border-champagne bg-champagne/15 text-champagne" : "border-white/10 hover:border-white/25")}>
            {t(`${prefix}.${o}` as MessageKey)}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function StudioView() {
  const hydrated = useSession((s) => s.hydrated);
  const token = useSession((s) => s.token);
  const player = useSession((s) => s.player);
  const saved = useAvatarConfig();
  const save = useSaveAvatar();
  const reduced = useReducedMotion();
  useRealtimePresence();

  const [draft, setDraft] = useState<AvatarConfig>(DEFAULT_AVATAR);
  const [tab, setTab] = useState<Tab>("appearance");
  const [view, setView] = useState<View>("body");
  const [turntable, setTurntable] = useState(false);
  const [expr, setExpr] = useState<number[]>(() => EXPRESSIONS.map(() => 0));
  const loadedFor = useRef<string | null>(null);

  // Load the saved avatar once per session token.
  useEffect(() => {
    if (saved.data && loadedFor.current !== token) {
      loadedFor.current = token;
      setDraft(saved.data);
    }
  }, [saved.data, token]);

  // Expression test sliders drive the face through the driver's manual override.
  const manual = useMemo(() => createBlendshapeVector(), []);
  useEffect(() => {
    manual.fill(0);
    let any = false;
    EXPRESSIONS.forEach((e, i) => {
      const v = expr[i] ?? 0;
      if (v > 0) any = true;
      for (const ch of e.channels) manual[BLENDSHAPE_INDEX[ch]] = Math.max(manual[BLENDSHAPE_INDEX[ch]]!, v);
    });
    localDriver.setManual(any ? manual : null);
  }, [expr, manual]);
  useEffect(() => () => localDriver.setManual(null), []);

  const base = saved.data ?? DEFAULT_AVATAR;
  const dirty = JSON.stringify(sanitizeAvatarConfig(draft)) !== JSON.stringify(base);
  const selectedModel = getAvatarModel(draft.baseModel);
  const update = (patch: Partial<AvatarConfig>) => setDraft((d) => sanitizeAvatarConfig({ ...d, ...patch }));
  const toggleAccessory = (a: Accessory) =>
    update({ accessories: draft.accessories.includes(a) ? draft.accessories.filter((x) => x !== a) : [...draft.accessories, a] });

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-obsidian">
      <div className="absolute inset-0 lg:right-[420px]">
        {hydrated && <StudioScene config={draft} view={view} turntable={turntable} reducedMotion={reduced} seed={player?.id ?? "studio"} />}
      </div>

      <header className="absolute inset-x-0 top-0 z-10 flex flex-wrap items-center gap-3 px-4 py-3 lg:right-[420px]">
        <Brand compact />
        <h1 className="font-display text-lg font-medium">{t("studio.title")}</h1>
        {!selectedModel && <Badge tone="gold" className="hidden sm:inline-flex">{t("studio.procedural")}</Badge>}
        <Link href="/" className="ml-auto text-sm text-platinum/70 hover:text-platinum">{t("nav.lobby")}</Link>
      </header>

      <div className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 gap-2 lg:left-[calc((100%-420px)/2)]">
        <Segmented<View> label={t("studio.view.body")} value={view} onChange={setView}
          options={[{ value: "face", label: t("studio.view.face") }, { value: "body", label: t("studio.view.body") }]} />
        <Button size="sm" variant={turntable ? "primary" : "secondary"} aria-pressed={turntable} onClick={() => setTurntable((v) => !v)}>
          {t("studio.view.rotate")}
        </Button>
      </div>

      <aside className="absolute inset-x-0 bottom-0 z-20 max-h-[55dvh] overflow-y-auto lg:inset-y-0 lg:left-auto lg:right-0 lg:max-h-none lg:w-[420px]">
        <Panel className="flex min-h-full flex-col gap-5 rounded-none p-5 lg:rounded-l-2xl">
          {!selectedModel && <p className="text-xs text-platinum/55">{t("studio.proceduralHint")}</p>}
          {hydrated && !token && <AuthPrompt />}

          <section className="flex flex-col gap-2" aria-labelledby="studio-character">
            <span id="studio-character" className="text-xs text-platinum/75">{t("studio.character")}</span>
            <div className="grid grid-cols-2 gap-2">
              {[null, ...AVATAR_MODELS.map((m) => m.id)].map((id) => {
                const model = getAvatarModel(id);
                const active = draft.baseModel === id;
                return (
                  <button key={id ?? "custom"} type="button" aria-pressed={active} onClick={() => update({ baseModel: id })}
                    className={cx("rounded-lg border px-3 py-2 text-left text-xs",
                      active ? "border-champagne bg-champagne/15 text-champagne" : "border-white/10 hover:border-white/25")}>
                    {model ? model.name : t("studio.customCharacter")}
                  </button>
                );
              })}
            </div>
            {selectedModel && !selectedModel.rigged && (
              <p className="rounded-lg border border-digital/30 bg-digital/10 p-2 text-[11px] text-digital">{t("studio.staticModelHint")}</p>
            )}
          </section>

          <section className="flex flex-col gap-2">
            <span className="text-xs text-platinum/75">{t("studio.presets")}</span>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(PRESETS) as PresetId[]).map((p) => (
                <Button key={p} size="sm" onClick={() => setDraft({ ...PRESETS[p], baseModel: draft.baseModel })}>{t(`preset.${p}` as MessageKey)}</Button>
              ))}
            </div>
          </section>

          <div role="tablist" aria-label={t("studio.title")} className="flex flex-wrap gap-1 border-b border-white/10 pb-2">
            {TABS.map((id) => (
              <button key={id} role="tab" type="button" aria-selected={tab === id} aria-controls={`panel-${id}`} id={`tab-${id}`} onClick={() => setTab(id)}
                className={cx("rounded-lg px-3 py-1.5 text-xs", tab === id ? "bg-champagne/15 text-champagne" : "text-platinum/70 hover:bg-white/5")}>
                {t(`studio.tab.${id}` as MessageKey)}
              </button>
            ))}
          </div>

          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="flex flex-col gap-5">
            {tab === "appearance" && (
              <>
                <ColorField label={t("studio.skinTone")} value={draft.skinTone} swatches={SKIN_TONES} onChange={(v) => update({ skinTone: v })} />
                <ColorField label={t("studio.eyeColor")} value={draft.eyeColor} swatches={EYE_COLORS} onChange={(v) => update({ eyeColor: v })} />
                <ColorField label={t("studio.hairColor")} value={draft.hairColor} swatches={HAIR_COLORS} onChange={(v) => update({ hairColor: v })} />
                <OptionGrid label={t("studio.hairstyle")} value={draft.hairstyle} options={HAIRSTYLES} prefix="hair" onChange={(v) => update({ hairstyle: v })} />
                <OptionGrid label={t("studio.facialHair")} value={draft.facialHair} options={FACIAL_HAIR} prefix="facialHair" onChange={(v) => update({ facialHair: v })} />
                <Slider label={t("studio.freckles")} min={0} max={1} value={draft.freckles} onChange={(v) => update({ freckles: v })} />
              </>
            )}
            {tab === "face" && FACE_KEYS.map((k) => (
              <Slider key={k} label={t(`face.${k}` as MessageKey)} value={draft.face[k]} onChange={(v) => update({ face: { ...draft.face, [k]: v } })} />
            ))}
            {tab === "body" && BODY_KEYS.map((k) => (
              <Slider key={k} label={t(`body.${k}` as MessageKey)} value={draft.body[k]} onChange={(v) => update({ body: { ...draft.body, [k]: v } })} />
            ))}
            {tab === "outfit" && (
              <>
                <OptionGrid label={t("studio.outfit")} value={draft.outfit} options={OUTFITS} prefix="outfit" onChange={(v) => update({ outfit: v })} />
                <ColorField label={t("studio.outfitPrimary")} value={draft.outfitPrimary} swatches={OUTFIT_COLORS} onChange={(v) => update({ outfitPrimary: v })} />
                <ColorField label={t("studio.outfitSecondary")} value={draft.outfitSecondary} swatches={OUTFIT_COLORS} onChange={(v) => update({ outfitSecondary: v })} />
              </>
            )}
            {tab === "accessories" && (
              <div className="grid grid-cols-2 gap-2">
                {ACCESSORIES.map((a) => (
                  <button key={a} type="button" aria-pressed={draft.accessories.includes(a)} onClick={() => toggleAccessory(a)}
                    className={cx("rounded-lg border px-3 py-2 text-left text-xs",
                      draft.accessories.includes(a) ? "border-champagne bg-champagne/15 text-champagne" : "border-white/10 hover:border-white/25")}>
                    {t(`acc.${a}` as MessageKey)}
                  </button>
                ))}
              </div>
            )}
            {tab === "expression" && (
              <>
                <p className="text-xs text-platinum/55">{t("studio.expressionHint")}</p>
                {EXPRESSIONS.map((e, i) => (
                  <Slider key={e.key} label={t(e.key)} min={0} max={1} value={expr[i] ?? 0}
                    onChange={(v) => setExpr((x) => x.map((old, j) => (j === i ? v : old)))} />
                ))}
                <Button size="sm" variant="ghost" onClick={() => setExpr(EXPRESSIONS.map(() => 0))}>{t("studio.clearExpression")}</Button>
                <div className="border-t border-white/10 pt-4">
                  <TrackingControls />
                </div>
              </>
            )}
          </div>

          <div className="sticky bottom-0 mt-auto flex flex-wrap items-center gap-2 border-t border-white/10 bg-graphite/80 pt-4 backdrop-blur">
            <Button variant="primary" disabled={!token || save.isPending || !dirty} onClick={() => save.mutate(draft, { onSuccess: (s) => setDraft(s) })}>
              {save.isPending ? t("common.saving") : t("studio.save")}
            </Button>
            <Button variant="ghost" disabled={!dirty} onClick={() => setDraft(base)} title={t("studio.resetHint")}>{t("common.reset")}</Button>
            <span className="ml-auto text-xs" role="status" aria-live="polite">
              {saved.isLoading ? <Spinner /> : save.isError ? <span className="text-danger">{t("studio.saveFailed")}</span>
                : dirty ? <span className="text-champagne">{t("studio.unsaved")}</span>
                : save.isSuccess ? <span className="text-[#7fd9b9]">{t("studio.saved")}</span> : null}
            </span>
            {!token && <p className="w-full text-xs text-platinum/50">{t("studio.signInToSave")}</p>}
          </div>
        </Panel>
      </aside>
    </main>
  );
}
