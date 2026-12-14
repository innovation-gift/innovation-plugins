import { COLORS, Z, type BaseRulesConfig, type CardData, type Splay } from "@innovation/card-sdk";
import type { CardId, Ctx, PileRef, Seat } from "@innovation/engine";
import cardsFile from "../cards.json";

export type EchoesDeckOrder = "unique_highest" | "echoes_first" | "base_first";

export interface EchoesConfig {
  forecast: {
    capacityBySplay: Record<Splay, number>;
    promoteMandatory: boolean;
    /** [unverified] Whether executing a promoted card's dogma is optional or mandatory across 4th Ed. printings. */
    foreseenDogmaOptional: boolean;
  };
  setup: {
    dealEchoesAge1: number;
  };
  draw: {
    deckOrder: EchoesDeckOrder;
  };
  achievements: {
    special: string[];
  };
  achievementTargetDelta: number;
}

export interface EchoesCardExport {
  source: { schemaVersion: string; sourceCommit: string };
  colors: string[];
  slots: string[];
  coreIcons: string[];
  splayVisibleSlots: Record<string, string[]>;
  cards: CardData[];
}

export const ECHOES_CARD_DATA = cardsFile as unknown as EchoesCardExport;

/** Pile addresses declared by the `echoes` plugin. */
export const EZ = {
  deck: (age: number): PileRef => ({ zone: "echoesDeck", key: String(age) }),
  forecast: (seat: Seat): PileRef => ({ zone: "forecast", seat }),
};

const SPLAY_RANK: Readonly<Record<Splay, number>> = {
  none: 0,
  left: 1,
  right: 2,
  up: 3,
  aslant: 4,
};

export function echoesCfg(ctx: Ctx): EchoesConfig {
  return ctx.config<EchoesConfig>();
}

export function baseCfg(ctx: Ctx): BaseRulesConfig {
  return ctx.query<BaseRulesConfig>("base.config", {});
}

export function forecastOf(ctx: Ctx, seat: Seat): CardId[] {
  return ctx.pile(EZ.forecast(seat)).cards;
}

export function bestSplayOf(ctx: Ctx, seat: Seat): Splay {
  let best: Splay = "none";
  for (const color of COLORS) {
    const splay = ctx.pile(Z.board(seat, color)).attrs.splay as Splay;
    if (SPLAY_RANK[splay] > SPLAY_RANK[best]) best = splay;
  }
  return best;
}

export function forecastLimitOf(ctx: Ctx, seat: Seat): number {
  return echoesCfg(ctx).forecast.capacityBySplay[bestSplayOf(ctx, seat)];
}
