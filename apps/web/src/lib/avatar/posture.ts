/**
 * Seated body language for table characters: a small director that keeps players from freezing in
 * one pose. Every few seconds it picks a new seated posture (leaning in with hands on the table,
 * sitting upright, hands on the knees, leaning back with hands in the lap) and, on its own timer,
 * crosses or uncrosses the legs. Game events steer it:
 *
 * - On a player's turn they sit up straight with their hands on the table, whatever they were doing.
 * - Morale is a 0..1 score fed only by game events (pots won raise it — big ones relative to the
 *   stack a lot — chips lost lower it; it relaxes back over about a minute). When a win lifts it
 *   past MORALE_STAND the player uncrosses, stands up with a fist pump and sits back down.
 *   It is never derived from camera or face data.
 *
 * Output values move smoothly towards their goals, so every change is a natural transition.
 */

export interface PostureCues {
  toAct: boolean;
  /** Chips won in the hand that just finished (0 otherwise). */
  won: number;
  stack: number;
  folded: boolean;
  sittingOut: boolean;
}

export interface Posture {
  /** Upper-body lean in radians (+ forward over the table, − back into the chair). */
  lean: number;
  /** Hips slide forward on the seat (metres) — people slouch a little when leaning back. */
  slide: number;
  /** Where the hands rest; weights sum to 1. */
  table: number;
  knees: number;
  lap: number;
  /** Leg cross: +1 left over right, −1 right over left, 0 both feet on the floor. */
  cross: number;
  /** 0 seated … 1 standing. */
  stand: number;
  /** Raised fist while standing, 0..1. */
  cheer: number;
}

type Goal = Omit<Posture, "stand" | "cheer" | "cross">;

const FORWARD: Goal = { lean: 0.25, slide: 0, table: 1, knees: 0, lap: 0 };
const UPRIGHT: Goal = { lean: 0.08, slide: 0, table: 1, knees: 0, lap: 0 };
const KNEES: Goal = { lean: 0.07, slide: 0, table: 0, knees: 1, lap: 0 };
const BACK: Goal = { lean: -0.2, slide: 0.06, table: 0, knees: 0, lap: 1 };
const ATTENTIVE: Goal = { lean: 0.12, slide: 0, table: 1, knees: 0, lap: 0 };

export const MORALE_STAND = 0.8;
const MORALE_START = 0.2;
const MORALE_RELAX_S = 60;
const STAND_HOLD_S = 4.2;

export function initialPosture(): Posture {
  return { ...FORWARD, cross: 0, stand: 0, cheer: 0 };
}

export class PostureDirector {
  readonly cur: Posture = initialPosture();
  morale = MORALE_START;
  private goal: Goal = FORWARD;
  private crossGoal = 0;
  private t = 0;
  private nextPose: number;
  private nextLegs: number;
  /** Stand-up requested at this time (−1: none); standing lasts until standEnd. */
  private standAt = -1;
  private standEnd = -1;
  private lastWon = 0;
  private lastStack = -1;
  private wasToAct = false;

  /** `crossLegs: false` keeps both feet on the floor (wide gowns). */
  constructor(private readonly rand: () => number, private readonly crossLegs = true) {
    this.nextPose = 3 + rand() * 6;
    this.nextLegs = 4 + rand() * 10;
  }

  get standing(): boolean {
    return this.standAt >= 0;
  }

