/**
 * One comparable projection of a seat's view of a kernel match running the
 * base plugin: what the seat sees, as plain data, plus its legal-action list
 * as strings.
 *
 * This is the kernel half of the phase-0/1 parity projection. Until the legacy
 * engine was deleted (tag `legacy-final`), `parity/projection.ts` projected the
 * legacy view into the same shape and the differential harness required the
 * two to be equal after every command; the golden replays hash this
 * projection, so they check exactly what was proven equal to legacy.
 */
import type { MatchView, PileView } from "@innovation/engine";

export interface BoardPileProjection {
  cards: string[];
  splay: string;
}

export interface PendingProjection {
  chooser: string;
  own: boolean;
  min?: number;
  max?: number;
  ordered?: boolean;
  options?: string[];
}

export interface Projection {
  phase: string;
  activePlayer: string | null;
  actionsRemaining: number;
  hand: string[];
  score: string[];
  boards: Record<string, Record<string, BoardPileProjection>>;
  handCounts: Record<string, number>;
  scoreCounts: Record<string, number>;
  standardAchievementAges: Record<string, number[]>;
  specialAchievements: Record<string, string[]>;
  meldCommitted: Record<string, boolean>;
  availableStandardAges: number[];
  availableSpecials: string[];
  supply: Record<string, number>;
  /** Junked cards per age. The junk is face down: ages are all anyone sees. */
  junk: Record<string, number>;
  junkedSpecials: string[];
  eliminated: string[];
  pending: PendingProjection | null;
  winners: string[];
  /**
   * What this seat can see that the legacy view hides: card ids outside every
   * board and its own hand and score pile, other seats' owner-only store
   * entries, any store entry not yet classified as legacy-public or
   * legacy-owner-only (`store:<id>:unclassified`, fail-closed), and any field of
   * another seat's pending choice beyond chooser, prompt and index
   * (`pending:<field>`). Anything here is a leak the count-only fields above
   * would not catch.
   */
  hiddenVisible: string[];
}

export function option(id: string, enabled: boolean): string {
  return enabled ? id : `${id}(disabled)`;
}

interface TurnStore {
  phase: string;
  active: number;
  actionsRemaining: number;
}

export function projectKernel(view: MatchView, colors: readonly string[], maxAge: number): Projection {
  const viewer = view.viewer!;
  const piles = (zone: string, seat?: string): PileView[] =>
    view.piles.filter((p) => p.zone === zone && (seat === undefined || p.seat === seat));
  const pile = (zone: string, seat?: string, key?: string): PileView | undefined =>
    piles(zone, seat).find((p) => p.key === key);

  const turn = view.store.turn as unknown as TurnStore;
  const phase = view.status.finished ? "finished" : turn.phase === "setup" ? "setup_meld" : "playing";

  const boards: Projection["boards"] = {};
  const handCounts: Record<string, number> = {};
  const scoreCounts: Record<string, number> = {};
  const standard: Record<string, number[]> = {};
  const specials: Record<string, string[]> = {};
  const committed: Record<string, boolean> = {};
  const specialStore = view.store.specials as Record<string, string[]>;
  const committedStore = view.store.meldCommitted as Record<string, boolean>;
  for (const seat of view.seats) {
    boards[seat] = Object.fromEntries(
      colors.map((color) => {
        const p = pile("board", seat, color);
        return [color, { cards: p?.cards ?? [], splay: String(p?.attrs.splay ?? "none") }];
      }),
    );
    handCounts[seat] = pile("hand", seat)?.count ?? 0;
    scoreCounts[seat] = pile("score", seat)?.count ?? 0;
    const ages: number[] = [];
    for (let age = 1; age <= maxAge; age++) {
      const n = pile("achievements", seat, String(age))?.count ?? 0;
      for (let i = 0; i < n; i++) ages.push(age);
    }
    standard[seat] = ages;
    specials[seat] = [...(specialStore[seat] ?? [])];
    committed[seat] = committedStore[seat] ?? false;
  }

  const supply: Record<string, number> = {};
  for (const p of piles("deck")) supply[p.key!] = p.count ?? 0;
  const junk: Record<string, number> = {};
  for (const p of piles("junk")) if ((p.count ?? 0) > 0) junk[p.key!] = p.count!;
  const availableStandardAges = piles("achievementPool")
    .filter((p) => (p.count ?? 0) > 0)
    .map((p) => Number(p.key))
    .sort((a, b) => a - b);

  let pending: PendingProjection | null = null;
  if (view.pending) {
    if (view.pending.own) {
      pending = {
        chooser: view.pending.seat,
        own: true,
        min: view.pending.min,
        max: view.pending.max,
        ordered: view.pending.ordered,
        options: view.pending.options.map((o) => option(o.id, o.enabled)),
      };
    } else {
      pending = { chooser: view.pending.seat, own: false };
    }
  }

  return {
    phase,
    activePlayer: phase === "playing" ? view.seats[turn.active]! : null,
    actionsRemaining: phase === "playing" ? turn.actionsRemaining : 0,
    hand: pile("hand", viewer)?.cards ?? [],
    score: pile("score", viewer)?.cards ?? [],
    boards,
    handCounts,
    scoreCounts,
    standardAchievementAges: standard,
    specialAchievements: specials,
    meldCommitted: committed,
    availableStandardAges,
    availableSpecials: [...((view.store.specialPool as string[]) ?? [])],
    supply,
    junk,
    junkedSpecials: [...((view.store.junkedSpecials as string[]) ?? [])],
    eliminated: [...((view.store.eliminated as string[]) ?? [])],
    pending,
    winners: [...view.status.winners],
    hiddenVisible: hiddenVisible(view, viewer),
  };
}

