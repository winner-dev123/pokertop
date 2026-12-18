export interface ChipDenomination {
  value: number;
  color: string;
  stripe: string;
}

/** Cosmetic chip set. Values are abstract chip units — not money. */
export const CHIP_SET: readonly ChipDenomination[] = [
  { value: 25000, color: "#38c8e8", stripe: "#0b0e13" },
  { value: 5000, color: "#e9edf2", stripe: "#14634e" },
  { value: 1000, color: "#c9a96e", stripe: "#0b0e13" },
  { value: 500, color: "#4b2a6b", stripe: "#e9edf2" },
  { value: 100, color: "#15181e", stripe: "#c9a96e" },
  { value: 25, color: "#14634e", stripe: "#e9edf2" },
  { value: 5, color: "#8e2430", stripe: "#e9edf2" },
  { value: 1, color: "#e9edf2", stripe: "#38c8e8" },
];

/** Greedy breakdown of an amount into chips, largest first. */
export function breakdownChips(amount: number, set: readonly ChipDenomination[] = CHIP_SET): Array<{ denom: ChipDenomination; count: number }> {
  let rest = Math.max(0, Math.floor(amount));
  const out: Array<{ denom: ChipDenomination; count: number }> = [];
  for (const denom of [...set].sort((a, b) => b.value - a.value)) {
    const count = Math.floor(rest / denom.value);
    if (count > 0) {
      out.push({ denom, count });
      rest -= count * denom.value;
    }
  }
  return out;
}

export interface ChipPlacement {
  denom: ChipDenomination;
  /** Stack index (column) and height level within the stack. */
  stack: number;
  level: number;
}

/** Arrange a breakdown into stacks of at most `maxPerStack`, one denomination per stack. */
export function stackChips(amount: number, maxPerStack = 10, set: readonly ChipDenomination[] = CHIP_SET): ChipPlacement[] {
  const out: ChipPlacement[] = [];
  let stack = 0;
  for (const { denom, count } of breakdownChips(amount, set)) {
    for (let i = 0; i < count; i++) {
      out.push({ denom, stack: stack + Math.floor(i / maxPerStack), level: i % maxPerStack });
    }
    stack += Math.ceil(count / maxPerStack);
  }
  return out;
}

/** Offset of stack `i` in a compact cluster (row-major, 3 per row). */
export function stackOffset(i: number, chipRadius: number): [number, number] {
  const gap = chipRadius * 2.15;
  const col = i % 3;
  const row = Math.floor(i / 3);
  return [(col - 1) * gap + (row % 2) * gap * 0.5, row * gap * 0.9];
}
