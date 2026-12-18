import { describe, expect, it } from "vitest";
import {
  type Card,
  type PokerAction,
  type PokerTableConfig,
  type PokerTableState,
  FULL_DECK,
  PokerRuleError,
  applyAction,
  buildPots,
  cardCode,
  cardToString,
  chenScore,
  createTable,
  decideBotAction,
  estimateEquity,
  evaluateHand,
  handRank,
  handleTimeout,
  legalActions,
  parseCard,
  publicView,
  rankCardCodes,
  seatPlayer,
  setSittingOut,
  shuffleDeck,
  standUp,
  startHand,
  takeCashOuts,
  topUp,
} from "../index.js";

// --- helpers ------------------------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CONFIG: PokerTableConfig = { maxSeats: 6, smallBlind: 5, bigBlind: 10, minBuyIn: 10, maxBuyIn: 100_000, actionTimeoutMs: 15_000 };
const NOW = 1_000_000;
const c = (s: string) => s.split(" ").map(parseCard);

/** Table with players in seats 0..n-1 (stacks given) and the button forced so `buttonSeat` gets it on startHand. */
function table(stacks: number[], opts: { buttonSeat?: number; config?: Partial<PokerTableConfig>; bots?: boolean } = {}) {
  let s = createTable({ ...CONFIG, maxSeats: Math.max(stacks.length, 2), ...opts.config });
  stacks.forEach((stack, i) => {
    s = seatPlayer(s, i, { playerId: `id${i}`, name: `P${i}`, isBot: !!opts.bots, buyIn: stack });
  });
  if (opts.buttonSeat !== undefined) s = { ...s, buttonSeat: (opts.buttonSeat - 1 + s.seats.length) % s.seats.length };
  return s;
}

/** Replace hole cards and the upcoming board in a freshly started hand. */
function rig(state: PokerTableState, holes: Record<number, string>, board: string): PokerTableState {
  const s = structuredClone(state);
  const used = new Set<Card>();
  for (const [seat, cards] of Object.entries(holes)) {
    s.seats[Number(seat)]!.holeCards = c(cards);
    c(cards).forEach((x) => used.add(x));
  }
  const b = c(board);
  b.forEach((x) => used.add(x));
  // Any seat without rigged cards gets unused ones.
  const rest = FULL_DECK.filter((x) => !used.has(x));
  for (const seat of s.seats) if (seat?.inHand && !Object.keys(holes).includes(String(s.seats.indexOf(seat)))) seat.holeCards = rest.splice(0, 2);
  s.deck = [...rest, ...b.reverse()]; // the engine pops from the end
  return s;
}

function act(s: PokerTableState, action: PokerAction, seat = s.toAct!): PokerTableState {
  return applyAction(s, seat, action, NOW);
}

function chipsOnTable(s: PokerTableState): number {
  let total = 0;
  for (const seat of s.seats) if (seat) total += seat.stack + seat.committedStreet;
  for (const p of s.pots) total += p.amount;
  return total;
}

function expectRuleError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PokerRuleError);
    expect((e as PokerRuleError).code).toBe(code);
    return;
  }
  throw new Error(`expected PokerRuleError ${code}`);
}

// --- cards ----------------------------------------------------------------------------------------------

describe("cards", () => {
  it("parses and prints", () => {
    expect(parseCard("as")).toBe("As");
    expect(parseCard("10h")).toBe("Th");
    expect(parseCard("K♠")).toBe("Ks");
    expect(cardToString("Td", true)).toBe("10♦");
    expect(() => parseCard("1x")).toThrow();
    expect(cardCode("2c")).toBe(0);
    expect(cardCode("As")).toBe(51);
  });
  it("shuffles a full deck deterministically from the rng", () => {
    const d1 = shuffleDeck(mulberry32(7));
    expect(new Set(d1).size).toBe(52);
    expect(shuffleDeck(mulberry32(7))).toEqual(d1);
    expect(shuffleDeck(mulberry32(8))).not.toEqual(d1);
    expect(shuffleDeck(() => 0.9999999999).length).toBe(52);
  });
});

// --- evaluator --------------------------------------------------------------------------------------------

