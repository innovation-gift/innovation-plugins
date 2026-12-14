import type { CardId, Ctx, Seat } from "@innovation/engine";
import {
  COLORS,
  CORE_ICONS,
  effectHandlerName,
  effectsOf,
  hasDogmaEffects,
  isCardImplemented,
  isDogmaEffectKind,
  SPLAY_VISIBLE,
  subGameStateOf,
  Z,
  type BaseRulesConfig,
  type Splay,
  type SubGameState,
  type TurnState,
} from "@innovation/card-sdk";
import cardsFile from "../cards.json";
import type { ExportedCard, ExportedCards } from "../scripts/export-cards.js";

/** Card structure as exported from the catalog (no printed text). */
export type BaseCard = ExportedCard;

export const CARD_DATA = cardsFile as unknown as ExportedCards;

export { COLORS, CORE_ICONS, SPLAY_VISIBLE };

export type BaseConfig = BaseRulesConfig;
export {
  effectHandlerName,
  effectsOf,
  hasDogmaEffects,
  isDogmaEffectKind,
  subGameStateOf,
  Z,
  type Splay,
  type SubGameState,
  type TurnState,
};

export function cardOf(ctx: Ctx, id: CardId): BaseCard {
  return ctx.card(id) as unknown as BaseCard;
}

export function cfg(ctx: Ctx): BaseConfig {
  return ctx.config<BaseConfig>();
}

export function turnOf(ctx: Ctx): TurnState {
  return ctx.store<TurnState>("turn");
}

export function handOf(ctx: Ctx, seat: Seat): CardId[] {
  return ctx.pile(Z.hand(seat)).cards;
}

export function scorePileOf(ctx: Ctx, seat: Seat): CardId[] {
  return ctx.pile(Z.score(seat)).cards;
}

export function boardPile(ctx: Ctx, seat: Seat, color: string): { cards: CardId[]; splay: Splay } {
  const pile = ctx.pile(Z.board(seat, color));
  return { cards: pile.cards, splay: pile.attrs.splay as Splay };
}

export function topCards(ctx: Ctx, seat: Seat): Array<{ color: string; card: CardId }> {
  const out: Array<{ color: string; card: CardId }> = [];
  for (const color of COLORS) {
    const cards = boardPile(ctx, seat, color).cards;
    const top = cards[cards.length - 1];
    if (top !== undefined) out.push({ color, card: top });
  }
  return out;
}

export function topCard(ctx: Ctx, seat: Seat, color: string): CardId | null {
  const cards = boardPile(ctx, seat, color).cards;
  return cards[cards.length - 1] ?? null;
}

export function highestTop(ctx: Ctx, seat: Seat): number {
  let highest = 0;
  for (const { card } of topCards(ctx, seat)) {
    highest = Math.max(highest, cardOf(ctx, card).value);
  }
  return highest;
}

/**
 * Icons visible in one board pile: every slot of the top card, and for covered
 * cards the slots the splay leaves visible. Hex slots are not icons.
 */
function pileIcons(ctx: Ctx, seat: Seat, color: string, counts: Record<string, number>): void {
  const { cards, splay } = boardPile(ctx, seat, color);
  cards.forEach((id, index) => {
    const card = cardOf(ctx, id);
    const isTop = index === cards.length - 1;
    const slots = isTop
      ? Object.keys(card.slots)
      : (SPLAY_VISIBLE[splay] ?? []).filter((slot) => slot in card.slots);
    for (const slot of slots) {
      const icon = card.slots[slot];
      if (icon === null || icon === undefined || icon === "hex") continue;
      counts[icon] = (counts[icon] ?? 0) + 1;
    }
  });
}

/** Icons visible on a seat's whole board. */
export function visibleIcons(ctx: Ctx, seat: Seat): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const color of COLORS) pileIcons(ctx, seat, color, counts);
  return counts;
}

