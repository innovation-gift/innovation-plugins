import {
  cardOf,
  COLORS,
  isPileRef,
  subGameStateOf,
  visibleBonusPoints,
  Z,
  type Source,
  type Splay,
  type TurnState,
} from "@innovation/card-sdk";
import type { CardId, Ctx, Json, OpCtx, PileRef, Seat } from "@innovation/engine";
import {
  baseCfg,
  CITIES_CARD_DATA,
  citiesCfg,
  CZ,
  flagFountainCounts,
  hasCityInHand,
  isEliminated,
  opponentsInTurnOrder,
} from "./model.js";

interface DogmaFrame {
  scope: number;
  card: CardId;
  ordinal: number;
  actor: Seat;
  activator: Seat;
  demand: boolean;
  sharing: boolean;
  resumed?: boolean;
}

interface DogmaBuildFramesInput {
  seat: Seat;
  color: string;
  card: CardId;
  boardOwner: Seat;
  scopeId: number;
  featured: string | null;
  mine: number;
  opponents: Array<{ seat: Seat; icons: number }>;
  mode: "dogma" | "selfExecute" | "superExecute";
  endorsed?: boolean;
}

type DogmaEligibility =
  | { ok: true; card: CardId; parley?: boolean }
  | { ok: false; code: string; params?: Record<string, Json> };

interface EndorseDogmaArgs {
  type?: string;
  seat: Seat;
  color?: unknown;
  boardOwner?: unknown;
  endorseCityColor?: unknown;
  endorseJunkCard?: unknown;
  auspice?: unknown;
}