/** Independent, slow reference evaluator for five cards: [category, ...tiebreak ranks]. */
function naive5(cards: number[]): number[] {
  const ranks = cards.map((x) => x >> 2).sort((a, b) => b - a);
  const flush = cards.every((x) => (x & 3) === (cards[0]! & 3));
  const uniq = [...new Set(ranks)];
  let straightTop = -1;
  if (uniq.length === 5 && ranks[0]! - ranks[4]! === 4) straightTop = ranks[0]!;
  if (uniq.length === 5 && ranks[0] === 12 && ranks[1] === 3) straightTop = 3;
  const groups = uniq.map((r) => [ranks.filter((x) => x === r).length, r] as const).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const byGroup = groups.map((g) => g[1]);
  if (straightTop >= 0 && flush) return [8, straightTop];
  if (groups[0]![0] === 4) return [7, ...byGroup];
  if (groups[0]![0] === 3 && groups[1]![0] === 2) return [6, ...byGroup];
  if (flush) return [5, ...ranks];
  if (straightTop >= 0) return [4, straightTop];
  if (groups[0]![0] === 3) return [3, ...byGroup];
  if (groups[0]![0] === 2 && groups[1]![0] === 2) return [2, ...byGroup];
  if (groups[0]![0] === 2) return [1, ...byGroup];
  return [0, ...ranks];
}
function cmpArr(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? -1) !== (b[i] ?? -1)) return (a[i] ?? -1) - (b[i] ?? -1);
  return 0;
}
function naiveBest(cards: number[]): number[] {
  let best: number[] = [-1];
  const n = cards.length;
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++) {
      const five = cards.filter((_, i) => i !== a && i !== b).slice(0, 5);
      if (n === 7 && five.length === 5) best = cmpArr(naive5(five), best) > 0 ? naive5(five) : best;
    }
  return best;
}

describe("hand evaluator", () => {
  it("identifies every category with descriptions", () => {
    const cases: [string, string, string][] = [
      ["As Ks Qs Js Ts 2d 3c", "straight-flush", "Royal Flush"],
      ["9h 8h 7h 6h 5h Ah Kd", "straight-flush", "Straight Flush, Nine high"],
      ["Ad 2d 3d 4d 5d Kc Kh", "straight-flush", "Straight Flush, Five high"],
      ["7c 7d 7h 7s Kd 2c 3c", "four-of-a-kind", "Four of a Kind, Sevens"],
      ["Qc Qd Qh 4s 4d 2c 3c", "full-house", "Full House, Queens over Fours"],
      ["Qc Qd Qh 4s 4d 4c 3c", "full-house", "Full House, Queens over Fours"],
      ["Ac 9c 7c 4c 2c Kd Kh", "flush", "Flush, Ace high"],
      ["Tc 9d 8h 7s 6c 2d 2h", "straight", "Straight, Ten high"],
      ["Ac 2d 3h 4s 5c Kd 9h", "straight", "Straight, Five high"],
      ["8c 8d 8h Ks 2c 4d 6h", "three-of-a-kind", "Three of a Kind, Eights"],
      ["Kc Kd 7h 7s 2c 4d 9h", "two-pair", "Two Pair, Kings and Sevens"],
      ["Jc Jd 7h 5s 2c 4d 9h", "pair", "Pair of Jacks"],
      ["Ac Jd 7h 5s 2c 4d 9h", "high-card", "High Card, Ace"],
    ];
    for (const [cards, category, description] of cases) {
      const ev = evaluateHand(c(cards));
      expect(ev.category, cards).toBe(category);
      expect(ev.description, cards).toBe(description);
      expect(ev.cards).toHaveLength(5);
    }
  });

  it("returns the five best cards", () => {
    expect(evaluateHand(c("Ad 2d 3d 4d 5d Kc Kh")).cards).toEqual(c("5d 4d 3d 2d Ad"));
    expect(evaluateHand(c("Kc Kd 7h 7s 2c 4d 9h")).cards).toEqual(c("Kd Kc 7s 7h 9h"));
    expect(evaluateHand(c("Ac 9c 7c 4c 2c 3c Kh")).cards).toEqual(c("Ac 9c 7c 4c 3c"));
  });

  it("breaks ties by kickers", () => {
    expect(handRank(c("Ac Ad Kh 9s 2c 3d 4h"))).toBeGreaterThan(handRank(c("As Ah Qh 9s 2c 3d 4h")));
    expect(handRank(c("Kc Kd 7h 7s 2c 2d Ah"))).toBeGreaterThan(handRank(c("Kc Kd 7h 7s 2c 2d Qh")));
    // Third pair is ignored except as a kicker candidate.
    expect(evaluateHand(c("Kc Kd 7h 7s 5c 5d 2h")).description).toBe("Two Pair, Kings and Sevens");
    expect(handRank(c("Kc Kd 7h 7s 5c 5d 2h"))).toBe(handRank(c("Kc Kd 7h 7s 5c 3d 2h")));
    // Wheel loses to six-high straight; ace-high straight is the best.
    expect(handRank(c("Ac 2d 3h 4s 5c"))).toBeLessThan(handRank(c("2d 3h 4s 5c 6d")));
    expect(handRank(c("Ac Kd Qh Js Tc"))).toBeGreaterThan(handRank(c("Kd Qh Js Tc 9d")));
    // Flush beats straight, full house beats flush.
    expect(handRank(c("2c 5c 7c 9c Jc Tc 8h"))).toBeGreaterThan(handRank(c("Tc 9d 8h 7s 6c")));
  });

  it("detects a board that plays (split)", () => {
    const board = "As Ks Qs Js Ts";
    expect(handRank(c(`2c 3d ${board}`))).toBe(handRank(c(`4h 5h ${board}`)));
    const b2 = "Ac Ad Kc Kd Qh";
    expect(handRank(c(`2c 3d ${b2}`))).toBe(handRank(c(`4h 5s ${b2}`)));
    expect(handRank(c(`Kh 3d ${b2}`))).toBeGreaterThan(handRank(c(`4h 5s ${b2}`)));
  });

  it("agrees with a naive reference evaluator on random hands", () => {
    const rng = mulberry32(42);
    for (let t = 0; t < 1500; t++) {
      const d = shuffleDeck(rng).map(cardCode);
      const a = d.slice(0, 7);
      const b = d.slice(7, 14);
      const fast = Math.sign(rankCardCodes(a) - rankCardCodes(b));
      const slow = Math.sign(cmpArr(naiveBest(a), naiveBest(b)));
      expect(fast).toBe(slow);
      expect(rankCardCodes(a) >> 20).toBe(naiveBest(a)[0]);
    }
  });

  it("is fast enough for Monte-Carlo bots", () => {
    const rng = mulberry32(1);
    const t0 = performance.now();
    const eq = estimateEquity(c("Ah Ad"), [], 3, 500, rng);
    const ms = performance.now() - t0;
    expect(eq).toBeGreaterThan(0.55);
    expect(eq).toBeLessThan(0.8);
    expect(ms).toBeLessThan(200);
  });
});

