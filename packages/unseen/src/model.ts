import { cardOf, COLORS, Z, type BaseRulesConfig, type CardData, type Splay } from "@innovation/card-sdk";
import type { CardId, Ctx, PileRef, Seat } from "@innovation/engine";
import cardsFile from "../cards.json";

export type UnseenDeckOrder = "unseen_first" | "base_first";
export type TeleprompterMode = "effect_ordinal";

export interface UnseenConfig {
  safe: {
    ownerCanSee: boolean;
    capacityBySplay: Record<Splay, number>;
  };
  /** Unverified against external 4th Ed. rulebook; config-driven default (1 Unseen + remainder Base). */
  setup: {
    dealUnseenAge1: number;
  };
  /** Unverified against external 4th Ed. rulebook; config-driven default when `input.set` is omitted. */
  draw: {
    deckOrder: UnseenDeckOrder;
  };
  /** Digital adaptation mode for U091 (executes the N-th non-demand effect per step). */
  teleprompter: {
    mode: TeleprompterMode;
  };
  achievements: {
    special: string[];
  };
  achievementTargetDelta: number;
}

export interface UnseenCardExport {
  source: { schemaVersion: string; sourceCommit: string };
  colors: string[];
  slots: string[];
  coreIcons: string[];
  splayVisibleSlots: Record<string, string[]>;
  cards: CardData[];
}

export const UNSEEN_CARD_DATA = cardsFile as unknown as UnseenCardExport;

/** Pile addresses declared by the `unseen` plugin. */
export const UZ = {
  deck: (age: number): PileRef => ({ zone: "unseenDeck", key: String(age) }),
  safe: (seat: Seat): PileRef => ({ zone: "safe", seat }),
};

const SPLAY_RANK: Readonly<Record<Splay, number>> = {
  none: 0,
  left: 1,
  right: 2,
  up: 3,
  aslant: 4,
};

export function unseenCfg(ctx: Ctx): UnseenConfig {
  return ctx.config<UnseenConfig>();
}

export function baseCfg(ctx: Ctx): BaseRulesConfig {
  return ctx.query<BaseRulesConfig>("base.config", {});
}

export function safeOf(ctx: Ctx, seat: Seat): CardId[] {
  return ctx.pile(UZ.safe(seat)).cards;
}

export function topCardsOf(ctx: Ctx, seat: Seat): CardId[] {
  const tops: CardId[] = [];
  for (const color of COLORS) {
    const cards = ctx.pile(Z.board(seat, color)).cards;
    const top = cards[cards.length - 1];
    if (top !== undefined) tops.push(top);
  }
  return tops;
}

export function highestTopOf(ctx: Ctx, seat: Seat): number {
  let highest = 0;
  for (const card of topCardsOf(ctx, seat)) {
    highest = Math.max(highest, cardOf(ctx, card).value);
  }
  return highest;
}

/** Highest splay direction currently present across `seat`'s board color piles. */
export function bestSplayOf(ctx: Ctx, seat: Seat): Splay {
  let best: Splay = "none";
  for (const color of COLORS) {
    const pile = ctx.pile(Z.board(seat, color));
    const splay = (pile.attrs.splay as Splay) ?? "none";
    if (SPLAY_RANK[splay] > SPLAY_RANK[best]) best = splay;
  }
  return best;
}

export function safeLimitOf(ctx: Ctx, seat: Seat): number {
  return unseenCfg(ctx).safe.capacityBySplay[bestSplayOf(ctx, seat)];
}
