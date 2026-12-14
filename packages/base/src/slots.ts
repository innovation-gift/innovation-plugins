import type { CardId, Ctx, Json, PileRef, Seat } from "@innovation/engine";
import {
  achievementCount,
  activeSeats,
  cardOf,
  cfg,
  COLORS,
  handOf,
  hasDogmaEffects,
  highestTop,
  iconCount,
  isDistant,
  isEliminated,
  isImplemented,
  requiredScore,
  scoreTotal,
  topCard,
  Z,
  type BaseConfig,
} from "./model.js";

export interface DogmaFrame {
  scope: number;
  card: CardId;
  ordinal: number;
  actor: Seat;
  activator: Seat;
  demand: boolean;
  sharing: boolean;
  /** True only for a frame re-queued via `resumeAfter` after a child execution. */
  resumed?: boolean;
  /** True only for extra repeat copies spliced by `beforeExecuteEffect.extraRepeats`. */
  repeatCopy?: boolean;
}

export type AchieveEligibility =
  | { ok: true; required: number }
  | { ok: false; code: string; params?: Record<string, Json> };

export type DogmaEligibility =
  | { ok: true; card: CardId; parley?: boolean }
  | { ok: false; code: string; params?: Record<string, Json> };

export const queryHandlers = {
  qConfig(ctx: Ctx): BaseConfig {
    return cfg(ctx);
  },

  qDeckForCard(_ctx: Ctx, input: { set: string; age: number }): PileRef {
    return Z.deck(input.age);
  },

  qDecksForAge(_ctx: Ctx, input: { age: number; set?: string }): PileRef[] {
    if (input.age < 1) return [];
    if (input.set !== undefined && input.set !== "base") return [];
    return [Z.deck(input.age)];
  },

  qIconCount(ctx: Ctx, input: { seat: Seat; icon: string }): number {
    return iconCount(ctx, input.seat, input.icon);
  },

  qScoreTotal(ctx: Ctx, input: { seat: Seat }): number {
    return scoreTotal(ctx, input.seat);
  },

  qAchievementCount(ctx: Ctx, input: { seat: Seat }): number {
    return achievementCount(ctx, input.seat);
  },

  qAchieveCost(ctx: Ctx, input: { seat: Seat; age: number }): number {
    return requiredScore(ctx, input.seat, input.age);
  },

  qAchieveMaxAge(ctx: Ctx, input: { seat: Seat }): number {
    return highestTop(ctx, input.seat);
  },

  qAchievementTarget(ctx: Ctx, input?: { seat?: Seat; playerCount?: number } | null): number {
    const count = input?.playerCount ?? ctx.seats().length;
    return cfg(ctx).achievements.targetByPlayerCount[String(count)] ?? 0;
  },

  qDrawAge(ctx: Ctx, input: { seat: Seat }): number {
    return Math.max(1, highestTop(ctx, input.seat));
  },

  qEffectiveHand(ctx: Ctx, input: { seat: Seat }): CardId[] {
    return handOf(ctx, input.seat);
  },

  qSpecialAchievementDelta(_ctx: Ctx, _input: { seat: Seat }): number {
    return 0;
  },

  qBookkeepingChanges(_ctx: Ctx): number {
    return 0;
  },

  qIsDistant(ctx: Ctx, input: { a: Seat; b: Seat }): boolean {
    return isDistant(ctx, input.a, input.b);
  },
};