// --- table: seating ---------------------------------------------------------------------------------------

describe("seating", () => {
  it("validates seats and buy-ins", () => {
    let s = createTable(CONFIG);
    s = seatPlayer(s, 0, { playerId: "a", name: "A", isBot: false, buyIn: 500 });
    expectRuleError(() => seatPlayer(s, 0, { playerId: "b", name: "B", isBot: false, buyIn: 500 }), "SEAT_TAKEN");
    expectRuleError(() => seatPlayer(s, 1, { playerId: "a", name: "A", isBot: false, buyIn: 500 }), "ALREADY_SEATED");
    expectRuleError(() => seatPlayer(s, 1, { playerId: "b", name: "B", isBot: false, buyIn: 5 }), "INVALID_BUY_IN");
    expectRuleError(() => seatPlayer(s, 1, { playerId: "b", name: "B", isBot: false, buyIn: 10.5 }), "INVALID_BUY_IN");
    expectRuleError(() => seatPlayer(s, 9, { playerId: "b", name: "B", isBot: false, buyIn: 500 }), "INVALID_SEAT");
    expectRuleError(() => createTable({ ...CONFIG, maxSeats: 10 }), "INVALID_CONFIG");
    expectRuleError(() => startHand(s, mulberry32(1), NOW), "NOT_ENOUGH_PLAYERS");
  });

  it("is plain JSON and never mutates inputs", () => {
    const s = table([1000, 1000, 1000]);
    const frozen = JSON.stringify(s);
    const h = startHand(s, mulberry32(3), NOW);
    expect(JSON.stringify(s)).toBe(frozen);
    expect(JSON.parse(JSON.stringify(h))).toEqual(h);
  });

  it("stands up between hands immediately and mid-hand at hand end", () => {
    let s = table([1000, 1000, 1000], { buttonSeat: 0 });
    s = standUp(s, 2, NOW);
    expect(s.seats[2]).toBeNull();
    expect(s.cashOuts).toEqual([{ playerId: "id2", name: "P2", seatIndex: 2, amount: 1000, handNumber: 0 }]);
    const drained = takeCashOuts(s);
    expect(drained.cashOuts).toHaveLength(1);
    expect(drained.state.cashOuts).toEqual([]);

    s = table([1000, 1000, 1000], { buttonSeat: 0 });
    s = startHand(s, mulberry32(1), NOW); // button 0, SB 1, BB 2, UTG = 0
    expect(s.toAct).toBe(0);
    s = standUp(s, 1, NOW); // SB leaves out of turn: folded now, 5 chips stay in the pot
    expect(s.seats[1]!.folded && s.seats[1]!.leaving).toBe(true);
    expect(s.cashOuts).toEqual([]);
    s = act(s, { kind: "fold" }); // button folds -> BB wins
    expect(s.street).toBe("idle");
    expect(s.seats[1]).toBeNull();
    expect(s.cashOuts).toEqual([{ playerId: "id1", name: "P1", seatIndex: 1, amount: 995, handNumber: 1 }]);
    expect(s.seats[2]!.stack).toBe(1005);
  });

  it("top-ups only between hands and within the buy-in range", () => {
    let s = table([1000, 1000], { config: { maxBuyIn: 2000, minBuyIn: 100 } });
    s = topUp(s, 0, 500);
    expect(s.seats[0]!.stack).toBe(1500);
    expectRuleError(() => topUp(s, 0, 600), "INVALID_BUY_IN");
    const h = startHand(s, mulberry32(1), NOW);
    expectRuleError(() => topUp(h, 0, 10), "HAND_IN_PROGRESS");
  });

  it("skips players sitting out or busted", () => {
    let s = table([1000, 1000, 1000]);
    s = setSittingOut(s, 1, true);
    s = startHand(s, mulberry32(1), NOW);
    expect(s.seats[1]!.inHand).toBe(false);
    expect(s.seats[1]!.holeCards).toEqual([]);
    expect(s.events[0]).toMatchObject({ type: "hand-start", seats: expect.not.arrayContaining([1]) });
  });
});

