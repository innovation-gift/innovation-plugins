import type { CardId, Ctx, Seat } from "@innovation/engine";
import {
  executeDogma,
  executeStandaloneCardEffect,
  executeStandaloneSelfExecute,
  executeStandaloneSuperExecute,
  payParleyDogmaCost,
} from "./actions.js";
import {
  activeSeats,
  boardPile,
  cardOf,
  cfg,
  COLORS,
  effectHandlerName,
  effectsOf,
  eliminatedSeats,
  hasDogmaEffects,
  isDogmaEffectKind,
  isEliminated,
  isImplemented,
  seatsFromLeftOfActive,
  subGameStateOf,
  topCards,
  turnOf,
} from "./model.js";

const SIX_ICONS = ["castle", "crown", "leaf", "bulb", "factory", "clock"] as const;

/** Rejects a turn action unless it is this seat's turn with an action left. */
export function assertTurnAction(ctx: Ctx, seat: Seat): void {
  const turn = turnOf(ctx);
  if (turn.phase !== "playing") ctx.reject("INVALID_PHASE", { phase: turn.phase });
  // Legacy refuses an eliminated seat with NOT_YOUR_TURN too.
  if (isEliminated(ctx, seat)) ctx.reject("NOT_YOUR_TURN", { eliminated: true });
  const active = ctx.seats()[turn.active];
  if (active !== seat) ctx.reject("NOT_YOUR_TURN", { active: active ?? null });
  if (turn.actionsRemaining <= 0) ctx.reject("NO_ACTIONS_REMAINING");
}

/** Special achievement conditions of the base set, as the legacy engine checks them. */
export function qualifiesForSpecial(ctx: Ctx, seat: Seat, id: string): boolean {
  const delta = ctx.query<number>("base.specialAchievementDelta", { seat });
  const req = (n: number): number => Math.max(1, n - delta);
  switch (id) {
    case "monument":
      return (
        topCards(ctx, seat).filter(({ card }) =>
          cardOf(ctx, card).effects.some((e) => e.kind === "demand" || e.kind === "compel"),
        ).length >= req(4)
      );
    case "empire":
      return SIX_ICONS.every((icon) => ctx.query<number>("base.iconCount", { seat, icon }) >= req(3));
    case "world":
      return ctx.query<number>("base.iconCount", { seat, icon: "clock" }) >= req(12);
    case "wonder":
      return (
        COLORS.filter((color) => {
          const pile = boardPile(ctx, seat, color);
          return pile.cards.length > 0 && (pile.splay === "up" || pile.splay === "right" || pile.splay === "aslant");
        }).length >= req(5)
      );
    case "universe": {
      const tops = topCards(ctx, seat);
      return tops.length >= req(5) && tops.every(({ card }) => cardOf(ctx, card).value >= req(8));
    }
    default:
      return false;
  }
}

/** Claims every special achievement whose condition holds, left of the active seat first. */
export function checkSpecials(ctx: Ctx): void {
  if (!cfg(ctx).achievements.specialEnabled) return;
  const eligibleSeats = seatsFromLeftOfActive(ctx).filter((s) => !isEliminated(ctx, s));
  if (ctx.store<string[]>("specialPool").length > 0) {
    for (const seat of eligibleSeats) {
      for (const id of ctx.store<string[]>("specialPool")) {
        if (qualifiesForSpecial(ctx, seat, id)) ctx.op("claimSpecial", { seat, id });
      }
    }
  }
  const activeSeat = ctx.seats()[turnOf(ctx).active] ?? null;
  ctx.hook("specialCheck", { activeSeat, seats: eligibleSeats });
}

/**
 * Ends the game when eliminations leave at most one seat ("card_effect"), as
 * the legacy `checkImmediateEliminationVictory` does.
 */
export function checkEliminationVictory(ctx: Ctx): void {
  if (eliminatedSeats(ctx).length === 0) return;
  const active = activeSeats(ctx);
  if (active.length <= 1) ctx.op("endGame", { winners: active, reason: "card_effect" });
}

/**
 * Ends the game when a seat still in the game reaches the achievement target.
 * Ties go to the first seat left of the active one.
 */
