import {
  cardOf,
  COLORS,
  CORE_ICONS,
  countVisibleSlotIcon,
  effectsOf,
  hasDogmaEffects,
  isCardImplemented,
  subGameStateOf,
  visibleBonuses,
  visibleBonusPoints,
  visibleEchoCards,
  Z,
  type Source,
} from "@innovation/card-sdk";
import type { CardId, Ctx, OpCtx, PileRef, Seat } from "@innovation/engine";
import { baseCfg, ECHOES_CARD_DATA, echoesCfg, EZ, forecastLimitOf, forecastOf } from "./model.js";

interface DogmaFrame {
  scope: number;
  card: CardId;
  ordinal: number;
  actor: Seat;
  activator: Seat;
  demand: boolean;
  sharing: boolean;
}

interface DogmaBuildFramesInput {
  seat: Seat;
  color: string;
  card: CardId;
  boardOwner: Seat;
  scopeId: number;
  featured: string | null;
  mine: number;
  opponents: Array<{ seat: Seat; icons: number; forceShare?: boolean }>;
  mode: "dogma" | "selfExecute" | "superExecute";
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Returns true iff `seat` has at least one top card and its highest top card
 * value is unique (no other color pile shares that highest value).
 */
function hasUniqueHighestTop(ctx: Ctx, seat: Seat): boolean {
  let maxVal = -Infinity;
  let count = 0;
  for (const color of COLORS) {
    const cards = ctx.pile(Z.board(seat, color)).cards;
    const top = cards[cards.length - 1];
    if (top === undefined) continue;
    const val = cardOf(ctx, top).value;
    if (val > maxVal) {
      maxVal = val;
      count = 1;
    } else if (val === maxVal) {
      count++;
    }
  }
  return count === 1;
}

function orderedDecksForAge(ctx: Ctx, age: number, seat?: Seat): PileRef[] {
  const decks = ctx.query<PileRef[]>("base.decksForAge", { age });
  const mode = echoesCfg(ctx).draw.deckOrder;
  if (mode === "unique_highest") {
    if (age === 0) return decks;
    const base = decks.filter((d) => d.zone === "deck");
    const echoes = decks.filter((d) => d.zone === "echoesDeck");
    const rest = decks.filter((d) => d.zone !== "deck" && d.zone !== "echoesDeck");
    if (seat !== undefined && hasUniqueHighestTop(ctx, seat)) {
      return [...echoes, ...base, ...rest];
    }
    return [...base, ...rest];
  }
  const preferredZone = mode === "base_first" ? "deck" : "echoesDeck";
  const preferred = decks.filter((d) => d.zone === preferredZone);
  const rest = decks.filter((d) => d.zone !== preferredZone);
  return [...preferred, ...rest];
}

function findTopBoardOwner(ctx: Ctx, cardId: CardId, color: string, preferredOwner: Seat): Seat | null {
  const preferred = ctx.pile(Z.board(preferredOwner, color)).cards;
  if (preferred[preferred.length - 1] === cardId) return preferredOwner;
  for (const seat of ctx.seats()) {
    if (seat === preferredOwner) continue;
    const cards = ctx.pile(Z.board(seat, color)).cards;
    if (cards[cards.length - 1] === cardId) return seat;
  }
  return null;
}

function qualifiesForEchoesSpecial(ctx: Ctx, seat: Seat, id: string): boolean {
  const delta = ctx.query<number>("base.specialAchievementDelta", { seat });
  const req = (n: number): number => Math.max(1, n - delta);
  switch (id) {
    case "echoes-supremacy":
      return CORE_ICONS.some(
        (icon) => COLORS.filter((color) => countVisibleSlotIcon(ctx, seat, color, icon) >= req(3)).length >= req(4),
      );
    case "echoes-destiny":
      return forecastOf(ctx, seat).length >= req(5);
    case "echoes-wealth":
      return visibleBonuses(ctx, seat).length >= req(8);
    case "echoes-heritage":
      return COLORS.some((color) => countVisibleSlotIcon(ctx, seat, color, "hex") >= req(8));
    case "echoes-history":
      return COLORS.some((color) => countVisibleSlotIcon(ctx, seat, color, "echo") >= req(4));
    default:
      return false;
  }
}

export const echoesRuleHandlers = {
  /** Spawns and shuffles implemented Echoes age decks during `base`'s `prepareSupply` hook. */
  opEchoesPrepareSupply(ctx: OpCtx): void {
    const maxAge = baseCfg(ctx).ages.max;
    for (let age = 1; age <= maxAge; age++) {
      const ids = ECHOES_CARD_DATA.cards
        .filter((card) => card.age === age && isCardImplemented(ctx, card.id))
        .sort((a, b) => a.order - b.order || compareIds(a.id, b.id))
        .map((card) => card.id);
      for (const id of ids) ctx.spawn(id, EZ.deck(age));
      if (ids.length > 0) ctx.shuffle(EZ.deck(age));
    }
  },

  /**
   * Moves a card into `seat`'s `forecast` if below `echoes.forecastLimit`.
   * Delegates to `base`'s `transfer` op so source board piles unsplay cleanly.
   */
  opForeshadow(ctx: OpCtx, args: { seat: Seat; card: CardId; from?: Source; owner?: Seat }): boolean {
    const forecast = forecastOf(ctx, args.seat);
    const limit = ctx.query<number>("echoes.forecastLimit", { seat: args.seat });
    if (forecast.length >= limit) return false;
    return ctx.op<boolean>("transfer", {
      from: args.owner ?? args.seat,
      to: args.seat,
      card: args.card,
      source: args.from ?? "hand",
      dest: EZ.forecast(args.seat),
    });
  },

  /**
   * Draws a card directly into `seat`'s `forecast` (never routing through `hand`),
   * returning `null` when forecast is full or the draw is cancelled.
   */
  opDrawAndForeshadow(ctx: OpCtx, args: { seat: Seat; age: number; set?: string }): CardId | null {
    const forecast = forecastOf(ctx, args.seat);
    const limit = ctx.query<number>("echoes.forecastLimit", { seat: args.seat });
    if (forecast.length >= limit) return null;
    return ctx.op<CardId | null>("draw", {
      seat: args.seat,
      age: args.age,
      purpose: "foreshadow",
      to: EZ.forecast(args.seat),
      ...(args.set !== undefined ? { set: args.set } : {}),
    });
  },

  /** Runs a promoted card's dogma with `foreseen: true` on the root scope only. */
  opForeseenDogma(ctx: OpCtx, args: { seat: Seat; color: string; card: CardId; boardOwner?: Seat }): void {
    ctx.invoke("base", "runDogma", {
      seat: args.seat,
      color: args.color,
      card: args.card,
      boardOwner: args.boardOwner ?? args.seat,
      foreseen: true,
    });
  },

  /** Junks every card remaining in an eliminated seat's `forecast`. */
  opEchoesClearForecast(ctx: OpCtx, args: { seat: Seat }): void {
    const ref = EZ.forecast(args.seat);
    for (const card of [...forecastOf(ctx, args.seat)]) {
      ctx.op("junk", { seat: args.seat, card, from: ref });
    }
  },

  onPrepareSupply(ctx: Ctx): void {
    ctx.op("echoesPrepareSupply", {});
    for (const id of echoesCfg(ctx).achievements.special) {
      ctx.op("registerSpecial", { id });
    }
  },

  onEliminate(ctx: Ctx, input: { seat: Seat }): void {
    ctx.op("echoesClearForecast", { seat: input.seat });
  },

  /** Claims qualifying Echoes special achievements in seat order provided by `base`. */
  onSpecialCheck(ctx: Ctx, input: { seats: Seat[] }): void {
    if (ctx.store<string[]>("specialPool").length === 0) return;
    for (const seat of input.seats) {
      for (const id of ctx.store<string[]>("specialPool")) {
        if (qualifiesForEchoesSpecial(ctx, seat, id)) {
          ctx.op("claimSpecial", { seat, id });
        }
      }
    }
  },

  /**
   * Prepends visible `echo` effect frames bottom-to-top before the target card's
   * dogma/selfExecute/superExecute frames. Off-board executions run only the
   * target card's own echo effect, never unrelated same-color board piles.
   */
  onDogmaBuildFrames(
    ctx: Ctx,
    payload: { input: DogmaBuildFramesInput; value: DogmaFrame[] },
  ): DogmaFrame[] {
    const { input, value } = payload;
    let echoCards: CardId[];
    if (input.mode === "dogma") {
      const pileCards = ctx.pile(Z.board(input.boardOwner, input.color)).cards;
      if (pileCards[pileCards.length - 1] === input.card) {
        echoCards = visibleEchoCards(ctx, input.boardOwner, input.color);
      } else {
        const target = cardOf(ctx, input.card);
        echoCards = effectsOf(target).some((e) => e.kind === "echo") ? [input.card] : [];
      }
    } else {
      const topOwner = findTopBoardOwner(ctx, input.card, input.color, input.boardOwner);
      if (topOwner !== null) {
        echoCards = visibleEchoCards(ctx, topOwner, input.color);
      } else {
        const target = cardOf(ctx, input.card);
        echoCards = effectsOf(target).some((e) => e.kind === "echo") ? [input.card] : [];
      }
    }
    if (echoCards.length === 0) return value;

    const allowSharing = input.mode !== "selfExecute" && input.featured !== null;
    const echoFrames: DogmaFrame[] = [];
    for (const echoCardId of echoCards) {
      const echoEffects = effectsOf(cardOf(ctx, echoCardId)).filter((e) => e.kind === "echo");
      for (const effect of echoEffects) {
        if (allowSharing) {
          for (const opp of input.opponents) {
            if (opp.forceShare || opp.icons >= input.mine) {
              echoFrames.push({
                scope: input.scopeId,
                card: echoCardId,
                ordinal: effect.ordinal,
                actor: opp.seat,
                activator: input.seat,
                demand: false,
                sharing: true,
              });
            }
          }
        }
        echoFrames.push({
          scope: input.scopeId,
          card: echoCardId,
          ordinal: effect.ordinal,
          actor: input.seat,
          activator: input.seat,
          demand: false,
          sharing: false,
        });
      }
    }
    return [...echoFrames, ...value];
  },

  /**
   * Meld-action promotion trigger: promotes one eligible Forecast card
   * (`value <= meldedCard.value`) on Meld actions only (`fromAction: true`),
   * then runs `foreseenDogma` if the promoted card stays on top and has effects.
   */
  onMeldPromote(
    ctx: Ctx,
    input: { seat: Seat; card: CardId; from: Source; owner: Seat; fromAction?: boolean; startEpoch?: number },
  ): void {
    if (!input.fromAction || ctx.finished()) return;
    const entryEpoch = subGameStateOf(ctx).epoch;
    if (input.startEpoch !== undefined && entryEpoch !== input.startEpoch) return;
    const forecast = forecastOf(ctx, input.seat);
    if (forecast.length === 0) return;
    const meldedValue = cardOf(ctx, input.card).value;
    // Forecast cards are face-down, so compare their deck age against the melded card's face-up value.
    const eligible = forecast.filter((id) => cardOf(ctx, id).age <= meldedValue);
    if (eligible.length === 0) return;

    const { promoteMandatory, foreseenDogmaOptional } = echoesCfg(ctx).forecast;
    let promotedId: CardId | undefined;
    if (promoteMandatory && eligible.length === 1) {
      promotedId = eligible[0];
    } else {
      const [picked] = ctx.choose({
        seat: input.seat,
        prompt: "echoes.promote",
        options: eligible.map((id) => ({ id })),
        min: promoteMandatory ? 1 : 0,
        max: 1,
        ordered: false,
      });
      promotedId = picked;
    }
    if (promotedId === undefined) return;

    const melded = ctx.op<boolean>("meld", {
      seat: input.seat,
      card: promotedId,
      from: EZ.forecast(input.seat),
      owner: input.seat,
      fromAction: false,
    });
    if (!melded || ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;

    const promoted = cardOf(ctx, promotedId);
    const board = ctx.pile(Z.board(input.seat, promoted.color)).cards;
    if (board[board.length - 1] !== promotedId) return;
    if (!hasDogmaEffects(promoted)) return;

    if (foreseenDogmaOptional) {
      const [choice] = ctx.choose({
        seat: input.seat,
        prompt: `echoes.foreseen_dogma:${promotedId}`,
        options: [{ id: "yes" }, { id: "no" }],
        min: 1,
        max: 1,
        ordered: false,
      });
      if (choice !== "yes") return;
    }

    ctx.op("foreseenDogma", {
      seat: input.seat,
      color: promoted.color,
      card: promotedId,
      boardOwner: input.seat,
    });
  },

  /**
   * Overrides `setup.deal` to deal `echoes.setup.dealEchoesAge1` Age 1 Echoes
   * cards (falling back to Base if depleted) plus the remainder from Base.
   */
  slotSetupDeal(ctx: Ctx, input: { seats: Seat[]; startingHandSize: number }): void {
    const wantEchoes = Math.min(echoesCfg(ctx).setup.dealEchoesAge1, input.startingHandSize);
    for (const seat of input.seats) {
      let dealtEchoes = 0;
      for (let i = 0; i < wantEchoes; i++) {
        if (ctx.pile(EZ.deck(1)).cards.length === 0) break;
        const drawn = ctx.op<CardId | null>("draw", { seat, age: 1, set: "echoes", purpose: "draw" });
        if (drawn !== null) dealtEchoes++;
      }
      const baseCount = input.startingHandSize - dealtEchoes;
      if (baseCount > 0) ctx.op("deal", { seat, count: baseCount });
    }
  },

  /**
   * Overrides `draw.selectDeck`: honors explicit `input.set` via `base.decksForAge`,
   * else orders all registered age decks per `echoes.draw.deckOrder`.
   */
  slotDrawSelectDeck(
    ctx: Ctx,
    input: { seat: Seat; age: number; purpose: string; set?: string },
  ): { deck: PileRef; age: number } | null {
    const maxAge = baseCfg(ctx).ages.max;
    for (let a = Math.max(0, input.age); a <= maxAge; a++) {
      const decks =
        input.set !== undefined
          ? ctx.query<PileRef[]>("base.decksForAge", { age: a, set: input.set })
          : orderedDecksForAge(ctx, a, input.seat);
      for (const deck of decks) {
        if (ctx.pile(deck).cards.length > 0) return { deck, age: a };
      }
    }
    return null;
  },

  qForecastLimit(ctx: Ctx, input: { seat: Seat }): number {
    return forecastLimitOf(ctx, input.seat);
  },

  qVisibleBonuses(ctx: Ctx, input: { seat: Seat }): number[] {
    return visibleBonuses(ctx, input.seat);
  },

  qVisibleBonusPoints(ctx: Ctx, input: { seat: Seat }): number {
    return visibleBonusPoints(ctx, input.seat);
  },

  qOrderedDecksForAge(ctx: Ctx, input: { age: number; seat?: Seat }): PileRef[] {
    return orderedDecksForAge(ctx, input.age, input.seat);
  },

  modDeckForCard(_ctx: Ctx, { input, value }: { input: { set: string; age: number }; value: PileRef }): PileRef {
    return input.set === "echoes" ? EZ.deck(input.age) : value;
  },

  modDecksForAge(_ctx: Ctx, { input, value }: { input: { age: number; set?: string }; value: PileRef[] }): PileRef[] {
    if (input.age < 1) return value;
    if (input.set !== undefined && input.set !== "echoes") return value;
    return [...value, EZ.deck(input.age)];
  },

  modAchievementTarget(ctx: Ctx, { value }: { value: number }): number {
    return value + echoesCfg(ctx).achievementTargetDelta;
  },

  modBonusScore(ctx: Ctx, { input, value }: { input: { seat: Seat }; value: number }): number {
    return value + visibleBonusPoints(ctx, input.seat);
  },
};