// --- table: betting rules -------------------------------------------------------------------------------

describe("blinds and order", () => {
  it("heads-up: button posts the small blind, acts first preflop and last postflop", () => {
    let s = table([1000, 1000], { buttonSeat: 1 });
    s = startHand(s, mulberry32(1), NOW);
    expect(s.buttonSeat).toBe(1);
    expect(s.smallBlindSeat).toBe(1);
    expect(s.bigBlindSeat).toBe(0);
    expect(s.seats[1]!.committedStreet).toBe(5);
    expect(s.seats[0]!.committedStreet).toBe(10);
    expect(s.toAct).toBe(1);
    expect(s.actionDeadline).toBe(NOW + CONFIG.actionTimeoutMs);
    s = act(s, { kind: "call" });
    expect(s.toAct).toBe(0); // big blind option
    expect(legalActions(s, 0)).toMatchObject({ canCheck: true, canRaise: true, minTo: 20 });
    s = act(s, { kind: "check" });
    expect(s.street).toBe("flop");
    expect(s.board).toHaveLength(3);
    expect(s.pots).toEqual([{ amount: 20, eligibleSeats: [0, 1] }]);
    expect(s.toAct).toBe(0); // big blind first postflop
    s = act(s, { kind: "check" });
    expect(s.toAct).toBe(1);
    // Next hand the button moves.
    s = act(s, { kind: "check" });
    s = act(s, { kind: "check" });
    s = act(s, { kind: "check" });
    s = act(s, { kind: "check" });
    s = act(s, { kind: "check" });
    expect(s.street).toBe("showdown");
    s = startHand(s, mulberry32(2), NOW);
    expect(s.buttonSeat).toBe(0);
    expect(s.smallBlindSeat).toBe(0);
  });

  it("multi-way: blinds left of the button, UTG first, button moves clockwise", () => {
    let s = table([1000, 1000, 1000, 1000], { buttonSeat: 2 });
    s = startHand(s, mulberry32(1), NOW);
    expect([s.buttonSeat, s.smallBlindSeat, s.bigBlindSeat, s.toAct]).toEqual([2, 3, 0, 1]);
    expect(s.seats.every((x) => x!.holeCards.length === 2)).toBe(true);
    expect(s.deck).toHaveLength(44);
  });

  it("everyone folds to the big blind", () => {
    let s = table([1000, 1000, 1000], { buttonSeat: 0 });
    s = startHand(s, mulberry32(1), NOW);
    s = act(s, { kind: "fold" }); // button
    s = act(s, { kind: "fold" }); // SB
    expect(s.street).toBe("idle");
    expect(s.toAct).toBeNull();
    expect(s.seats.map((x) => x!.stack)).toEqual([1000, 995, 1005]);
    const types = s.events.map((e) => e.type);
    expect(types).toEqual(["hand-start", "post-blind", "post-blind", "deal-hole", "action", "action", "uncalled-return", "pot-award", "hand-end"]);
    expect(s.events.find((e) => e.type === "pot-award")).toMatchObject({ seats: [2], amounts: [10], handDescription: null });
    // seq increases across hands
    const lastSeq = s.events.at(-1)!.seq;
    s = startHand(s, mulberry32(2), NOW);
    expect(s.events[0]!.seq).toBe(lastSeq + 1);
  });

  it("short-stacked blinds go all-in and the board runs out", () => {
    let s = table([1000, 1000], { buttonSeat: 0 });
    s = { ...s, seats: s.seats.map((x, i) => (i === 1 ? { ...x!, stack: 4 } : x)) };
    s = startHand(s, mulberry32(5), NOW); // seat 1 is BB with 4 chips
    // BB posted 4 all-in; SB/button posted 5 which already covers it: no action needed.
    expect(s.street).toBe("showdown");
    expect(s.board).toHaveLength(5);
    expect(s.events.some((e) => e.type === "uncalled-return" && e.seat === 0 && e.amount === 1)).toBe(true);
    expect(s.events.filter((e) => e.type === "reveal")).toHaveLength(2);
    expect(s.seats[0]!.stack + s.seats[1]!.stack).toBe(1004);
  });

  it("a short big blind still has to be called in full by others", () => {
    let s = table([1000, 1000, 1000], { buttonSeat: 0 });
    s = { ...s, seats: s.seats.map((x, i) => (i === 2 ? { ...x!, stack: 3 } : x)) };
    s = startHand(s, mulberry32(5), NOW);
    expect(s.seats[2]!.allIn).toBe(true);
    expect(legalActions(s, 0)).toMatchObject({ callAmount: 10, minTo: 20 });
  });
});