interface ValidatedEndorse {
  color: string;
  boardOwner: Seat;
  dogmaCardId: CardId;
  cityColor: string;
  cityCardId: CardId;
  junkCardId: CardId;
  auspice: boolean;
  parley: boolean;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateEndorseDogma(ctx: Ctx, args: EndorseDogmaArgs): ValidatedEndorse {
  ctx.invoke("base", "assertTurnAction", { seat: args.seat });
  const endorseCfg = citiesCfg(ctx).endorse;
  if (!endorseCfg.enabled) {
    ctx.reject("ENDORSE_DISABLED");
  }
  const used = ctx.store<number>("endorsedThisTurn");
  if (used >= endorseCfg.maxPerTurn) {
    ctx.reject("ENDORSE_ALREADY_USED", { used, max: endorseCfg.maxPerTurn });
  }
  if (args.auspice !== undefined && typeof args.auspice !== "boolean") {
    ctx.reject("INVALID_AUSPICE");
  }
  const auspice = args.auspice === true;
  if (auspice) {
    if (!ctx.hasQuery("figures.dogmaModifiersExclusive")) {
      ctx.reject("AUSPICE_NOT_AVAILABLE");
    }
    if (ctx.query<boolean>("figures.dogmaModifiersExclusive", {})) {
      ctx.reject("EXCLUSIVE_DOGMA_MODIFIERS");
    }
    if (!ctx.query<boolean>("figures.canAuspice", { seat: args.seat })) {
      ctx.reject("CANNOT_AUSPICE");
    }
  }
  const elig = ctx.slot<DogmaEligibility>("dogma.eligibility", {
    seat: args.seat,
    color: args.color,
    ...(args.boardOwner !== undefined ? { boardOwner: args.boardOwner } : {}),
  });
  if (!elig.ok) {
    ctx.reject(elig.code, elig.params);
  }
  const dogmaCard = cardOf(ctx, elig.card);
  if (dogmaCard.featuredIcon === null) {
    ctx.reject("NO_FEATURED_ICON", { card: elig.card });
  }
  if (typeof args.endorseCityColor !== "string" || !COLORS.includes(args.endorseCityColor)) {
    ctx.reject("INVALID_ENDORSE_CITY_COLOR");
  }
  const cityPile = ctx.pile(Z.board(args.seat, args.endorseCityColor)).cards;
  const cityId = cityPile[cityPile.length - 1];
  if (cityId === undefined) {
    ctx.reject("NO_ENDORSE_CITY", { color: args.endorseCityColor });
  }
  const cityCard = cardOf(ctx, cityId);
  if (cityCard.set !== "cities") {
    ctx.reject("NOT_A_CITY", { card: cityId, color: args.endorseCityColor });
  }
  if (!Object.values(cityCard.slots).includes(dogmaCard.featuredIcon)) {
    ctx.reject("ENDORSE_ICON_MISMATCH", { city: cityId, icon: dogmaCard.featuredIcon });
  }
  const hand = ctx.query<CardId[]>("base.effectiveHand", { seat: args.seat });
  if (typeof args.endorseJunkCard !== "string" || !hand.includes(args.endorseJunkCard)) {
    ctx.reject("INVALID_ENDORSE_JUNK_CARD");
  }
  const junkCard = cardOf(ctx, args.endorseJunkCard);
  // Hand cards are face-down, so compare deck age against the City's face-up value.
  if (junkCard.age > cityCard.value) {
    ctx.reject("ENDORSE_JUNK_TOO_HIGH", {
      card: args.endorseJunkCard,
      value: junkCard.age,
      cityValue: cityCard.value,
    });
  }
  const parley = Boolean(elig.parley);
  if (parley) {
    const ownHandAfterJunk = ctx.pile(Z.hand(args.seat)).cards.filter((id) => id !== args.endorseJunkCard);
    if (ownHandAfterJunk.length === 0) {
      ctx.reject("PARLEY_EMPTY_HAND");
    }
  }
  return {
    color: args.color as string,
    boardOwner: (args.boardOwner ?? args.seat) as Seat,
    dogmaCardId: elig.card,
    cityColor: args.endorseCityColor,
    cityCardId: cityId,
    junkCardId: args.endorseJunkCard,
    auspice,
    parley,
  };
}

export const citiesRuleHandlers = {
  /** Spawns and shuffles all Cities age decks during `base`'s `prepareSupply` hook. */
  opCitiesPrepareSupply(ctx: OpCtx): void {
    const maxAge = baseCfg(ctx).ages.max;
    for (let age = 1; age <= maxAge; age++) {
      const ids = CITIES_CARD_DATA.cards
        .filter((card) => card.age === age)
        .sort((a, b) => a.order - b.order || compareIds(a.id, b.id))
        .map((card) => card.id);
      for (const id of ids) ctx.spawn(id, CZ.deck(age));
      if (ids.length > 0) ctx.shuffle(CZ.deck(age));
    }
  },

  /**
   * Draws a City of `base.drawAge` into `seat`'s hand iff `seat` holds no City.
   * If that Cities age pile is empty, falls back to drawing from the Base deck
   * of `age` (which skips up and triggers `draw.onEmptyDeck` past `maxAge`).
   */
  opCitiesDrawCity(ctx: OpCtx, args: { seat: Seat }): CardId | null {
    if (ctx.finished() || isEliminated(ctx, args.seat) || hasCityInHand(ctx, args.seat)) {
      return null;
    }
    const age = ctx.query<number>("base.drawAge", { seat: args.seat });
    const hasCityPile = ctx.pile(CZ.deck(age)).cards.length > 0;
    return ctx.op<CardId | null>("draw", {
      seat: args.seat,
      age,
      set: hasCityPile ? "cities" : "base",
      purpose: "draw",
    });
  },

  /**
   * City Search: reveals the top `age` cards of the Base `age` deck (or fewer
   * if shorter, never skipping up), transfers cards containing `icon` into
   * `seat`'s hand (not a draw), prompts `seat` for bottom return order when
   * >= 2 unmatched, and returns unmatched cards to the bottom of `Z.deck(age)`.
   */
  opCitySearch(ctx: OpCtx, args: { seat: Seat; age: number; icon: string }): CardId[] {
    const deckRef = Z.deck(args.age);
    const deckCards = ctx.pile(deckRef).cards;
    const takeCount = Math.min(Math.max(0, args.age), deckCards.length);
    if (takeCount === 0) return [];

    const inspected: CardId[] = [];
    for (let i = 0; i < takeCount; i++) {
      inspected.push(deckCards[deckCards.length - 1 - i]!);
    }
    // Reveal every inspected card before partitioning or offering choice options.
    for (const card of inspected) {
      ctx.op("reveal", { card, from: deckRef });
    }

    const matched: CardId[] = [];
    const unmatched: CardId[] = [];
    for (const card of inspected) {
      if (Object.values(cardOf(ctx, card).slots).includes(args.icon)) {
        matched.push(card);
      } else {
        unmatched.push(card);
      }
    }

    for (const card of matched) {
      ctx.op("transfer", {
        from: args.seat,
        to: args.seat,
        card,
        source: deckRef,
        dest: "hand",
      });
    }

    if (unmatched.length === 1) {
      ctx.op("return", { card: unmatched[0]!, from: deckRef });
    } else if (unmatched.length >= 2) {
      const ordered = ctx.choose({
        seat: args.seat,
        prompt: "cities.search_return_order",
        options: unmatched.map((id) => ({ id })),
        min: unmatched.length,
        max: unmatched.length,
        ordered: true,
      });
      for (const card of ordered) {
        ctx.op("return", { card, from: deckRef });
      }
    }

    return matched;
  },

  /** Increments the per-turn Endorse counter. */
  opCitiesMarkEndorsed(ctx: OpCtx): void {
    ctx.setStore("endorsedThisTurn", ctx.store<number>("endorsedThisTurn") + 1);
  },

  /** Resets the per-turn Endorse counter at the start of a new turn. */
  opCitiesResetEndorse(ctx: OpCtx): void {
    if (ctx.store<number>("endorsedThisTurn") !== 0) {
      ctx.setStore("endorsedThisTurn", 0);
    }
  },

  onPrepareSupply(ctx: Ctx): void {
    ctx.op("citiesPrepareSupply", {});
    for (const id of citiesCfg(ctx).achievements.special) {
      ctx.op("registerSpecial", { id });
    }
  },

  onTurnStart(ctx: Ctx): void {
    if (ctx.store<number>("endorsedThisTurn") !== 0) {
      ctx.op("citiesResetEndorse", {});
    }
  },

  /**
   * Resolves City icon triggers (`topCenter` then `bottomCenter`) on a Meld
   * action (`fromAction: true`) of a Cities card.
   */
  onMeldIcon(
    ctx: Ctx,
    input: {
      seat: Seat;
      card: CardId;
      from: Source;
      owner: Seat;
      fromAction?: boolean;
      prevCount?: number;
      prevSplay?: Splay;
      startEpoch?: number;
    },
  ): void {
    if (!input.fromAction || ctx.finished()) return;
    const entryEpoch = subGameStateOf(ctx).epoch;
    if (input.startEpoch !== undefined && entryEpoch !== input.startEpoch) return;
    const card = cardOf(ctx, input.card);
    if (card.set !== "cities") return;

    for (const slot of ["topCenter", "bottomCenter"] as const) {
      if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
      const searchIcon = card.slotSearchIcons?.[slot];
      if (searchIcon !== undefined) {
        ctx.op("citySearch", { seat: input.seat, age: card.age, icon: searchIcon });
        continue;
      }
      const icon = card.slots[slot];
      switch (icon) {
        case "plus":
          ctx.op("draw", { seat: input.seat, age: card.age + 1, purpose: "draw" });
          break;
        case "uplift":
          ctx.op("junkDeck", { age: card.age + 1 });
          if (!ctx.finished() && subGameStateOf(ctx).epoch === entryEpoch) {
            ctx.op("draw", { seat: input.seat, age: card.age + 2, purpose: "draw" });
          }
          break;
        case "junk":
          ctx.op("junkAchievement", { age: card.age });
          break;
        case "splay_left":
        case "splay_right":
        case "splay_up": {
          const dir: Splay = icon === "splay_left" ? "left" : icon === "splay_right" ? "right" : "up";
          const specialId =
            dir === "left" ? "cities-tradition" : dir === "right" ? "cities-repute" : "cities-fame";
          if (input.prevSplay === dir) {
            ctx.op("claimSpecial", { seat: input.seat, id: specialId });
          }
          if (!ctx.finished() && subGameStateOf(ctx).epoch === entryEpoch) {
            ctx.op("splay", { seat: input.seat, color: card.color, direction: dir });
          }
          break;
        }
        case "unsplay":
          for (const opp of opponentsInTurnOrder(ctx, input.seat)) {
            if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) break;
            ctx.op("splay", { seat: opp, color: card.color, direction: "none", actor: input.seat });
          }
          break;
        default:
          break;
      }
    }
  },

