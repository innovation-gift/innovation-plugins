import {
  cardOf,
  COLORS,
  countVisibleSlotIcon,
  visibleCardCount,
  Z,
  type BaseRulesConfig,
  type CardData,
} from "@innovation/card-sdk";
import type { Ctx, PileRef, Seat } from "@innovation/engine";
import rawCards from "../cards.json";

export interface CitiesConfig {
  endorse: {
    enabled: boolean;
    maxPerTurn: number;
  };
  achievements: {
    flagsAndFountainsCount: boolean;
    special: string[];
  };
  achievementTargetDelta: number;
}

export const CITIES_CARD_DATA = rawCards as {
  source: { schemaVersion: string; sourceCommit: string };
  colors: string[];
  slots: string[];
  coreIcons: string[];
  splayVisibleSlots: Record<string, string[]>;
  cards: CardData[];
};

/** Pile addresses for zones owned by `@innovation/cities`. */
export const CZ = {
  deck: (age: number): PileRef => ({ zone: "citiesDeck", key: String(age) }),
};

export function citiesCfg(ctx: Ctx): CitiesConfig {
  return ctx.config<CitiesConfig>();
}

export function baseCfg(ctx: Ctx): BaseRulesConfig {
  return ctx.query<BaseRulesConfig>("base.config", {});
}

export function isEliminated(ctx: Ctx, seat: Seat): boolean {
  return ctx.store<Seat[]>("eliminated").includes(seat);
}

export function opponentsInTurnOrder(ctx: Ctx, seat: Seat): Seat[] {
  const seats = ctx.seats();
  const idx = seats.indexOf(seat);
  const eliminated = new Set(ctx.store<Seat[]>("eliminated"));
  const out: Seat[] = [];
  for (let offset = 1; offset < seats.length; offset++) {
    const other = seats[(idx + offset) % seats.length]!;
    if (!eliminated.has(other)) out.push(other);
  }
  return out;
}

export function hasCityInHand(ctx: Ctx, seat: Seat): boolean {
  return ctx.pile(Z.hand(seat)).cards.some((id) => cardOf(ctx, id).set === "cities");
}

/**
 * Counts dynamic achievements contributed by visible `flag` and `fountain`
 * icons on `seat`'s board.
 *
 * - Each visible `fountain` (including covered `bottomCenter` under `up`/`aslant`)
 *   contributes +1.
 * - Each visible `flag` contributes +1 iff no active opponent has strictly more
 *   visible cards (`visibleCardCount`) of that color.
 */
export function flagFountainCounts(ctx: Ctx, seat: Seat): { flags: number; fountains: number; total: number } {
  const opponents = opponentsInTurnOrder(ctx, seat);
  let flags = 0;
  let fountains = 0;
  for (const color of COLORS) {
    fountains += countVisibleSlotIcon(ctx, seat, color, "fountain");
    const visibleFlags = countVisibleSlotIcon(ctx, seat, color, "flag");
    if (visibleFlags > 0) {
      const myVisible = visibleCardCount(ctx, seat, color);
      const outranked = opponents.some((opp) => visibleCardCount(ctx, opp, color) > myVisible);
      if (!outranked) flags += visibleFlags;
    }
  }
  return { flags, fountains, total: flags + fountains };
}