// The oracle was the legacy view, not the kernel's own declarations: these
// lists say what legacy shows, so a wrong declaration in the base manifest is
// caught. Fail-closed: a store entry missing from both lists is flagged until
// someone classifies it here.

/** Store entries whose legacy counterpart every seat sees. */
const PUBLIC_STORE = new Set([
  "turn",
  "target",
  "specialPool",
  "specials",
  "meldCommitted",
  "junkedSpecials",
  "eliminated",
]);
/** Per-seat store entries whose legacy counterpart only the owning seat sees. */
const OWNER_STORE = new Set(["meldCommit"]);
/** Internal `visibility: "none"` store entries that must never appear in any view. */
const HIDDEN_STORE = new Set(["subGameState"]);
/** The only fields of a pending choice that legacy shows a seat that is not choosing. */
const NON_CHOOSER_PENDING_FIELDS = new Set(["own", "seat", "prompt", "index"]);

function hiddenVisible(view: MatchView, viewer: string): string[] {
  const out: string[] = [];
  for (const p of view.piles) {
    const allowed = p.zone === "board" || ((p.zone === "hand" || p.zone === "score") && p.seat === viewer);
    if (!allowed) for (const card of p.cards ?? []) out.push(`${p.zone}:${p.seat ?? ""}:${card}`);
  }
  for (const [id, value] of Object.entries(view.store)) {
    if (PUBLIC_STORE.has(id)) continue;
    if (OWNER_STORE.has(id)) {
      for (const seat of Object.keys((value ?? {}) as Record<string, unknown>)) {
        if (seat !== viewer) out.push(`store:${id}:${seat}`);
      }
      continue;
    }
    if (HIDDEN_STORE.has(id)) {
      out.push(`store:${id}:hidden`);
      continue;
    }
    out.push(`store:${id}:unclassified`);
  }
  if (view.pending && !view.pending.own) {
    for (const field of Object.keys(view.pending)) {
      if (!NON_CHOOSER_PENDING_FIELDS.has(field)) out.push(`pending:${field}`);
    }
  }
  return out;
}

type KernelLegal =
  | { type: "initial_meld"; card: string }
  | { type: "draw"; age: number }
  | { type: "meld"; card: string }
  | { type: "achieve"; age: number; required: number }
  | { type: "dogma"; color: string; card: string }
  | {
      type: "answer";
      choice: { min: number; max: number; ordered: boolean; options: Array<{ id: string; enabled: boolean }> };
    };

export function kernelLegal(actions: unknown[]): string[] {
  return (actions as KernelLegal[]).map((a) => {
    switch (a.type) {
      case "initial_meld":
        return `initial_meld:${a.card}`;
      case "draw":
        return `draw:${a.age}`;
      case "meld":
        return `meld:${a.card}`;
      case "achieve":
        return `achieve:${a.age}:${a.required}`;
      case "dogma":
        return `dogma:${a.color}:${a.card}`;
      case "answer":
        return `choice:${a.choice.min}:${a.choice.max}:${a.choice.ordered}:${a.choice.options
          .map((o) => option(o.id, o.enabled))
          .join(",")}`;
    }
  });
}