  /** Draws a City after a Meld action onto an empty color pile if seat holds no City. */
  onMeldDraw(
    ctx: Ctx,
    input: {
      seat: Seat;
      card: CardId;
      from: Source;
      owner: Seat;
      fromAction?: boolean;
      prevCount?: number;
      prevSplay?: Splay;
      startEpoch?: number;
    },
  ): void {
    if (!input.fromAction || input.prevCount !== 0 || ctx.finished()) return;
    if (input.startEpoch !== undefined && subGameStateOf(ctx).epoch !== input.startEpoch) return;
    if (isEliminated(ctx, input.seat) || hasCityInHand(ctx, input.seat)) return;
    ctx.op("citiesDrawCity", { seat: input.seat });
  },

  /**
   * Doubles demand rounds (preserving clockwise turn order) and doubles
   * activator frames (including visible Echo frames) on endorsed root dogmas,
   * while keeping sharer frames once (single share-bonus draw).
   */
  onDogmaBuildFrames(
    _ctx: Ctx,
    payload: { input: DogmaBuildFramesInput; value: DogmaFrame[] },
  ): DogmaFrame[] {
    const { input, value } = payload;
    if (!input.endorsed || input.mode !== "dogma" || value.length === 0) return value;

    const out: DogmaFrame[] = [];
    let i = 0;
    while (i < value.length) {
      const first = value[i]!;
      const group: DogmaFrame[] = [first];
      i++;
      while (
        i < value.length &&
        value[i]!.card === first.card &&
        value[i]!.ordinal === first.ordinal &&
        value[i]!.demand === first.demand
      ) {
        group.push(value[i]!);
        i++;
      }
      if (first.demand) {
        out.push(...group, ...group.map((frame) => ({ ...frame })));
      } else {
        for (const frame of group) {
          if (frame.sharing) {
            out.push(frame);
          } else {
            out.push(frame, { ...frame });
          }
        }
      }
    }
    return out;
  },

