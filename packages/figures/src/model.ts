import {
  cardOf,
  COLORS,
  countVisibleSlotIcon,
  Z,
  type BaseRulesConfig,
  type CardData,
  type Splay,
  type TurnState,
} from "@innovation/card-sdk";
import type { CardId, Ctx, PileRef, Seat } from "@innovation/engine";
import rawCards from "../cards.json";

export interface FiguresConfig {
  achievementTargetDelta: number;
  includeAge0: boolean;
  dogma: {
    modifiers: {
      exclusive: boolean;
    };
  };
  auspice: {
    mode: "replace_with_person" | "add_person";
  };
}

export type DecreeId =
  | "figures-war"
  | "figures-trade"
  | "figures-expansion"
  | "figures-rivalry"
  | "figures-advancement";

export const DECREE_IDS: readonly DecreeId[] = [
  "figures-war",
  "figures-trade",
  "figures-expansion",
  "figures-rivalry",
  "figures-advancement",
];

export const DECREE_COLOR: Readonly<Record<DecreeId, string>> = {
  "figures-war": "red",
  "figures-trade": "green",
  "figures-expansion": "yellow",
  "figures-rivalry": "purple",
  "figures-advancement": "blue",
};

export const COLOR_TO_DECREE: Readonly<Record<string, DecreeId>> = {
  red: "figures-war",
  green: "figures-trade",
  yellow: "figures-expansion",
  purple: "figures-rivalry",
  blue: "figures-advancement",
};

export const SIX_STANDARD_ICONS: readonly string[] = ["castle", "crown", "leaf", "bulb", "factory", "clock"];

export type DecreeState = Record<DecreeId, Seat | null>;

export interface KarmaGuardState {
  depth: number;
  writes: number;
}

export interface DogmaContextEntry {
  card: CardId;
  featured: string | null;
}

export interface DogmaContextState {
  stack: DogmaContextEntry[];
  writes: number;
}

export interface F106PendingDrawEntry {
  seat: Seat;
  card: CardId;
  ordinal: number;
}

export interface F106PendingDrawsState {
  stack: F106PendingDrawEntry[];
  writes: number;
}

export interface FiguresSubGameFrame {
  decrees: DecreeState;
  actionsStartedThisTurn: number;
  actionsCompletedThisTurn: number;
  tuckedThisTurn: Record<Seat, number>;
  scoredThisTurn: Record<Seat, number>;
  karmaDepth: number;
  dogmaContextStack: DogmaContextEntry[];
  f106PendingDraws: F106PendingDrawEntry[];
}

export const FIGURES_CARD_DATA = rawCards as {
  source: { schemaVersion: string; sourceCommit: string };
  colors: string[];
  slots: string[];
  coreIcons: string[];
  splayVisibleSlots: Record<string, string[]>;
  cards: CardData[];
};

export const ALL_FIGURE_IDS: readonly CardId[] = FIGURES_CARD_DATA.cards
  .filter((c) => c.id.startsWith("F"))
  .map((c) => c.id);

/** Pile addresses owned by `@innovation/figures`. */
export const FZ = {
  deck: (age: number): PileRef => ({ zone: "figuresDeck", key: String(age) }),
};

export function figuresCfg(ctx: Ctx): FiguresConfig {
  return ctx.config<FiguresConfig>();
}

export function baseCfg(ctx: Ctx): BaseRulesConfig {
  return ctx.query<BaseRulesConfig>("base.config", {});
}

export function isEliminated(ctx: Ctx, seat: Seat): boolean {
  return ctx.store<Seat[]>("eliminated").includes(seat);
}

export function activeSeats(ctx: Ctx): Seat[] {
  const out = new Set(ctx.store<Seat[]>("eliminated"));
  return ctx.seats().filter((s) => !out.has(s));
}

export function activeSeatsFrom(ctx: Ctx, start: Seat): Seat[] {
  const seats = ctx.seats();
  const idx = seats.indexOf(start);
  if (idx === -1) return activeSeats(ctx);
  const out: Seat[] = [];
  for (let offset = 0; offset < seats.length; offset++) {
    const s = seats[(idx + offset) % seats.length]!;
    if (!isEliminated(ctx, s)) out.push(s);
  }
  return out;
}

export function opponentsInTurnOrder(ctx: Ctx, seat: Seat): Seat[] {
  const seats = ctx.seats();
  const idx = seats.indexOf(seat);
  const out: Seat[] = [];
  for (let offset = 1; offset < seats.length; offset++) {
    const other = seats[(idx + offset) % seats.length]!;
    if (!isEliminated(ctx, other)) out.push(other);
  }
  return out;
}

export function activeTurnSeat(ctx: Ctx): Seat | null {
  const turn = ctx.store<TurnState>("turn");
  if (turn.phase !== "playing") return null;
  const seat = ctx.seats()[turn.active] ?? null;
  return seat && !isEliminated(ctx, seat) ? seat : null;
}

export function currentDogmaContext(ctx: Ctx): DogmaContextEntry | null {
  const stack = ctx.store<DogmaContextState>("dogmaContext").stack;
  return stack.length > 0 ? stack[stack.length - 1]! : null;
}