describe("raising rules", () => {
  it("enforces the minimum raise; smaller only as all-in", () => {
    let s = table([1000, 1000, 1000], { buttonSeat: 0 });
    s = startHand(s, mulberry32(1), NOW); // UTG = button = seat 0
    expect(legalActions(s, 0)).toMatchObject({ canRaise: true, minTo: 20, maxTo: 1000, callAmount: 10 });
    expectRuleError(() => act(s, { kind: "raise", to: 15 }), "INVALID_AMOUNT");
    expectRuleError(() => act(s, { kind: "bet", to: 30 }), "ILLEGAL_ACTION");
    expectRuleError(() => act(s, { kind: "check" }), "ILLEGAL_ACTION");
    expectRuleError(() => applyAction(s, 1, { kind: "fold" }, NOW), "NOT_YOUR_TURN");
    s = act(s, { kind: "raise", to: 35 }); // raise of 25
    expect(s.minRaise).toBe(25);
    expect(legalActions(s, 1)).toMatchObject({ minTo: 60, callAmount: 30 });
    expectRuleError(() => act(s, { kind: "raise", to: 59 }), "INVALID_AMOUNT");
    s = act(s, { kind: "raise", to: 100 }); // raise of 65
    expect(legalActions(s, 2)).toMatchObject({ minTo: 165 });
    s = act(s, { kind: "fold" });
    s = act(s, { kind: "call" });
    expect(s.street).toBe("flop");
    // Postflop: bet at least one big blind, unless all-in.
    expect(legalActions(s, s.toAct!)).toMatchObject({ canBet: true, canCheck: true, minTo: 10, maxTo: 900 });
    expectRuleError(() => act(s, { kind: "bet", to: 9 }), "INVALID_AMOUNT");
  });

  it("an incomplete all-in raise does not reopen betting for players who already acted", () => {
    // seat0 button/UTG 1000, seat1 SB 1000, seat2 BB 1000, seat3 has only 150.
    let s = table([1000, 1000, 1000, 150], { buttonSeat: 3 }); // button 3, SB 0, BB 1, UTG 2
    s = startHand(s, mulberry32(1), NOW);
    expect(s.toAct).toBe(2);
    s = act(s, { kind: "raise", to: 100 }); // UTG raises by 90 -> minRaise 90
    s = act(s, { kind: "all-in" }); // seat3 to 150: +50 < 90, incomplete
    expect(s.currentBet).toBe(150);
    expect(s.minRaise).toBe(90);
    // SB and BB have not acted yet: they may re-raise (min to 150 + 90).
    expect(legalActions(s, 0)).toMatchObject({ canRaise: true, minTo: 240, callAmount: 145 });
    s = act(s, { kind: "call" });
    s = act(s, { kind: "call" }); // BB calls
    // Back to UTG who already acted: may only call or fold.
    expect(s.toAct).toBe(2);
    const la = legalActions(s, 2);
    expect(la).toMatchObject({ canCall: true, callAmount: 50, canRaise: false, canAllIn: false, canFold: true });
    expectRuleError(() => act(s, { kind: "raise", to: 300 }), "ILLEGAL_ACTION");
    expectRuleError(() => act(s, { kind: "all-in" }), "ILLEGAL_ACTION");
    s = act(s, { kind: "call" });
    expect(s.street).toBe("flop");
  });

  it("cumulative incomplete raises totalling a full raise do reopen betting", () => {
    let s = table([1000, 1000, 145, 1000], { buttonSeat: 0 }); // button 0, SB 1, BB 2, UTG 3
    s = startHand(s, mulberry32(1), NOW);
    expect(s.toAct).toBe(3);
    s = act(s, { kind: "call" }, 3); // limp (acted at 10)
    s = act(s, { kind: "raise", to: 100 }, 0); // full raise (+90) re-opens for the limper
    s = act(s, { kind: "fold" }, 1);
    s = act(s, { kind: "all-in" }, 2); // 145: +45, incomplete
    expect(legalActions(s, 3)).toMatchObject({ canRaise: true, minTo: 235 });
    s = act(s, { kind: "call" }, 3);
    expect(legalActions(s, 0)).toMatchObject({ canRaise: false, canCall: true, callAmount: 45 });

    let t = table([1000, 1000, 145, 200], { buttonSeat: 1 }); // button 1, SB 2, BB 3, UTG 0
    t = startHand(t, mulberry32(1), NOW);
    t = act(t, { kind: "raise", to: 100 }, 0); // +90
    t = act(t, { kind: "call" }, 1);
    t = act(t, { kind: "all-in" }, 2); // 145 (+45)
    t = act(t, { kind: "all-in" }, 3); // 200 (+55): 100 total over seat0's 100 >= 90
    expect(legalActions(t, 0)).toMatchObject({ canRaise: true, minTo: 290 });
  });
});