  /** Draws a City after any successful splay in a non-"none" direction (attributed to `actor ?? seat`). */
  afterSplay(
    ctx: Ctx,
    input: { args: { seat?: Seat; color?: string; direction?: Splay; actor?: Seat }; result: unknown },
  ): void {
    if (!input.result || input.args.direction === "none" || ctx.finished()) return;
    const drawer = input.args.actor ?? input.args.seat;
    if (typeof drawer !== "string" || isEliminated(ctx, drawer) || hasCityInHand(ctx, drawer)) return;
    ctx.op("citiesDrawCity", { seat: drawer });
  },

  /** Claims Glory / Victory when a City carrying `junk` / `uplift` is junked directly from hand. */
  afterJunk(
    ctx: Ctx,
    input: { args: { seat?: Seat; card?: CardId; from?: Source }; result: unknown },
  ): void {
    if (!input.result || ctx.finished()) return;
    const from = input.args.from;
    const isFromHand =
      from === undefined || from === "hand" || (isPileRef(from) && from.zone === "hand");
    if (!isFromHand) return;
    const seat = (isPileRef(from) ? from.seat : undefined) ?? input.args.seat;
    if (typeof seat !== "string" || isEliminated(ctx, seat)) return;
    const cardId = input.args.card;
    if (typeof cardId !== "string") return;
    const card = cardOf(ctx, cardId);
    if (card.set !== "cities") return;
    const slots = Object.values(card.slots);
    if (slots.includes("junk")) {
      ctx.op("claimSpecial", { seat, id: "cities-glory" });
    }
    if (!ctx.finished() && slots.includes("uplift")) {
      ctx.op("claimSpecial", { seat, id: "cities-victory" });
    }
  },