  update(dt: number, cues: PostureCues | null): Posture {
    const t = (this.t += dt);
    const r = this.rand;
    this.morale = MORALE_START + (this.morale - MORALE_START) * Math.exp(-dt / MORALE_RELAX_S);

    if (cues) {
      // Morale from chips: wins (rising edge of `won`) and losses (stack drops).
      if (cues.won > 0 && this.lastWon === 0) {
        const before = Math.max(1, cues.stack - cues.won);
        this.morale = Math.min(1, this.morale + 0.25 + Math.min(0.75, cues.won / before));
        if (this.morale >= MORALE_STAND && !cues.sittingOut && this.standAt < 0) this.standAt = t;
      } else if (this.lastStack > 0 && cues.stack < this.lastStack && cues.won === 0) {
        this.morale = Math.max(0, this.morale - Math.min(0.3, (this.lastStack - cues.stack) / this.lastStack));
      }
      this.lastWon = cues.won;
      this.lastStack = cues.stack;
    }
    const toAct = !!cues?.toAct;

    // Standing: legs uncross first, then up, hold, and back down. A new turn cuts it short.
    if (this.standAt >= 0) {
      if (toAct) this.standAt = -1;
      else if (this.standEnd < 0 && Math.abs(this.cur.cross) < 0.12) this.standEnd = t + STAND_HOLD_S;
      else if (this.standEnd >= 0 && t >= this.standEnd) this.standAt = -1;
      if (this.standAt < 0) { this.standEnd = -1; this.nextPose = t + 3 + r() * 4; }
    }

    if (toAct) {
      this.goal = ATTENTIVE;
    } else if (this.wasToAct) {
      this.nextPose = t + 1.5 + r() * 3; // stay attentive a moment after acting
    } else if (t >= this.nextPose) {
      this.goal = this.pickPose(!!cues?.folded);
      this.nextPose = t + 4 + r() * 7;
    }
    this.wasToAct = toAct;
    if (t >= this.nextLegs && this.crossLegs) {
      this.crossGoal = this.crossGoal !== 0 ? 0 : r() < 0.55 ? (r() < 0.5 ? 1 : -1) : 0;
      this.nextLegs = t + (this.crossGoal !== 0 ? 8 + r() * 14 : 6 + r() * 12);
    }

    // Approach the goals.
    const standing = this.standAt >= 0;
    const standGoal = standing && this.standEnd >= 0 ? 1 : 0;
    const crossGoal = standing || this.cur.stand > 0.03 ? 0 : this.crossGoal; // not while getting up or sitting down
    const k = (rate: number) => 1 - Math.exp(-dt * rate);
    const c = this.cur, g = this.goal;
    // Hands on the knees don't fit crossed legs: they go to the lap instead.
    const crossed = Math.min(1, Math.abs(c.cross) * 1.5);
    const kneesGoal = g.knees * (1 - crossed), lapGoal = g.lap + g.knees * crossed;
    c.lean += (g.lean - c.lean) * k(1.8);
    c.slide += (g.slide - c.slide) * k(1.8);
    c.table += (g.table - c.table) * k(2.2);
    c.knees += (kneesGoal - c.knees) * k(2.2);
    c.lap += (lapGoal - c.lap) * k(2.2);
    const sum = c.table + c.knees + c.lap || 1;
    c.table /= sum; c.knees /= sum; c.lap /= sum;
    c.cross += (crossGoal - c.cross) * k(1.6);
    if (Math.abs(c.cross) < 1e-3) c.cross = 0;
    c.stand += (standGoal - c.stand) * k(standGoal > c.stand ? 1.7 : 1.4);
    const sinceUp = this.standEnd >= 0 ? t - (this.standEnd - STAND_HOLD_S) : -1;
    const cheerGoal = sinceUp > 0.9 && sinceUp < 2.8 ? 1 : 0;
    c.cheer += (cheerGoal - c.cheer) * k(4);
    return c;
  }

  private pickPose(folded: boolean): Goal {
    const options: [Goal, number][] = [[FORWARD, 2], [UPRIGHT, 1.5], [KNEES, 2], [BACK, folded ? 4 : 2]];
    const total = options.reduce((s, [, w]) => s + w, 0);
    let x = this.rand() * total;
    for (const [goal, w] of options) if ((x -= w) < 0) return goal === this.goal ? this.pickPose(folded) : goal;
    return FORWARD;
  }
}

/** Per-seat motion shared between a seated character and its chair (written by the character). */
export interface SeatMotion {
  /** How far the chair has been pushed back (metres). */
  chairBack: number;
}