export function isFigureCard(ctx: Ctx, id: CardId): boolean {
  const data = cardOf(ctx, id);
  return data.set === "figures" && data.age >= 1;
}

export function boardPile(ctx: Ctx, seat: Seat, color: string): { cards: CardId[]; splay: Splay } {
  const pile = ctx.pile(Z.board(seat, color));
  return { cards: pile.cards, splay: pile.attrs.splay as Splay };
}

export function topCardOf(ctx: Ctx, seat: Seat, color: string): CardId | null {
  const cards = ctx.pile(Z.board(seat, color)).cards;
  return cards[cards.length - 1] ?? null;
}

export function topCardsOf(ctx: Ctx, seat: Seat): Array<{ color: string; card: CardId }> {
  const out: Array<{ color: string; card: CardId }> = [];
  for (const color of COLORS) {
    const top = topCardOf(ctx, seat, color);
    if (top !== null) out.push({ color, card: top });
  }
  return out;
}

export function topFiguresOf(ctx: Ctx, seat: Seat): CardId[] {
  return topCardsOf(ctx, seat)
    .map((t) => t.card)
    .filter((id) => isFigureCard(ctx, id));
}

export function hasTopFigure(ctx: Ctx, seat: Seat, figureId: CardId): boolean {
  if (isEliminated(ctx, seat)) return false;
  const data = cardOf(ctx, figureId);
  return topCardOf(ctx, seat, data.color) === figureId;
}

export function highestTopOf(ctx: Ctx, seat: Seat): number {
  let highest = 0;
  for (const { card } of topCardsOf(ctx, seat)) {
    highest = Math.max(highest, cardOf(ctx, card).value);
  }
  return highest;
}

export function rawBoardIconCount(ctx: Ctx, seat: Seat, icon: string): number {
  let total = 0;
  for (const color of COLORS) total += countVisibleSlotIcon(ctx, seat, color, icon);
  return total;
}

export function canSplayPile(ctx: Ctx, seat: Seat, color: string, direction: Splay): boolean {
  const { cards, splay } = boardPile(ctx, seat, color);
  if (direction === "none") return splay !== "none";
  return cards.length >= 2 && splay !== direction;
}

/**
 * Single shared predicate for temporary F074 shared opponent hand access.
 * Used identically by `figures.sharedHandVisibility` and `figures.modEffectiveHand`.
 */
export function isF074Active(ctx: Ctx, viewer: Seat | null): boolean {
  if (viewer === null || ctx.finished()) return false;
  const turn = ctx.store<TurnState>("turn");
  if (turn.phase !== "playing") return false;
  if (ctx.seats()[turn.active] !== viewer) return false;
  if (isEliminated(ctx, viewer)) return false;
  if (ctx.store<number>("actionsCompletedThisTurn") !== 0) return false;
  return hasTopFigure(ctx, viewer, "F074");
}

/** Effective hand cards without calling `base.effectiveHand` (safe inside query modifiers). */
export function computeEffectiveHand(ctx: Ctx, seat: Seat): CardId[] {
  const own = [...ctx.pile(Z.hand(seat)).cards];
  if (!isF074Active(ctx, seat)) return own;
  for (const opp of opponentsInTurnOrder(ctx, seat)) {
    own.push(...ctx.pile(Z.hand(opp)).cards);
  }
  return own;
}

export function decreesOf(ctx: Ctx): DecreeState {
  return ctx.store<DecreeState>("decrees");
}

export function heldDecreesCount(ctx: Ctx, seat: Seat): number {
  const dec = decreesOf(ctx);
  let n = 0;
  for (const id of DECREE_IDS) if (dec[id] === seat) n++;
  return n;
}

export function canAuspice(ctx: Ctx, seat: Seat): boolean {
  return ctx.query<number>("base.iconCount", { seat, icon: "person" }) > 0;
}

export function hasFiguresDeckAtOrAbove(ctx: Ctx, minAge: number): boolean {
  const maxAge = baseCfg(ctx).ages.max;
  for (let a = Math.max(1, minAge); a <= maxAge; a++) {
    if (ctx.pile(FZ.deck(a)).cards.length > 0) return true;
  }
  return false;
}

export function achievableBoardColors(ctx: Ctx, seat: Seat): string[] {
  const hasF019 = hasTopFigure(ctx, seat, "F019");
  const hasF036 = hasTopFigure(ctx, seat, "F036");
  const hasF058 = hasTopFigure(ctx, seat, "F058");
  if (!hasF019 && !hasF036 && !hasF058) return [];
  const out: string[] = [];
  for (const color of COLORS) {
    const pile = boardPile(ctx, seat, color);
    const top = pile.cards[pile.cards.length - 1];
    if (top === undefined) continue;
    const card = cardOf(ctx, top);
    const slots = Object.values(card.slots);
    const ok =
      (hasF019 && pile.splay === "none") ||
      (hasF036 && slots.includes("castle")) ||
      (hasF058 && slots.includes("factory"));
    if (ok) out.push(color);
  }
  return out;
}

export function emptyDecreeState(): DecreeState {
  return {
    "figures-war": null,
    "figures-trade": null,
    "figures-expansion": null,
    "figures-rivalry": null,
    "figures-advancement": null,
  };
}