  /** Additive legal actions: Endorse variants of `dogma`. */
  legal(ctx: Ctx, input: { seat: Seat }): unknown[] {
    const { seat } = input;
    if (isEliminated(ctx, seat)) return [];
    const turn = ctx.store<TurnState>("turn");
    if (turn.phase !== "playing") return [];
    if (ctx.seats()[turn.active] !== seat || turn.actionsRemaining <= 0) return [];
    const endorseCfg = citiesCfg(ctx).endorse;
    if (!endorseCfg.enabled) return [];
    if (ctx.store<number>("endorsedThisTurn") >= endorseCfg.maxPerTurn) return [];

    const hand = ctx.query<CardId[]>("base.effectiveHand", { seat });
    if (hand.length === 0) return [];

    const topCities: Array<{ color: string; value: number; icons: Set<string> }> = [];
    for (const cityColor of COLORS) {
      const pile = ctx.pile(Z.board(seat, cityColor)).cards;
      const top = pile[pile.length - 1];
      if (top === undefined) continue;
      const data = cardOf(ctx, top);
      if (data.set !== "cities") continue;
      const icons = new Set(Object.values(data.slots).filter((ic): ic is string => ic !== null));
      topCities.push({ color: cityColor, value: data.value, icons });
    }
    if (topCities.length === 0) return [];

    const allowCombinedAuspice =
      ctx.hasQuery("figures.dogmaModifiersExclusive") &&
      !ctx.query<boolean>("figures.dogmaModifiersExclusive", {}) &&
      ctx.query<boolean>("figures.canAuspice", { seat });

    const boardOwners: Seat[] = [seat];
    for (const s of ctx.seats()) {
      if (s !== seat && !isEliminated(ctx, s)) boardOwners.push(s);
    }

    const out: unknown[] = [];
    for (const boardOwner of boardOwners) {
      for (const color of COLORS) {
        const elig = ctx.slot<DogmaEligibility>("dogma.eligibility", {
          seat,
          color,
          ...(boardOwner !== seat ? { boardOwner } : {}),
        });
        if (!elig.ok) continue;
        const dogmaCard = cardOf(ctx, elig.card);
        const featured = dogmaCard.featuredIcon;
        if (featured === null) continue;
        for (const city of topCities) {
          if (!city.icons.has(featured)) continue;
          for (const junkCardId of hand) {
            if (cardOf(ctx, junkCardId).age <= city.value) {
              if (elig.parley && !ctx.pile(Z.hand(seat)).cards.some((id) => id !== junkCardId)) {
                continue;
              }
              const baseAction = {
                type: "dogma",
                seat,
                color,
                ...(boardOwner !== seat ? { boardOwner } : {}),
                ...(elig.parley ? { parley: true } : {}),
                card: elig.card,
                endorseCityColor: city.color,
                endorseJunkCard: junkCardId,
              };
              out.push(baseAction);
              if (allowCombinedAuspice) {
                out.push({ ...baseAction, auspice: true });
              }
            }
          }
        }
      }
    }
    return out;
  },

  /** Read-only validator for endorsed `dogma` actions. */
  valEndorseDogma(ctx: Ctx, { args }: { args: EndorseDogmaArgs }) {
    if (args.endorseCityColor === undefined && args.endorseJunkCard === undefined) {
      return { action: "pass" };
    }
    validateEndorseDogma(ctx, args);
    return { action: "replace", result: null };
  },

  /** Executes an endorsed `dogma` action: spends action, increments cap, junks payment, runs endorsed dogma. */
  intEndorseDogma(ctx: Ctx, { args }: { args: EndorseDogmaArgs }) {
    if (args.endorseCityColor === undefined && args.endorseJunkCard === undefined) {
      return { action: "pass" };
    }
    const v = validateEndorseDogma(ctx, args);
    ctx.op("spendAction");
    ctx.op("citiesMarkEndorsed", {});
    ctx.op("junk", { seat: args.seat, card: v.junkCardId, from: "hand" });
    if (v.parley && !ctx.finished()) {
      if (!ctx.invoke<boolean>("base", "payParleyDogma", { seat: args.seat })) {
        if (!ctx.finished()) ctx.invoke("base", "finishAction");
        return { action: "replace", result: null };
      }
    }
    if (!ctx.finished()) {
      ctx.invoke("base", "runDogma", {
        seat: args.seat,
        color: v.color,
        card: v.dogmaCardId,
        boardOwner: v.boardOwner,
        foreseen: false,
        endorsed: true,
        ...(v.auspice ? { auspice: true } : {}),
      });
    }
    if (!ctx.finished()) {
      ctx.invoke("base", "finishAction");
    }
    return { action: "replace", result: null };
  },

  qFlagFountainCount(ctx: Ctx, input: { seat: Seat }): number {
    return flagFountainCounts(ctx, input.seat).total;
  },

  modDeckForCard(_ctx: Ctx, { input, value }: { input: { set: string; age: number }; value: PileRef }): PileRef {
    return input.set === "cities" ? CZ.deck(input.age) : value;
  },

  modDecksForAge(_ctx: Ctx, { input, value }: { input: { age: number; set?: string }; value: PileRef[] }): PileRef[] {
    if (input.set !== "cities") return value;
    return [...value, CZ.deck(input.age)];
  },

  modAchievementTarget(ctx: Ctx, { value }: { value: number }): number {
    return value + citiesCfg(ctx).achievementTargetDelta;
  },

  modBonusScore(ctx: Ctx, { input, value }: { input: { seat: Seat }; value: number }): number {
    if (ctx.hasQuery("echoes.visibleBonusPoints")) return value;
    return value + visibleBonusPoints(ctx, input.seat);
  },

  modFlagFountainAchievements(ctx: Ctx, { input, value }: { input: { seat: Seat }; value: number }): number {
    if (!citiesCfg(ctx).achievements.flagsAndFountainsCount) return value;
    return value + flagFountainCounts(ctx, input.seat).total;
  },
};