/** Colours whose pile shows at least one `icon`, in colour order. */
export function colorsWithIcon(ctx: Ctx, seat: Seat, icon: string): string[] {
  return COLORS.filter((color) => {
    const counts: Record<string, number> = {};
    pileIcons(ctx, seat, color, counts);
    return (counts[icon] ?? 0) > 0;
  });
}

export function iconCount(ctx: Ctx, seat: Seat, icon: string): number {
  return visibleIcons(ctx, seat)[icon] ?? 0;
}

export function scoreTotal(ctx: Ctx, seat: Seat): number {
  // Score piles are face-down, so cards contribute their deck age (e.g. A077 = 8).
  return scorePileOf(ctx, seat).reduce((sum, id) => sum + cardOf(ctx, id).age, 0);
}

export function eliminatedSeats(ctx: Ctx): Seat[] {
  return ctx.store<Seat[]>("eliminated");
}

export function isEliminated(ctx: Ctx, seat: Seat): boolean {
  return eliminatedSeats(ctx).includes(seat);
}

/** Seats still in the game, in seat order. */
export function activeSeats(ctx: Ctx): Seat[] {
  const out = eliminatedSeats(ctx);
  return ctx.seats().filter((seat) => !out.includes(seat));
}

/**
 * In 4+ active-player games, seats that are neither equal nor immediate
 * neighbors in circular active-seat order are "distant" (Parley applies).
 */
export function isDistant(ctx: Ctx, a: Seat, b: Seat): boolean {
  if (a === b) return false;
  const active = activeSeats(ctx);
  if (active.length < 4) return false;
  const ia = active.indexOf(a);
  const ib = active.indexOf(b);
  if (ia === -1 || ib === -1) return false;
  const diff = Math.abs(ia - ib);
  return Math.min(diff, active.length - diff) > 1;
}

/** Seats after `seat` in turn order, skipping eliminated seats. */
export function opponentsInTurnOrder(ctx: Ctx, seat: Seat): Seat[] {
  const seats = ctx.seats();
  const start = seats.indexOf(seat);
  const out: Seat[] = [];
  for (let offset = 1; offset < seats.length; offset++) {
    const other = seats[(start + offset) % seats.length]!;
    if (!isEliminated(ctx, other)) out.push(other);
  }
  return out;
}

/** Seats clockwise starting left of the active seat, active seat last (eliminated seats included). */
export function seatsFromLeftOfActive(ctx: Ctx): Seat[] {
  const seats = ctx.seats();
  const active = turnOf(ctx).active;
  const out: Seat[] = [];
  for (let offset = 1; offset <= seats.length; offset++) {
    out.push(seats[(active + offset) % seats.length]!);
  }
  return out;
}

/** Ages of a seat's claimed standard achievements, one entry per achievement. */
export function standardAchievementAges(ctx: Ctx, seat: Seat): number[] {
  const ages: number[] = [];
  for (let age = 0; age <= cfg(ctx).ages.max; age++) {
    const count = ctx.pile(Z.achievements(seat, age)).cards.length;
    for (let i = 0; i < count; i++) ages.push(age);
  }
  return ages;
}

export function specialsOf(ctx: Ctx, seat: Seat): string[] {
  return ctx.store<string[]>("specials", seat);
}

export function achievementCount(ctx: Ctx, seat: Seat): number {
  return standardAchievementAges(ctx, seat).length + specialsOf(ctx, seat).length;
}

export function canSplay(ctx: Ctx, seat: Seat, color: string, direction: Splay): boolean {
  const { cards, splay } = boardPile(ctx, seat, color);
  if (direction === "none") return splay !== "none";
  return cards.length >= 2 && splay !== direction;
}

export function requiredScore(ctx: Ctx, seat: Seat, age: number): number {
  const sameAge = standardAchievementAges(ctx, seat).filter((a) => a === age).length;
  return age * cfg(ctx).achievements.costMultiplier * (1 + sameAge);
}

export function isImplemented(ctx: Ctx, id: CardId): boolean {
  return isCardImplemented(ctx, id);
}