// --- pots ---------------------------------------------------------------------------------------------------

describe("pots and showdown", () => {
  it("builds side pots including dead money", () => {
    expect(
      buildPots([
        { seat: 0, amount: 100, folded: false },
        { seat: 1, amount: 300, folded: false },
        { seat: 2, amount: 600, folded: false },
        { seat: 3, amount: 600, folded: false },
        { seat: 4, amount: 50, folded: true },
      ]),
    ).toEqual([
      { amount: 450, eligibleSeats: [0, 1, 2, 3] },
      { amount: 600, eligibleSeats: [1, 2, 3] },
      { amount: 600, eligibleSeats: [2, 3] },
    ]);
  });

  it("three different all-in sizes: each pot goes to the best eligible hand", () => {
    // seat0 100 chips, seat1 300, seat2 600, seat3 2000 (button 3 -> SB 0, BB 1, UTG 2)
    let s = table([100, 300, 600, 2000], { buttonSeat: 3 });
    s = startHand(s, mulberry32(1), NOW);
    s = rig(s, { 0: "Ah Ad", 1: "Kh Kd", 2: "Qh Qd", 3: "Jh Jd" }, "2c 7s 9c 3d 4s");
    s = act(s, { kind: "all-in" }, 2); // 600
    s = act(s, { kind: "call" }, 3); // 600
    s = act(s, { kind: "all-in" }, 0); // 100
    s = act(s, { kind: "all-in" }, 1); // 300
    expect(s.street).toBe("showdown");
    const awards = s.events.filter((e) => e.type === "pot-award");
    expect(awards).toMatchObject([
      { potIndex: 0, amount: 400, seats: [0], handDescription: "Pair of Aces" },
      { potIndex: 1, amount: 600, seats: [1], handDescription: "Pair of Kings" },
      { potIndex: 2, amount: 600, seats: [2], handDescription: "Pair of Queens" },
    ]);
    expect(s.seats.map((x) => x!.stack)).toEqual([400, 600, 600, 1400]);
    expect(s.events.filter((e) => e.type === "showdown")).toHaveLength(4);
  });

  it("splits a pot with the odd chip to the first winner left of the button", () => {
    // button 0, SB 1, BB 2. Button calls, SB folds (5 dead), BB checks: pot 25. Royal flush on board.
    let s = table([1000, 1000, 1000], { buttonSeat: 0 });
    s = startHand(s, mulberry32(1), NOW);
    s = rig(s, { 0: "2c 3d", 1: "4h 5h", 2: "6c 7d" }, "As Ks Qs Js Ts");
    s = act(s, { kind: "call" }, 0);
    s = act(s, { kind: "fold" }, 1);
    s = act(s, { kind: "check" }, 2);
    for (let k = 0; k < 6; k++) s = act(s, { kind: "check" });
    const award = s.events.find((e) => e.type === "pot-award");
    expect(award).toMatchObject({ amount: 25, seats: [2, 0], amounts: [13, 12], handDescription: "Royal Flush" });
    expect(s.seats.map((x) => x!.stack)).toEqual([1002, 995, 1003]);
  });

  it("uses kickers at showdown", () => {
    let s = table([1000, 1000], { buttonSeat: 0 });
    s = startHand(s, mulberry32(1), NOW);
    s = rig(s, { 0: "Ac Qd", 1: "Ah Jd" }, "As 8c 5h 3d 2s");
    s = act(s, { kind: "all-in" });
    s = act(s, { kind: "call" });
    expect(s.seats[0]!.stack).toBe(2000);
    expect(s.seats[1]!.stack).toBe(0);
  });
});

// --- timeouts / views ---------------------------------------------------------------------------------------

