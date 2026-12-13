import {
  type BaseRulesConfig,
  type CardData,
  type TurnState,
} from "@innovation/card-sdk";
import type { CardId, Ctx, PileRef, Seat } from "@innovation/engine";
import rawCards from "../cards.json";

export interface ArtifactsConfig {
  museums: {
    initialCount: number;
  };
  display: {
    iconsCount: boolean;
  };
  martian: {
    maxDepth: number;
  };
  achievementTargetDelta: number;
}

export const ARTIFACTS_CARD_DATA = rawCards as {
  source: { schemaVersion: string; sourceCommit: string };
  colors: string[];
  slots: string[];
  coreIcons: string[];
  splayVisibleSlots: Record<string, string[]>;
  cards: CardData[];
};

/** Pile addresses for zones owned by `@innovation/artifacts`. */
export const AZ = {
  deck: (age: number): PileRef => ({ zone: "artifactsDeck", key: String(age) }),
  display: (seat: Seat): PileRef => ({ zone: "display", seat }),
  museum: (seat: Seat): PileRef => ({ zone: "museum", seat }),
  martianStashPublic: (seat: Seat, key: string): PileRef => ({ zone: "martianStashPublic", seat, key }),
  martianStashOwner: (seat: Seat, key: string): PileRef => ({ zone: "martianStashOwner", seat, key }),
  martianStashHidden: (seat: Seat, key: string): PileRef => ({ zone: "martianStashHidden", seat, key }),
};

export function artifactsCfg(ctx: Ctx): ArtifactsConfig {
  return ctx.config<ArtifactsConfig>();
}

export function baseCfg(ctx: Ctx): BaseRulesConfig {
  return ctx.query<BaseRulesConfig>("base.config", {});
}

export function isEliminated(ctx: Ctx, seat: Seat): boolean {
  return ctx.store<Seat[]>("eliminated").includes(seat);
}

export function activeSeats(ctx: Ctx): Seat[] {
  const out = new Set(ctx.store<Seat[]>("eliminated"));
  return ctx.seats().filter((seat) => !out.has(seat));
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

export function displayOf(ctx: Ctx, seat: Seat): CardId[] {
  return ctx.pile(AZ.display(seat)).cards;
}

export function museumOf(ctx: Ctx, seat: Seat): CardId[] {
  return ctx.pile(AZ.museum(seat)).cards;
}

export function museumCount(ctx: Ctx, seat: Seat): number {
  return museumOf(ctx, seat).length;
}

export function claimedMuseums(ctx: Ctx, seat: Seat): string[] {
  return ctx.store<string[]>("claimedMuseums", seat);
}

/** First slot containing a `"hex"` icon on `card`, or `null` if none. */
export function hexSlot(card: CardData): string | null {
  for (const [slot, icon] of Object.entries(card.slots)) {
    if (icon === "hex") return slot;
  }
  return null;
}

/** Whether two cards share a `"hex"` icon in the exact same slot. */
export function sameHexSlot(a: CardData, b: CardData): boolean {
  for (const [slot, icon] of Object.entries(a.slots)) {
    if (icon === "hex" && b.slots[slot] === "hex") return true;
  }
  return false;
}

/** Whether `seat` must resolve a mandatory Showcase before taking normal turn actions. */
export function isShowcasePending(ctx: Ctx, seat: Seat): boolean {
  if (isEliminated(ctx, seat)) return false;
  const turn = ctx.store<TurnState>("turn");
  if (turn.phase !== "playing" || ctx.seats()[turn.active] !== seat) return false;
  if (ctx.store<number>("actionsTakenThisTurn") !== 0) return false;
  if (ctx.store<boolean>("showcaseDoneThisTurn")) return false;
  return displayOf(ctx, seat).length > 0;
}