export const slotHandlers = {
  slotSetupDeal(ctx: Ctx, input: { seats: Seat[]; startingHandSize: number }): void {
    for (const seat of input.seats) {
      ctx.op("deal", { seat, count: input.startingHandSize });
    }
  },

  slotSetupAchievements(ctx: Ctx): void {
    ctx.op("setAsideAchievements");
  },

  slotTurnActionBudget(
    ctx: Ctx,
    input: { seat: Seat; index: number; turnsStarted: number; turnNumber: number },
  ): number {
    const config = cfg(ctx);
    const rule = config.turn.firstTurnActionRule;
    const shortSeats =
      rule === "two_actions" ? 0 : rule === "always_one" ? 1 : ctx.seats().length >= 4 ? 2 : 1;
    return input.turnsStarted <= shortSeats ? 1 : config.turn.actionsPerTurn;
  },

  slotDrawSelectDeck(
    ctx: Ctx,
    input: { seat: Seat; age: number; purpose: string; set?: string },
  ): { deck: PileRef; age: number } | null {
    const maxAge = cfg(ctx).ages.max;
    for (let a = Math.max(0, input.age); a <= maxAge; a++) {
      if (input.set !== undefined) {
        const decks = ctx.query<PileRef[]>("base.decksForAge", { age: a, set: input.set });
        for (const deck of decks) {
          if (ctx.pile(deck).cards.length > 0) return { deck, age: a };
        }
      } else if (a === 0) {
        const decks = ctx.query<PileRef[]>("base.decksForAge", { age: 0 });
        for (const deck of decks) {
          if (ctx.pile(deck).cards.length > 0) return { deck, age: 0 };
        }
      } else {
        const deck = Z.deck(a);
        if (ctx.pile(deck).cards.length > 0) return { deck, age: a };
      }
    }
    return null;
  },

  slotDrawOnEmptyDeck(ctx: Ctx, input: { seat: Seat; age: number }): boolean {
    const outcome = ctx.slot<{ winners: Seat[]; reason: string }>("victory.deckExhaustion", input);
    return ctx.op<boolean>("endGame", outcome);
  },

  slotAchieveEligibility(ctx: Ctx, input: { seat: Seat; age: number }): AchieveEligibility {
    const { seat, age } = input;
    if (!Number.isSafeInteger(age) || age < 1) return { ok: false, code: "INVALID_AGE" };
    if (ctx.pile(Z.pool(age)).cards.length === 0) {
      return { ok: false, code: "ACHIEVEMENT_NOT_AVAILABLE", params: { age } };
    }
    if (ctx.query<number>("base.achieveMaxAge", { seat }) < age) {
      return { ok: false, code: "TOP_CARD_TOO_LOW", params: { age } };
    }
    const required = ctx.slot<number>("achieve.cost", { seat, age });
    if (ctx.query<number>("base.scoreTotal", { seat }) < required) {
      return { ok: false, code: "SCORE_TOO_LOW", params: { age, required } };
    }
    return { ok: true, required };
  },

  slotAchieveCost(ctx: Ctx, input: { seat: Seat; age: number }): number {
    return ctx.query<number>("base.achieveCost", input);
  },

  slotDogmaEligibility(ctx: Ctx, input: { seat: Seat; color: string; boardOwner?: Seat }): DogmaEligibility {
    const owner = input.boardOwner ?? input.seat;
    if (typeof owner !== "string" || !ctx.seats().includes(owner) || isEliminated(ctx, owner)) {
      return { ok: false, code: "INVALID_BOARD_OWNER" };
    }
    if (typeof input.color !== "string" || !COLORS.includes(input.color)) {
      return { ok: false, code: "INVALID_COLOR" };
    }
    let parley = false;
    if (owner !== input.seat) {
      if (!isDistant(ctx, input.seat, owner)) {
        return { ok: false, code: "INVALID_BOARD_OWNER" };
      }
      if (ctx.query<CardId[]>("base.effectiveHand", { seat: input.seat }).length === 0) {
        return { ok: false, code: "PARLEY_EMPTY_HAND" };
      }
      parley = true;
    }
    const top = topCard(ctx, owner, input.color);
    if (top === null) return { ok: false, code: "NO_TOP_CARD", params: { color: input.color } };
    if (!hasDogmaEffects(cardOf(ctx, top))) {
      return { ok: false, code: "NO_DOGMA_EFFECTS", params: { card: top } };
    }
    if (!isImplemented(ctx, top)) return { ok: false, code: "UNIMPLEMENTED_CARD", params: { card: top } };
    return parley ? { ok: true, card: top, parley: true } : { ok: true, card: top };
  },

  slotDogmaShareBonus(ctx: Ctx, input: { seat: Seat; anyOpponentShared: boolean; aborted: boolean }): void {
    if (!input.aborted && input.anyOpponentShared && cfg(ctx).dogma.shareBonusDraw && !isEliminated(ctx, input.seat)) {
      ctx.op("draw", {
        seat: input.seat,
        age: ctx.query<number>("base.drawAge", { seat: input.seat }),
        purpose: "share",
      });
    }
  },

  slotVictoryAchievementTarget(ctx: Ctx, input?: { seat?: Seat; playerCount?: number } | null): number {
    return ctx.query<number>("base.achievementTarget", input ?? { playerCount: ctx.seats().length });
  },

  slotVictoryDeckExhaustion(ctx: Ctx): { winners: Seat[]; reason: string } {
    const rule = cfg(ctx).victory.deckExhaustion;
    const active = activeSeats(ctx);
    const metrics = (active.length > 0 ? active : ctx.seats()).map((seat) => ({
      seat,
      score: ctx.query<number>("base.scoreTotal", { seat }),
      achievements: ctx.query<number>("base.achievementCount", { seat }),
    }));
    const primary = rule === "highest_score" ? "score" : "achievements";
    const secondary = primary === "score" ? "achievements" : "score";
    let bestPrimary = -Infinity;
    let bestSecondary = -Infinity;
    let winners: Seat[] = [];
    for (const m of metrics) {
      if (m[primary] > bestPrimary || (m[primary] === bestPrimary && m[secondary] > bestSecondary)) {
        bestPrimary = m[primary];
        bestSecondary = m[secondary];
        winners = [m.seat];
      } else if (m[primary] === bestPrimary && m[secondary] === bestSecondary) {
        winners.push(m.seat);
      }
    }
    return { winners, reason: "deck_exhaustion" };
  },
};