describe("timeouts", () => {
  it("auto-folds facing a bet and auto-checks otherwise, only after the deadline", () => {
    let s = table([1000, 1000, 1000], { buttonSeat: 0 });
    s = startHand(s, mulberry32(1), NOW);
    expect(handleTimeout(s, NOW + CONFIG.actionTimeoutMs - 1)).toBe(s);
    s = handleTimeout(s, NOW + CONFIG.actionTimeoutMs);
    expect(s.seats[0]!.folded).toBe(true);
    expect(s.events.at(-1)).toMatchObject({ type: "action", seat: 0, kind: "fold", auto: "timeout" });
    const t2 = NOW + 20_000;
    expect(s.actionDeadline).toBe(NOW + 2 * CONFIG.actionTimeoutMs); // next clock starts at the auto-action time
    s = applyAction(s, 1, { kind: "call" }, t2);
    expect(s.toAct).toBe(2);
    expect(s.actionDeadline).toBe(t2 + CONFIG.actionTimeoutMs);
    s = handleTimeout(s, t2 + CONFIG.actionTimeoutMs);
    expect(s.seats[2]!.folded).toBe(false);
    expect(s.events.at(-2)).toMatchObject({ type: "action", seat: 2, kind: "check", auto: "timeout" });
    expect(s.street).toBe("flop");
  });

  it("is a no-op between hands", () => {
    const s = table([1000, 1000]);
    expect(handleTimeout(s, Number.MAX_SAFE_INTEGER)).toBe(s);
  });
});

describe("publicView", () => {
  it("never leaks the deck or other players' hole cards", () => {
    const rng = mulberry32(99);
    for (let hand = 0; hand < 40; hand++) {
      let s = table([1000, 1000, 1000, 1000, 1000]);
      s = startHand(s, rng, NOW);
      while (s.toAct !== null) {
        for (let viewer = -1; viewer < 5; viewer++) {
          const v = publicView(s, viewer < 0 ? null : viewer);
          const json = JSON.stringify(v);
          expect(json).not.toContain("deck");
          for (const card of s.deck) expect(json).not.toContain(`"${card}"`);
          s.seats.forEach((seat, i) => {
            const hidden = i !== viewer && !seat!.revealed;
            for (const card of seat!.holeCards) {
              if (hidden) expect(json).not.toContain(`"${card}"`);
            }
            expect(v.seats[i]!.hasCards).toBe(true);
            expect(v.seats[i]!.holeCards).toEqual(hidden ? null : seat!.holeCards);
          });
          expect(v.legalActions === null).toBe(viewer !== s.toAct);
        }
        s = act(s, decideBotAction(s, s.toAct, rng));
      }
      // After the hand: only revealed (showdown) cards are visible to others.
      const v = publicView(s, null);
      s.seats.forEach((seat, i) => expect(v.seats[i]!.holeCards).toEqual(seat!.revealed ? seat!.holeCards : null));
    }
  });
});

// --- bots ---------------------------------------------------------------------------------------------------

describe("bots", () => {
  it("chen scores are sensible", () => {
    expect(chenScore("As", "Ad")).toBe(20);
    expect(chenScore("As", "Ks")).toBe(12);
    expect(chenScore("Ah", "Kd")).toBe(10);
    expect(chenScore("7h", "2d")).toBe(-1);
    expect(chenScore("2h", "2d")).toBe(5);
  });

  it("always choose legal actions across many all-bot hands", () => {
    const rng = mulberry32(2024);
    let actions = 0;
    const kinds = new Set<string>();
    for (let game = 0; game < 25; game++) {
      const n = 2 + (game % 8);
      let s = table(
        Array.from({ length: n }, () => 200 + Math.floor(rng() * 1800)),
        { bots: true },
      );
      for (let hand = 0; hand < 12; hand++) {
        if (s.seats.filter((x) => x && x.stack > 0).length < 2) break;
        s = startHand(s, rng, NOW);
        while (s.toAct !== null) {
          const personality = { tightness: rng(), aggression: rng() };
          const a = decideBotAction(s, s.toAct, rng, personality);
          kinds.add(a.kind);
          s = act(s, a); // throws if illegal
          actions++;
        }
      }
    }
    expect(actions).toBeGreaterThan(500);
    for (const k of ["fold", "check", "call", "raise", "bet"]) expect(kinds.has(k)).toBe(true);
  });

  it("folds trash to a big raise and does not fold the nuts", () => {
    let s = table([1000, 1000], { buttonSeat: 0 });
    s = startHand(s, mulberry32(1), NOW);
    s = rig(s, { 0: "7c 2d", 1: "As Ad" }, "Ah Ac Kd 9s 4h");
    s = act(s, { kind: "call" }); // button limps
    s = act(s, { kind: "raise", to: 400 }); // BB raises big
    const rng = mulberry32(3);
    for (let i = 0; i < 20; i++) expect(decideBotAction(s, 0, rng).kind).toBe("fold");

    let t = table([1000, 1000], { buttonSeat: 0 });
    t = startHand(t, mulberry32(1), NOW);
    t = rig(t, { 0: "As Ad", 1: "7c 2d" }, "Ah Ac Kd 9s 4h");
    t = act(t, { kind: "call" });
    t = act(t, { kind: "check" });
    t = act(t, { kind: "bet", to: 500 }); // BB bets into quads on the flop
    for (let i = 0; i < 20; i++) expect(["call", "raise", "all-in"]).toContain(decideBotAction(t, 0, rng).kind);
  });
});