export function checkVictory(ctx: Ctx): void {
  checkEliminationVictory(ctx);
  if (!cfg(ctx).victory.byAchievements) return;
  const playerCount = ctx.seats().length;
  const counts = activeSeats(ctx).map((seat) => ({
    seat,
    n: ctx.query<number>("base.achievementCount", { seat }),
    target: ctx.slot<number>("victory.achievementTarget", { seat, playerCount }),
  }));
  const qualified = counts.filter((c) => c.n >= c.target);
  if (qualified.length === 0) return;
  const best = Math.max(...qualified.map((c) => c.n));
  const tied = new Set(qualified.filter((c) => c.n === best).map((c) => c.seat));
  const winner = seatsFromLeftOfActive(ctx).find((seat) => tied.has(seat));
  const proposed = winner ? [winner] : [...tied];
  ctx.op("endGame", { winners: proposed, reason: "achievements" });
}

/**
 * After an action: special achievements, victory, then pass the turn to the
 * next seat still in the game if no action is left or the active seat is out.
 */
export function advanceTurn(ctx: Ctx): void {
  if (subGameStateOf(ctx).skipAdvance) {
    ctx.op("clearSubGameSkipAdvance");
    return;
  }
  const activeSeat = ctx.seats()[turnOf(ctx).active] ?? null;
  ctx.hook("afterAction", { seat: activeSeat });
  if (ctx.finished()) return;
  if (subGameStateOf(ctx).skipAdvance) {
    ctx.op("clearSubGameSkipAdvance");
    return;
  }
  for (;;) {
    const epochBefore = subGameStateOf(ctx).epoch;
    checkSpecials(ctx);
    if (ctx.finished()) return;
    if (subGameStateOf(ctx).skipAdvance) {
      ctx.op("clearSubGameSkipAdvance");
      return;
    }
    if (subGameStateOf(ctx).epoch !== epochBefore) continue;
    checkVictory(ctx);
    if (ctx.finished()) return;
    if (subGameStateOf(ctx).skipAdvance) {
      ctx.op("clearSubGameSkipAdvance");
      return;
    }
    if (subGameStateOf(ctx).epoch !== epochBefore) continue;
    break;
  }
  const turn = turnOf(ctx);
  const seats = ctx.seats();
  if (turn.actionsRemaining > 0 && !isEliminated(ctx, seats[turn.active]!)) return;
  for (let offset = 1; offset <= seats.length; offset++) {
    const index = (turn.active + offset) % seats.length;
    if (!isEliminated(ctx, seats[index]!)) {
      ctx.op("startTurn", { index });
      return;
    }
  }
}

/**
 * Named handlers exposed to expansion plugins under §A6's data-only boundary
 * (`ctx.invoke("base", "assertTurnAction", { seat })`,
 * `ctx.invoke("base", "finishAction")`, etc.).
 */
