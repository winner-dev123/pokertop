export type LimitPeriod = "day" | "week" | "month";
export const LIMIT_PERIODS: readonly LimitPeriod[] = ["day", "week", "month"];

export interface StakeLimit {
  period: LimitPeriod;
  currency: string;
  /** Minor units; null = no limit. */
  limit: number | null;
  used: number;
  pending: { limit: number | null; effectiveAt: string } | null;
}

export interface ExclusionState {
  kind: "cool_off" | "self_exclusion";
  /** null = permanent. */
  endsAt: string | null;
}

export interface ResponsibleGamingStatus {
  limits: StakeLimit[];
  exclusion: ExclusionState | null;
}

export type ExclusionDuration = "24h" | "7d" | "30d" | "6m" | "1y" | "permanent";
export const EXCLUSION_DURATIONS: readonly ExclusionDuration[] = ["24h", "7d", "30d", "6m", "1y", "permanent"];

/**
 * Mirrors the server rule so the UI can explain it before submitting:
 * adding or lowering a limit protects the player → immediate;
 * raising or removing one → takes effect after a 24-hour cooling period.
 */
export function limitChangeTiming(current: number | null, next: number | null): "none" | "immediate" | "delayed" {
  if (current === next) return "none";
  if (next === null) return "delayed"; // removing
  if (current === null) return "immediate"; // adding
  return next < current ? "immediate" : "delayed";
}

export function isExclusionActive(ex: ExclusionState | null | undefined, now = Date.now()): boolean {
  if (!ex) return false;
  if (ex.endsAt === null) return true;
  const end = Date.parse(ex.endsAt);
  return Number.isNaN(end) ? true : end > now;
}

export interface SupportOrganization {
  name: string;
  url: string;
  region?: string;
}

/**
 * External support organizations. Intentionally empty by default — operators must
 * configure verified, region-appropriate entries (NEXT_PUBLIC_SUPPORT_ORGS as a JSON
 * array of {name, url, region?}). We never ship guessed phone numbers or URLs.
 */
export function supportOrganizations(raw: string | undefined = process.env.NEXT_PUBLIC_SUPPORT_ORGS): SupportOrganization[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (o): o is SupportOrganization =>
        !!o && typeof o === "object" && typeof (o as SupportOrganization).name === "string" &&
        typeof (o as SupportOrganization).url === "string" && /^https:\/\//.test((o as SupportOrganization).url),
    );
  } catch {
    return [];
  }
}