// --- fuzz ---------------------------------------------------------------------------------------------------

function randomAction(s: PokerTableState, seat: number, rng: () => number): PokerAction {
  const l = legalActions(s, seat);
  const opts: PokerAction[] = [];
  const amount = () => l.minTo + Math.floor(rng() ** 2 * (l.maxTo - l.minTo + 1));
  if (l.canFold && rng() < 0.5) opts.push({ kind: "fold" });
  if (l.canCheck) opts.push({ kind: "check" }, { kind: "check" });
  if (l.canCall) opts.push({ kind: "call" }, { kind: "call" });
  if (l.canBet) opts.push({ kind: "bet", to: amount() });
  if (l.canRaise) opts.push({ kind: "raise", to: amount() });
  if (l.canAllIn && rng() < 0.3) opts.push({ kind: "all-in" });
  if (opts.length === 0) opts.push({ kind: "fold" });
  return opts[Math.floor(rng() * opts.length)]!;
}

describe("randomized play (fuzz)", () => {
  it("conserves chips, never goes negative and never stalls", () => {
    const rng = mulberry32(123456);
    let hands = 0;
    for (let game = 0; game < 120; game++) {
      const maxSeats = 2 + (game % 8);
      let s = createTable({ ...CONFIG, maxSeats, minBuyIn: 20, maxBuyIn: 2000 });
      let bank = 0; // chips brought to the table minus chips cashed out
      let nextId = 0;
      const seatSomeone = () => {
        const free = s.seats.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0);
        if (free.length === 0) return;
        const buyIn = 20 + Math.floor(rng() * 1981);
        s = seatPlayer(s, free[Math.floor(rng() * free.length)]!, { playerId: `p${nextId}`, name: `P${nextId++}`, isBot: false, buyIn });
        bank += buyIn;
      };
      for (let k = 0; k < maxSeats; k++) seatSomeone();
      const check = () => {
        const drained = takeCashOuts(s);
        s = drained.state;
        for (const co of drained.cashOuts) bank -= co.amount;
        expect(chipsOnTable(s)).toBe(bank);
        for (const seat of s.seats) {
          if (!seat) continue;
          expect(seat.stack).toBeGreaterThanOrEqual(0);
          expect(Number.isInteger(seat.stack)).toBe(true);
        }
      };

      for (let h = 0; h < 30; h++) {
        // Between hands: occasionally reseat / top up busted players.
        s.seats.forEach((seat, i) => {
          if (seat && seat.stack === 0) {
            if (rng() < 0.5) s = standUp(s, i, NOW);
            else {
              s = topUp(s, i, 100);
              bank += 100;
            }
          }
        });
        if (rng() < 0.3) seatSomeone();
        check();
        if (s.seats.filter((x) => x && x.stack > 0 && !x.sittingOut).length < 2) {
          seatSomeone();
          seatSomeone();
          if (s.seats.filter((x) => x && x.stack > 0).length < 2) break;
        }
        s = startHand(s, rng, NOW);
        hands++;
        let steps = 0;
        while (s.toAct !== null) {
          expect(++steps).toBeLessThan(400);
          const seat = s.toAct;
          const r = rng();
          if (r < 0.02) {
            // A random player (not necessarily the one to act) stands up mid-hand.
            const occupied = s.seats.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
            s = standUp(s, occupied[Math.floor(rng() * occupied.length)]!, NOW);
          } else if (r < 0.05) {
            s = handleTimeout(s, s.actionDeadline!);
          } else if (r < 0.07) {
            // Illegal attempts must throw and leave the state untouched.
            const before = JSON.stringify(s);
            const other = (seat + 1) % s.seats.length;
            expect(() => applyAction(s, other, { kind: "check" }, NOW)).toThrow(PokerRuleError);
            expect(() => applyAction(s, seat, { kind: "raise", to: -5 }, NOW)).toThrow(PokerRuleError);
            expect(JSON.stringify(s)).toBe(before);
          } else {
            s = applyAction(s, seat, randomAction(s, seat, rng), NOW);
          }
          check();
          if (s.toAct !== null) expect(s.seats[s.toAct]!.folded || s.seats[s.toAct]!.allIn).toBe(false);
        }
        expect(s.events.at(-1)!.type).toBe("hand-end");
        expect(["idle", "showdown"]).toContain(s.street);
        expect(s.pots).toEqual([]);
        // seq strictly increasing
        s.events.forEach((e, i) => i > 0 && expect(e.seq).toBe(s.events[i - 1]!.seq + 1));
        expect(JSON.parse(JSON.stringify(s))).toEqual(s);
        check();
      }
    }
    expect(hands).toBeGreaterThan(2000);
  });
});