export const lifecycleHandlers = {
  assertTurnAction(ctx: Ctx, input: { seat: Seat }): void {
    assertTurnAction(ctx, input.seat);
  },
  checkSpecials(ctx: Ctx): void {
    checkSpecials(ctx);
  },
  checkVictory(ctx: Ctx): void {
    checkVictory(ctx);
  },
  advanceTurn(ctx: Ctx): void {
    advanceTurn(ctx);
  },
  finishAction(ctx: Ctx): void {
    advanceTurn(ctx);
  },
  payParleyDogma(ctx: Ctx, input: { seat: Seat; card?: CardId }): boolean {
    if (!input || typeof input !== "object" || typeof input.seat !== "string" || !ctx.seats().includes(input.seat)) {
      ctx.reject("INVALID_SEAT");
    }
    if (input.card !== undefined && (typeof input.card !== "string" || !ctx.cardIds().includes(input.card))) {
      ctx.reject("INVALID_CARD");
    }
    return payParleyDogmaCost(ctx, input.seat, input.card);
  },
  runDogma(
    ctx: Ctx,
    input: {
      seat: Seat;
      color: string;
      card: CardId;
      boardOwner?: Seat;
      foreseen?: boolean;
      endorsed?: boolean;
      auspice?: boolean;
    },
  ): void {
    if (!input || typeof input !== "object") ctx.reject("INVALID_DOGMA_INPUT");
    const seats = ctx.seats();
    if (typeof input.seat !== "string" || !seats.includes(input.seat)) {
      ctx.reject("INVALID_SEAT");
    }
    const boardOwner = input.boardOwner ?? input.seat;
    if (typeof boardOwner !== "string" || !seats.includes(boardOwner)) {
      ctx.reject("INVALID_BOARD_OWNER");
    }
    if (typeof input.color !== "string" || !COLORS.includes(input.color)) {
      ctx.reject("INVALID_COLOR");
    }
    if (typeof input.card !== "string" || !ctx.cardIds().includes(input.card)) {
      ctx.reject("INVALID_CARD");
    }
    const card = cardOf(ctx, input.card);
    if (card.color !== input.color) {
      ctx.reject("INVALID_COLOR");
    }
    if (!hasDogmaEffects(card)) {
      ctx.reject("NO_DOGMA_EFFECTS", { card: input.card });
    }
    if (!isImplemented(ctx, input.card)) {
      ctx.reject("UNIMPLEMENTED_CARD", { card: input.card });
    }
    executeDogma(ctx, {
      seat: input.seat,
      color: input.color,
      card: input.card,
      boardOwner,
      foreseen: Boolean(input.foreseen),
      endorsed: Boolean(input.endorsed),
      auspice: Boolean(input.auspice),
    });
  },
  runSelfExecute(
    ctx: Ctx,
    input: {
      seat: Seat;
      card: CardId;
      nonDemandIndex?: number;
      forceOptional?: boolean;
      decisionSeat?: Seat;
    },
  ): void {
    if (!input || typeof input !== "object") ctx.reject("INVALID_DOGMA_INPUT");
    const seats = ctx.seats();
    if (typeof input.seat !== "string" || !seats.includes(input.seat)) ctx.reject("INVALID_SEAT");
    if (typeof input.card !== "string" || !ctx.cardIds().includes(input.card)) ctx.reject("INVALID_CARD");
    const card = cardOf(ctx, input.card);
    if (!hasDogmaEffects(card)) ctx.reject("NO_DOGMA_EFFECTS", { card: input.card });
    if (!isImplemented(ctx, input.card)) ctx.reject("UNIMPLEMENTED_CARD", { card: input.card });
    executeStandaloneSelfExecute(ctx, input);
  },
  runSuperExecute(ctx: Ctx, input: { seat: Seat; card: CardId }): void {
    if (!input || typeof input !== "object") ctx.reject("INVALID_DOGMA_INPUT");
    const seats = ctx.seats();
    if (typeof input.seat !== "string" || !seats.includes(input.seat)) ctx.reject("INVALID_SEAT");
    if (typeof input.card !== "string" || !ctx.cardIds().includes(input.card)) ctx.reject("INVALID_CARD");
    const card = cardOf(ctx, input.card);
    if (!hasDogmaEffects(card)) ctx.reject("NO_DOGMA_EFFECTS", { card: input.card });
    if (!isImplemented(ctx, input.card)) ctx.reject("UNIMPLEMENTED_CARD", { card: input.card });
    executeStandaloneSuperExecute(ctx, input);
  },
  runCardEffect(
    ctx: Ctx,
    input: {
      seat: Seat;
      activator?: Seat;
      card: CardId;
      ordinal: number;
      demand?: boolean;
      sharing?: boolean;
    },
  ): void {
    if (!input || typeof input !== "object") ctx.reject("INVALID_DOGMA_INPUT");
    const seats = ctx.seats();
    if (typeof input.seat !== "string" || !seats.includes(input.seat)) ctx.reject("INVALID_SEAT");
    const activator = input.activator ?? input.seat;
    if (typeof activator !== "string" || !seats.includes(activator)) ctx.reject("INVALID_SEAT");
    if (typeof input.card !== "string" || !ctx.cardIds().includes(input.card)) ctx.reject("INVALID_CARD");
    const card = cardOf(ctx, input.card);
    const eff = effectsOf(card).find((e) => e.ordinal === input.ordinal && isDogmaEffectKind(e.kind));
    if (!eff) ctx.reject("NO_DOGMA_EFFECTS", { card: input.card });
    if (!ctx.hasHandler(ctx.cardOwner(input.card), effectHandlerName(input.card, input.ordinal))) {
      ctx.reject("UNIMPLEMENTED_CARD", { card: input.card });
    }
    executeStandaloneCardEffect(ctx, { ...input, activator });
  },
};
