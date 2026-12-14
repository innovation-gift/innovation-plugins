import {
  cardOf,
  COLORS,
  hasDogmaEffects,
  isCardImplemented,
  isPileRef,
  subGameStateOf,
  visibleBonusPoints,
  visibleCardCount,
  Z,
  type Dest,
  type DrawPurpose,
  type ExchangeZone,
  type Source,
  type Splay,
  type TurnState,
} from "@innovation/card-sdk";
import type { CardId, Ctx, OpCtx, PileRef, Seat } from "@innovation/engine";
import {
  canIssueDecree,
  dispatchAfterDogmaNoShare,
  dispatchBeforeDecree,
  dispatchBeforeDemand,
  dispatchBeforeExecute,
  dispatchBeforeSharing,
  dispatchVictoryCheck,
  dispatchWouldDogma,
  dispatchWouldOp,
  getFigureSpec,
  isInKarmaGuard,
  withKarmaGuard,
  type VictoryVerdict,
} from "./karma.js";
import {
  achievableBoardColors,
  activeSeats,
  activeSeatsFrom,
  baseCfg,
  boardPile,
  canAuspice,
  canSplayPile,
  computeEffectiveHand,
  DECREE_IDS,
  decreesOf,
  emptyDecreeState,
  FIGURES_CARD_DATA,
  figuresCfg,
  FZ,
  hasFiguresDeckAtOrAbove,
  hasTopFigure,
  heldDecreesCount,
  highestTopOf,
  isEliminated,
  isF074Active,
  opponentsInTurnOrder,
  rawBoardIconCount,
  SIX_STANDARD_ICONS,
  topCardOf,
  topFiguresOf,
  type DecreeId,
  type DecreeState,
  type DogmaContextState,
  type F106PendingDrawsState,
  type FiguresSubGameFrame,
  type KarmaGuardState,
} from "./model.js";

interface DogmaEligibility {
  ok: boolean;
  card?: CardId;
  parley?: boolean;
  code?: string;
  params?: Record<string, unknown>;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isValidDecreeId(value: unknown): value is DecreeId {
  return typeof value === "string" && (DECREE_IDS as readonly string[]).includes(value);
}

function resolveDecreeEffect(ctx: OpCtx, seat: Seat, decreeId: DecreeId): void {
  const entryEpoch = subGameStateOf(ctx).epoch;
  switch (decreeId) {
    case "figures-expansion": {
      const splayable = COLORS.filter((c) => canSplayPile(ctx, seat, c, "up"));
      if (splayable.length === 0) return;
      const [color] =
        splayable.length === 1
          ? [splayable[0]!]
          : ctx.choose({
              seat,
              prompt: "figures.decree_expansion_splay",
              options: splayable.map((id) => ({ id })),
              min: 1,
              max: 1,
              ordered: false,
            });
      if (color) ctx.op("splay", { seat, color, direction: "up" });
      return;
    }
    case "figures-trade": {
      const age = Math.max(1, highestTopOf(ctx, seat));
      for (let i = 0; i < 3; i++) {
        if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
        ctx.op("draw", { seat, age, purpose: "draw" });
      }
      return;
    }
    case "figures-war": {
      const maxAge = baseCfg(ctx).ages.max;
      const minAge = ctx.store<boolean>("age0Introduced") ? 0 : 1;
      const options: Array<{ id: string }> = [];
      for (let v = minAge; v <= maxAge; v++) options.push({ id: String(v) });
      const [picked] = ctx.choose({
        seat,
        prompt: "figures.decree_war_value",
        options,
        min: 1,
        max: 1,
        ordered: false,
      });
      if (picked === undefined) return;
      const targetValue = Number(picked);
      for (const opp of opponentsInTurnOrder(ctx, seat)) {
        for (const color of COLORS) {
          if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
          const top = topCardOf(ctx, opp, color);
          if (top !== null && cardOf(ctx, top).value === targetValue) {
            ctx.op("return", { seat: opp, card: top, from: "board_top" });
          }
        }
      }
      return;
    }
    case "figures-rivalry": {
      const opps = opponentsInTurnOrder(ctx, seat);
      if (opps.length === 0) return;
      const [target] =
        opps.length === 1
          ? [opps[0]!]
          : ctx.choose({
              seat,
              prompt: "figures.decree_rivalry_opponent",
              options: opps.map((id) => ({ id })),
              min: 1,
              max: 1,
              ordered: false,
            });
      if (!target) return;
      const scoreCards = [...ctx.pile(Z.score(target)).cards];
      const returnCount = Math.min(3, scoreCards.length);
      if (returnCount > 0) {
        let toReturn: CardId[];
        if (scoreCards.length <= 3) {
          toReturn = scoreCards;
        } else {
          // Index + face-down age only so card identities in opponent's score pile never leak.
          const options = scoreCards.map((id, idx) => ({ id: `${idx}:age_${cardOf(ctx, id).age}` }));
          const picked = ctx.choose({
            seat,
            prompt: "figures.decree_rivalry_score",
            options,
            min: returnCount,
            max: returnCount,
            ordered: false,
          });
          toReturn = [];
          for (const opt of picked) {
            const idx = Number(opt.split(":")[0]);
            const card = scoreCards[idx];
            if (card !== undefined) toReturn.push(card);
          }
        }
        for (const card of toReturn) {
          if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
          ctx.op("return", { seat: target, card, from: "score" });
        }
      }
      for (const fig of topFiguresOf(ctx, target)) {
        if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
        ctx.op("return", { seat: target, card: fig, from: "board_top" });
      }
      return;
    }
    case "figures-advancement": {
      const age = highestTopOf(ctx, seat) + 2;
      ctx.op("draw", { seat, age, purpose: "draw" });
      return;
    }
  }
}

function opponentStandardAchieveDraw(ctx: Ctx, achiever: Seat): void {
  if (ctx.finished() || isInKarmaGuard(ctx)) return;
  const entryEpoch = subGameStateOf(ctx).epoch;
  for (const opp of opponentsInTurnOrder(ctx, achiever)) {
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
    if (isEliminated(ctx, opp)) continue;
    const age = ctx.query<number>("base.drawAge", { seat: opp });
    const set = hasFiguresDeckAtOrAbove(ctx, age) ? "figures" : "base";
    ctx.op("draw", { seat: opp, age, set, purpose: "draw" });
  }
}

function validateDecreeAction(ctx: Ctx, args: { seat: Seat; decreeId?: unknown }): DecreeId {
  ctx.invoke("base", "assertTurnAction", { seat: args.seat });
  if (!isValidDecreeId(args.decreeId)) {
    ctx.reject("INVALID_DECREE", { decreeId: String(args.decreeId) });
  }
  const hand = ctx.query<CardId[]>("base.effectiveHand", { seat: args.seat });
  if (!canIssueDecree(ctx, args.seat, args.decreeId, hand)) {
    ctx.reject("DECREE_NOT_ELIGIBLE", { decreeId: args.decreeId });
  }
  return args.decreeId;
}

interface AuspiceDogmaArgs {
  seat: Seat;
  color?: unknown;
  boardOwner?: unknown;
  auspice?: unknown;
  endorseCityColor?: unknown;
  endorseJunkCard?: unknown;
}

function validateAuspiceDogma(
  ctx: Ctx,
  args: AuspiceDogmaArgs,
): { color: string; boardOwner: Seat; card: CardId; parley: boolean } {
  ctx.invoke("base", "assertTurnAction", { seat: args.seat });
  const elig = ctx.slot<DogmaEligibility>("dogma.eligibility", {
    seat: args.seat,
    color: args.color,
    ...(args.boardOwner !== undefined ? { boardOwner: args.boardOwner } : {}),
  });
  if (!elig.ok || !elig.card) {
    ctx.reject(elig.code ?? "INVALID_DOGMA", elig.params as Record<string, never>);
  }
  const card = cardOf(ctx, elig.card);
  if (card.featuredIcon === null) {
    ctx.reject("NO_FEATURED_ICON", { card: elig.card });
  }
  if (!canAuspice(ctx, args.seat)) {
    ctx.reject("CANNOT_AUSPICE");
  }
  return {
    color: args.color as string,
    boardOwner: (args.boardOwner ?? args.seat) as Seat,
    card: elig.card,
    parley: Boolean(elig.parley),
  };
}

interface AchieveFromBoardArgs {
  seat: Seat;
  age?: unknown;
  fromBoardColor?: unknown;
}

function validateBoardAchieve(
  ctx: Ctx,
  args: AchieveFromBoardArgs,
): { color: string; card: CardId; age: number; required: number } {
  ctx.invoke("base", "assertTurnAction", { seat: args.seat });
  const color = args.fromBoardColor;
  if (typeof color !== "string" || !COLORS.includes(color)) {
    ctx.reject("INVALID_COLOR");
  }
  const allowed = achievableBoardColors(ctx, args.seat);
  if (!allowed.includes(color)) {
    ctx.reject("COLOR_NOT_ACHIEVABLE", { color });
  }
  const card = topCardOf(ctx, args.seat, color);
  if (card === null) {
    ctx.reject("NO_TOP_CARD", { color });
  }
  const age = cardOf(ctx, card).value;
  if (args.age !== undefined) {
    if (typeof args.age !== "number" || !Number.isSafeInteger(args.age) || args.age < 0) {
      ctx.reject("INVALID_AGE");
    }
    if (args.age !== age) {
      ctx.reject("BOARD_AGE_MISMATCH", { age });
    }
  }
  if (ctx.query<number>("base.achieveMaxAge", { seat: args.seat }) < age) {
    ctx.reject("TOP_CARD_TOO_LOW", { age });
  }
  const required = ctx.slot<number>("achieve.cost", { seat: args.seat, age });
  if (ctx.query<number>("base.scoreTotal", { seat: args.seat }) < required) {
    ctx.reject("SCORE_TOO_LOW", { age, required });
  }
  return { color, card, age, required };
}

function findSharedHandOwner(ctx: Ctx, seat: Seat, card: CardId): Seat | null {
  if (!isF074Active(ctx, seat)) return null;
  for (const opp of opponentsInTurnOrder(ctx, seat)) {
    if (ctx.pile(Z.hand(opp)).cards.includes(card)) return opp;
  }
  return null;
}

export const figuresRuleHandlers = {
  // -- Ops -----------------------------------------------------------------

  opFiguresPrepareSupply(ctx: OpCtx): void {
    const maxAge = baseCfg(ctx).ages.max;
    for (let age = 1; age <= maxAge; age++) {
      const ids = FIGURES_CARD_DATA.cards
        .filter((card) => card.age === age && card.id.startsWith("F"))
        .sort((a, b) => a.order - b.order || compareIds(a.id, b.id))
        .map((card) => card.id);
      for (const id of ids) ctx.spawn(id, FZ.deck(age));
      if (ids.length > 0) ctx.shuffle(FZ.deck(age));
    }
    if (figuresCfg(ctx).includeAge0) {
      ctx.op("introduceAge0Deck", {});
    }
  },

  opIntroduceAge0Deck(ctx: OpCtx): boolean {
    if (ctx.store<boolean>("age0Introduced")) return false;
    const ids = FIGURES_CARD_DATA.cards
      .filter((card) => card.age === 0 && card.id.startsWith("Z"))
      .sort((a, b) => a.order - b.order || compareIds(a.id, b.id))
      .map((card) => card.id);
    for (const id of ids) ctx.spawn(id, FZ.deck(0));
    if (ids.length > 0) ctx.shuffle(FZ.deck(0));
    ctx.setStore("age0Introduced", true);
    return true;
  },

  opFiguresShuffleDeck(ctx: OpCtx, args: { age: number }): boolean {
    const pile = FZ.deck(args.age);
    if (ctx.pile(pile).cards.length <= 1) return false;
    ctx.shuffle(pile);
    return true;
  },

  opIssueDecree(ctx: OpCtx, args: { seat: Seat; decreeId: DecreeId; junkHand?: boolean }): boolean {
    const { seat, decreeId } = args;
    const entryEpoch = subGameStateOf(ctx).epoch;
    dispatchBeforeDecree(ctx, { seat, decreeId });
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return false;

    if (args.junkHand !== false) {
      const hand = [...ctx.query<CardId[]>("base.effectiveHand", { seat })];
      for (const card of hand) {
        if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return false;
        ctx.op("junk", { seat, card, from: "hand" });
      }
    }
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return false;

    const current = decreesOf(ctx);
    const holder = current[decreeId];
    if (holder !== null && holder !== seat) {
      // Opponent holds the Decree: return it to supply without resolving its effect.
      ctx.setStore("decrees", { ...current, [decreeId]: null });
      return true;
    }

    resolveDecreeEffect(ctx, seat, decreeId);
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return true;
    if (holder === null && !isEliminated(ctx, seat)) {
      ctx.setStore("decrees", { ...decreesOf(ctx), [decreeId]: seat });
    }
    return true;
  },

  opFiguresReturnEliminatedDecrees(ctx: OpCtx, args: { seat: Seat }): void {
    const current = decreesOf(ctx);
    let changed = false;
    const next: DecreeState = { ...current };
    for (const id of DECREE_IDS) {
      if (next[id] === args.seat) {
        next[id] = null;
        changed = true;
      }
    }
    if (changed) ctx.setStore("decrees", next);
  },

  opFiguresEnterKarma(ctx: OpCtx): void {
    const g = ctx.store<KarmaGuardState>("karmaGuard");
    ctx.setStore("karmaGuard", { depth: g.depth + 1, writes: g.writes + 1 });
  },

  opFiguresExitKarma(ctx: OpCtx): void {
    const g = ctx.store<KarmaGuardState>("karmaGuard");
    ctx.setStore("karmaGuard", { depth: Math.max(0, g.depth - 1), writes: g.writes + 1 });
  },

  opFiguresPushDogmaContext(ctx: OpCtx, args: { card: CardId; featured: string | null }): void {
    const cur = ctx.store<DogmaContextState>("dogmaContext");
    ctx.setStore("dogmaContext", {
      stack: [...cur.stack, { card: args.card, featured: args.featured }],
      writes: cur.writes + 1,
    });
  },

  opFiguresPopDogmaContext(ctx: OpCtx): void {
    const cur = ctx.store<DogmaContextState>("dogmaContext");
    if (cur.stack.length === 0) return;
    ctx.setStore("dogmaContext", {
      stack: cur.stack.slice(0, -1),
      writes: cur.writes + 1,
    });
  },

  opFiguresPushF106Draw(ctx: OpCtx, args: { seat: Seat; card: CardId; ordinal: number }): void {
    const cur = ctx.store<F106PendingDrawsState>("f106PendingDraws");
    ctx.setStore("f106PendingDraws", {
      stack: [...cur.stack, { seat: args.seat, card: args.card, ordinal: args.ordinal }],
      writes: cur.writes + 1,
    });
  },

  opFiguresPopF106Draw(ctx: OpCtx): void {
    const cur = ctx.store<F106PendingDrawsState>("f106PendingDraws");
    if (cur.stack.length === 0) return;
    ctx.setStore("f106PendingDraws", {
      stack: cur.stack.slice(0, -1),
      writes: cur.writes + 1,
    });
  },

  opFiguresResetTurnState(ctx: OpCtx): void {
    if (ctx.store<number>("actionsStartedThisTurn") !== 0) ctx.setStore("actionsStartedThisTurn", 0);
    if (ctx.store<number>("actionsCompletedThisTurn") !== 0) ctx.setStore("actionsCompletedThisTurn", 0);
    for (const seat of ctx.seats()) {
      if (ctx.store<number>("tuckedThisTurn", seat) !== 0) ctx.setStore("tuckedThisTurn", 0, seat);
      if (ctx.store<number>("scoredThisTurn", seat) !== 0) ctx.setStore("scoredThisTurn", 0, seat);
    }
  },

  opFiguresIncActionsStarted(ctx: OpCtx): void {
    ctx.setStore("actionsStartedThisTurn", ctx.store<number>("actionsStartedThisTurn") + 1);
  },

  opFiguresCompleteAction(ctx: OpCtx): void {
    const started = ctx.store<number>("actionsStartedThisTurn");
    const completed = ctx.store<number>("actionsCompletedThisTurn");
    if (completed < started) {
      ctx.setStore("actionsCompletedThisTurn", started);
    }
    const g = ctx.store<KarmaGuardState>("karmaGuard");
    if (g.depth !== 0) {
      ctx.setStore("karmaGuard", { depth: 0, writes: g.writes + 1 });
    }
    const dc = ctx.store<DogmaContextState>("dogmaContext");
    if (dc.stack.length > 0) {
      ctx.setStore("dogmaContext", { stack: [], writes: dc.writes + 1 });
    }
    const f106 = ctx.store<F106PendingDrawsState>("f106PendingDraws");
    if (f106.stack.length > 0) {
      ctx.setStore("f106PendingDraws", { stack: [], writes: f106.writes + 1 });
    }
  },

  opFiguresIncTucked(ctx: OpCtx, args: { seat: Seat }): void {
    ctx.setStore("tuckedThisTurn", ctx.store<number>("tuckedThisTurn", args.seat) + 1, args.seat);
  },

  opFiguresIncScored(ctx: OpCtx, args: { seat: Seat }): void {
    ctx.setStore("scoredThisTurn", ctx.store<number>("scoredThisTurn", args.seat) + 1, args.seat);
  },

  opFiguresSubGamePush(ctx: OpCtx): void {
    const g = ctx.store<KarmaGuardState>("karmaGuard");
    const dc = ctx.store<DogmaContextState>("dogmaContext");
    const f106 = ctx.store<F106PendingDrawsState>("f106PendingDraws");
    const tuckedSnapshot: Record<Seat, number> = {};
    const scoredSnapshot: Record<Seat, number> = {};
    for (const seat of ctx.seats()) {
      tuckedSnapshot[seat] = ctx.store<number>("tuckedThisTurn", seat);
      scoredSnapshot[seat] = ctx.store<number>("scoredThisTurn", seat);
    }
    const frame: FiguresSubGameFrame = {
      decrees: { ...decreesOf(ctx) },
      actionsStartedThisTurn: ctx.store<number>("actionsStartedThisTurn"),
      actionsCompletedThisTurn: ctx.store<number>("actionsCompletedThisTurn"),
      tuckedThisTurn: tuckedSnapshot,
      scoredThisTurn: scoredSnapshot,
      karmaDepth: g.depth,
      dogmaContextStack: dc.stack.map((e) => ({ ...e })),
      f106PendingDraws: f106.stack.map((e) => ({ ...e })),
    };
    const stack = ctx.store<FiguresSubGameFrame[]>("subGameStack");
    ctx.setStore("subGameStack", [...stack, frame]);
    ctx.setStore("decrees", emptyDecreeState());
    ctx.setStore("actionsStartedThisTurn", 0);
    ctx.setStore("actionsCompletedThisTurn", 0);
    for (const seat of ctx.seats()) {
      if (ctx.store<number>("tuckedThisTurn", seat) !== 0) ctx.setStore("tuckedThisTurn", 0, seat);
      if (ctx.store<number>("scoredThisTurn", seat) !== 0) ctx.setStore("scoredThisTurn", 0, seat);
    }
    if (g.depth !== 0) ctx.setStore("karmaGuard", { depth: 0, writes: g.writes + 1 });
    if (dc.stack.length > 0) {
      ctx.setStore("dogmaContext", { stack: [], writes: dc.writes + 1 });
    }
    if (f106.stack.length > 0) {
      ctx.setStore("f106PendingDraws", { stack: [], writes: f106.writes + 1 });
    }
  },

  opFiguresSubGamePop(ctx: OpCtx): void {
    const stack = ctx.store<FiguresSubGameFrame[]>("subGameStack");
    if (stack.length === 0) return;
    const frame = stack[stack.length - 1]!;
    ctx.setStore("subGameStack", stack.slice(0, -1));
    ctx.setStore("decrees", frame.decrees);
    ctx.setStore("actionsStartedThisTurn", frame.actionsStartedThisTurn);
    ctx.setStore("actionsCompletedThisTurn", frame.actionsCompletedThisTurn);
    for (const seat of ctx.seats()) {
      ctx.setStore("tuckedThisTurn", frame.tuckedThisTurn[seat] ?? 0, seat);
      ctx.setStore("scoredThisTurn", frame.scoredThisTurn[seat] ?? 0, seat);
    }
    const g = ctx.store<KarmaGuardState>("karmaGuard");
    if (g.depth !== frame.karmaDepth) {
      ctx.setStore("karmaGuard", { depth: frame.karmaDepth, writes: g.writes + 1 });
    }
    const dc = ctx.store<DogmaContextState>("dogmaContext");
    ctx.setStore("dogmaContext", {
      stack: frame.dogmaContextStack.map((e) => ({ ...e })),
      writes: dc.writes + 1,
    });
    const f106 = ctx.store<F106PendingDrawsState>("f106PendingDraws");
    ctx.setStore("f106PendingDraws", {
      stack: frame.f106PendingDraws.map((e) => ({ ...e })),
      writes: f106.writes + 1,
    });
  },

  // -- Actions & Validators ------------------------------------------------

  valDecree(ctx: Ctx, args: { seat: Seat; decreeId?: unknown }): void {
    validateDecreeAction(ctx, args);
  },

  actDecree(ctx: Ctx, args: { seat: Seat; decreeId?: unknown }): void {
    const decreeId = validateDecreeAction(ctx, args);
    ctx.op("spendAction");
    ctx.op("issueDecree", { seat: args.seat, decreeId, junkHand: true });
    if (!ctx.finished()) ctx.invoke("base", "finishAction");
  },

  // -- Slot Override (`dogma.eligibility`) ---------------------------------

  slotDogmaEligibility(
    ctx: Ctx,
    input: { seat: Seat; color: string; boardOwner?: Seat },
  ): DogmaEligibility {
    const owner = input.boardOwner ?? input.seat;
    if (typeof owner !== "string" || !ctx.seats().includes(owner) || isEliminated(ctx, owner)) {
      return { ok: false, code: "INVALID_BOARD_OWNER" };
    }
    if (typeof input.color !== "string" || !COLORS.includes(input.color)) {
      return { ok: false, code: "INVALID_COLOR" };
    }
    let parley = false;
    if (owner !== input.seat) {
      const allowedByF101 = hasTopFigure(ctx, input.seat, "F101");
      const allowedByF020 = input.color === "blue" && hasTopFigure(ctx, input.seat, "F020");
      if (!allowedByF101 && !allowedByF020) {
        if (!ctx.query<boolean>("base.isDistant", { a: input.seat, b: owner })) {
          return { ok: false, code: "INVALID_BOARD_OWNER" };
        }
        if (ctx.query<CardId[]>("base.effectiveHand", { seat: input.seat }).length === 0) {
          return { ok: false, code: "PARLEY_EMPTY_HAND" };
        }
        parley = true;
      }
    }
    const top = topCardOf(ctx, owner, input.color);
    if (top === null) return { ok: false, code: "NO_TOP_CARD", params: { color: input.color } };
    if (!hasDogmaEffects(cardOf(ctx, top))) {
      return { ok: false, code: "NO_DOGMA_EFFECTS", params: { card: top } };
    }
    if (!isCardImplemented(ctx, top)) return { ok: false, code: "UNIMPLEMENTED_CARD", params: { card: top } };
    return parley ? { ok: true, card: top, parley: true } : { ok: true, card: top };
  },

  // -- Legal Contributor ---------------------------------------------------

  legal(ctx: Ctx, input: { seat: Seat }): unknown[] {
    const { seat } = input;
    if (isEliminated(ctx, seat)) return [];
    const turn = ctx.store<TurnState>("turn");
    if (turn.phase !== "playing" || ctx.seats()[turn.active] !== seat || turn.actionsRemaining <= 0) {
      return [];
    }

    const out: unknown[] = [];

    // 1. Decrees
    const hand = ctx.query<CardId[]>("base.effectiveHand", { seat });
    for (const decreeId of DECREE_IDS) {
      if (canIssueDecree(ctx, seat, decreeId, hand)) {
        out.push({ type: "decree", seat, decreeId });
      }
    }

    // 2. Board-color standard achievements (F019 / F036 / F058)
    const maxAchAge = ctx.query<number>("base.achieveMaxAge", { seat });
    const score = ctx.query<number>("base.scoreTotal", { seat });
    for (const color of achievableBoardColors(ctx, seat)) {
      const top = topCardOf(ctx, seat, color);
      if (top === null) continue;
      const age = cardOf(ctx, top).value;
      if (maxAchAge < age) continue;
      const required = ctx.slot<number>("achieve.cost", { seat, age });
      if (score < required) continue;
      out.push({ type: "achieve", seat, age, fromBoardColor: color, required });
    }

    // 3. Meld from opponent's hand when F074 is active
    if (isF074Active(ctx, seat)) {
      for (const opp of opponentsInTurnOrder(ctx, seat)) {
        for (const card of ctx.pile(Z.hand(opp)).cards) {
          out.push({ type: "meld", seat, card });
        }
      }
    }

    // 4. Auspice dogma on own board + Cross-board dogma (F020 / F101)
    const auspiceOk = canAuspice(ctx, seat);
    if (auspiceOk) {
      for (const color of COLORS) {
        const elig = ctx.slot<DogmaEligibility>("dogma.eligibility", { seat, color });
        if (elig.ok && elig.card && cardOf(ctx, elig.card).featuredIcon !== null) {
          out.push({ type: "dogma", seat, color, card: elig.card, auspice: true });
        }
      }
    }
    const crossColors = hasTopFigure(ctx, seat, "F101")
      ? COLORS
      : hasTopFigure(ctx, seat, "F020")
        ? (["blue"] as const)
        : [];
    if (crossColors.length > 0) {
      for (const opp of opponentsInTurnOrder(ctx, seat)) {
        for (const color of crossColors) {
          const elig = ctx.slot<DogmaEligibility>("dogma.eligibility", { seat, color, boardOwner: opp });
          if (!elig.ok || !elig.card || elig.parley) continue;
          out.push({ type: "dogma", seat, color, boardOwner: opp, card: elig.card });
          if (auspiceOk && cardOf(ctx, elig.card).featuredIcon !== null) {
            out.push({ type: "dogma", seat, color, boardOwner: opp, card: elig.card, auspice: true });
          }
        }
      }
    }
    if (auspiceOk && hand.length > 0) {
      for (const opp of opponentsInTurnOrder(ctx, seat)) {
        if (!ctx.query<boolean>("base.isDistant", { a: seat, b: opp })) continue;
        for (const color of COLORS) {
          const elig = ctx.slot<DogmaEligibility>("dogma.eligibility", { seat, color, boardOwner: opp });
          if (!elig.ok || !elig.card || !elig.parley) continue;
          if (cardOf(ctx, elig.card).featuredIcon !== null) {
            out.push({ type: "dogma", seat, color, boardOwner: opp, card: elig.card, auspice: true, parley: true });
          }
        }
      }
    }

    return out;
  },

  // -- Action Interceptors -------------------------------------------------

  valAuspiceDogma(ctx: Ctx, { args }: { args: AuspiceDogmaArgs }) {
    if (args.endorseCityColor !== undefined || args.endorseJunkCard !== undefined) {
      if (!ctx.hasOp("citiesMarkEndorsed")) ctx.reject("ENDORSE_NOT_ENABLED");
      return { action: "pass" };
    }
    if (args.auspice === undefined) return { action: "pass" };
    if (typeof args.auspice !== "boolean") ctx.reject("INVALID_AUSPICE");
    if (!args.auspice) return { action: "pass" };
    validateAuspiceDogma(ctx, args);
    return { action: "replace", result: null };
  },

  intAuspiceDogma(ctx: Ctx, { args }: { args: AuspiceDogmaArgs }) {
    if (args.endorseCityColor !== undefined || args.endorseJunkCard !== undefined) {
      if (!ctx.hasOp("citiesMarkEndorsed")) ctx.reject("ENDORSE_NOT_ENABLED");
      return { action: "pass" };
    }
    if (args.auspice === undefined) return { action: "pass" };
    if (typeof args.auspice !== "boolean") ctx.reject("INVALID_AUSPICE");
    if (!args.auspice) return { action: "pass" };
    const v = validateAuspiceDogma(ctx, args);
    ctx.op("spendAction");
    if (v.parley && !ctx.invoke<boolean>("base", "payParleyDogma", { seat: args.seat, card: v.card })) {
      if (!ctx.finished()) ctx.invoke("base", "finishAction");
      return { action: "replace", result: null };
    }
    ctx.invoke("base", "runDogma", {
      seat: args.seat,
      color: v.color,
      card: v.card,
      boardOwner: v.boardOwner,
      foreseen: false,
      endorsed: false,
      auspice: true,
    });
    if (!ctx.finished()) ctx.invoke("base", "finishAction");
    return { action: "replace", result: null };
  },

  valAchieveFromBoard(ctx: Ctx, { args }: { args: AchieveFromBoardArgs }) {
    if (args.fromBoardColor === undefined) return { action: "pass" };
    if ((args as { fromSafeIndex?: unknown }).fromSafeIndex !== undefined) {
      ctx.reject("CONFLICTING_ACHIEVE_SOURCE");
    }
    validateBoardAchieve(ctx, args);
    return { action: "replace", result: null };
  },

  intAchieveFromBoard(ctx: Ctx, { args }: { args: AchieveFromBoardArgs }) {
    if (args.fromBoardColor === undefined) return { action: "pass" };
    if ((args as { fromSafeIndex?: unknown }).fromSafeIndex !== undefined) {
      ctx.reject("CONFLICTING_ACHIEVE_SOURCE");
    }
    const v = validateBoardAchieve(ctx, args);
    ctx.op("spendAction");
    ctx.op("achieveCard", { seat: args.seat, card: v.card, from: "board_top", owner: args.seat, fromAction: true });
    if (!ctx.finished()) ctx.invoke("base", "finishAction");
    return { action: "replace", result: null };
  },

  valMeldFromSharedHand(ctx: Ctx, { args }: { args: { seat: Seat; card?: unknown } }) {
    if (typeof args.card !== "string") return { action: "pass" };
    if (ctx.pile(Z.hand(args.seat)).cards.includes(args.card)) return { action: "pass" };
    const owner = findSharedHandOwner(ctx, args.seat, args.card);
    if (owner === null) return { action: "pass" };
    ctx.invoke("base", "assertTurnAction", { seat: args.seat });
    return { action: "replace", result: null };
  },

  intMeldFromSharedHand(ctx: Ctx, { args }: { args: { seat: Seat; card?: unknown } }) {
    if (typeof args.card !== "string") return { action: "pass" };
    if (ctx.pile(Z.hand(args.seat)).cards.includes(args.card)) return { action: "pass" };
    const owner = findSharedHandOwner(ctx, args.seat, args.card);
    if (owner === null) return { action: "pass" };
    ctx.invoke("base", "assertTurnAction", { seat: args.seat });
    ctx.op("spendAction");
    ctx.op("meld", { seat: args.seat, card: args.card, from: "hand", owner, fromAction: true });
    if (!ctx.finished()) ctx.invoke("base", "finishAction");
    return { action: "replace", result: null };
  },

  // -- Queries & Modifiers -------------------------------------------------

  qDogmaModifiersExclusive(ctx: Ctx): boolean {
    return figuresCfg(ctx).dogma.modifiers.exclusive;
  },

  qCanAuspice(ctx: Ctx, input: { seat: Seat }): boolean {
    return canAuspice(ctx, input.seat);
  },

  qDecrees(ctx: Ctx): DecreeState {
    return decreesOf(ctx);
  },

  modDeckForCard(_ctx: Ctx, { input, value }: { input: { set: string; age: number }; value: PileRef }): PileRef {
    return input.set === "figures" ? FZ.deck(input.age) : value;
  },

  modDecksForAge(
    ctx: Ctx,
    { input, value }: { input: { age: number; set?: string }; value: PileRef[] },
  ): PileRef[] {
    if (input.age === 0) {
      if (ctx.store<boolean>("age0Introduced") && (input.set === undefined || input.set === "figures")) {
        return [...value, FZ.deck(0)];
      }
      return value;
    }
    if (input.set === "figures") return [...value, FZ.deck(input.age)];
    return value;
  },

  modAchievementTarget(ctx: Ctx, { value }: { value: number }): number {
    return value + figuresCfg(ctx).achievementTargetDelta;
  },

  modIconCount(
    ctx: Ctx,
    { input, value }: { input: { seat: Seat; icon: string }; value: number },
  ): number {
    const { seat, icon } = input;
    if (isEliminated(ctx, seat)) return value;
    let total = value;
    // F002: each Castle on own board provides +1 Castle and +1 Factory.
    if ((icon === "castle" || icon === "factory") && hasTopFigure(ctx, seat, "F002")) {
      total += rawBoardIconCount(ctx, seat, "castle");
    }
    // F026: each 2 Castle on own board provides +1 of every other standard icon type on board.
    if (icon !== "castle" && SIX_STANDARD_ICONS.includes(icon) && hasTopFigure(ctx, seat, "F026")) {
      if (rawBoardIconCount(ctx, seat, icon) > 0) {
        total += Math.floor(rawBoardIconCount(ctx, seat, "castle") / 2);
      }
    }
    // F060: each Crown on own board provides +2 Crown.
    if (icon === "crown" && hasTopFigure(ctx, seat, "F060")) {
      total += rawBoardIconCount(ctx, seat, "crown") * 2;
    }
    // F064: each Bulb on own board provides +1 Bulb and +1 Clock.
    if ((icon === "bulb" || icon === "clock") && hasTopFigure(ctx, seat, "F064")) {
      total += rawBoardIconCount(ctx, seat, "bulb");
    }
    // F073: each card in hand provides +1 of every standard icon type on own board.
    if (SIX_STANDARD_ICONS.includes(icon) && hasTopFigure(ctx, seat, "F073")) {
      if (rawBoardIconCount(ctx, seat, icon) > 0) {
        total += computeEffectiveHand(ctx, seat).length;
      }
    }
    return total;
  },

  modScoreTotal(ctx: Ctx, { input, value }: { input: { seat: Seat }; value: number }): number {
    const { seat } = input;
    if (isEliminated(ctx, seat)) return value;
    let total = value;
    // Add visible bonus points only when neither Echoes nor Cities already adds them.
    if (!ctx.hasQuery("echoes.visibleBonusPoints") && !ctx.hasQuery("cities.flagFountainCount")) {
      total += visibleBonusPoints(ctx, seat);
    }
    // F002 on an opponent's board: each Castle on seat's board subtracts 1 point.
    for (const opp of opponentsInTurnOrder(ctx, seat)) {
      if (hasTopFigure(ctx, opp, "F002")) {
        total -= ctx.query<number>("base.iconCount", { seat, icon: "castle" });
      }
    }
    // F003: +1 per card in hand.
    if (hasTopFigure(ctx, seat, "F003")) {
      total += computeEffectiveHand(ctx, seat).length;
    }
    // F014: +1 per Castle on board.
    if (hasTopFigure(ctx, seat, "F014")) {
      total += ctx.query<number>("base.iconCount", { seat, icon: "castle" });
    }
    // F030: +1 per visible card on board.
    if (hasTopFigure(ctx, seat, "F030")) {
      for (const color of COLORS) total += visibleCardCount(ctx, seat, color);
    }
    // F039: each card in hand counts as part of score pile.
    if (hasTopFigure(ctx, seat, "F039")) {
      for (const id of computeEffectiveHand(ctx, seat)) total += cardOf(ctx, id).age;
    }
    // F049: each Factory on board provides +1 per achievement seat has.
    if (hasTopFigure(ctx, seat, "F049")) {
      const factories = ctx.query<number>("base.iconCount", { seat, icon: "factory" });
      if (factories > 0) {
        total += factories * ctx.query<number>("base.achievementCount", { seat });
      }
    }
    // F081: each Clock provides clockCount additional points (clock^2).
    if (hasTopFigure(ctx, seat, "F081")) {
      const clocks = ctx.query<number>("base.iconCount", { seat, icon: "clock" });
      total += clocks * clocks;
    }
    // F093: each valued card in junk counts as being in score pile.
    if (hasTopFigure(ctx, seat, "F093")) {
      const maxAge = baseCfg(ctx).ages.max;
      for (let age = 1; age <= maxAge; age++) {
        for (const id of ctx.pile(Z.junk(age)).cards) {
          total += cardOf(ctx, id).age;
        }
      }
    }
    return Math.max(0, total);
  },

  modAchievementCount(ctx: Ctx, { input, value }: { input: { seat: Seat }; value: number }): number {
    const { seat } = input;
    if (isEliminated(ctx, seat)) return value;
    let total = value + heldDecreesCount(ctx, seat);
    // F044: each color splayed right on only seat's board counts as an achievement.
    if (hasTopFigure(ctx, seat, "F044")) {
      const opps = opponentsInTurnOrder(ctx, seat);
      for (const color of COLORS) {
        if (boardPile(ctx, seat, color).splay !== "right") continue;
        if (opps.every((opp) => boardPile(ctx, opp, color).splay !== "right")) total++;
      }
    }
    // F066: each 7 Leaf on board counts as an achievement.
    if (hasTopFigure(ctx, seat, "F066")) {
      total += Math.floor(ctx.query<number>("base.iconCount", { seat, icon: "leaf" }) / 7);
    }
    // F071: each standard icon type on board with >= 2x every opponent's count.
    if (hasTopFigure(ctx, seat, "F071")) {
      const opps = opponentsInTurnOrder(ctx, seat);
      for (const icon of SIX_STANDARD_ICONS) {
        const mine = ctx.query<number>("base.iconCount", { seat, icon });
        if (mine <= 0) continue;
        if (opps.every((opp) => mine >= 2 * ctx.query<number>("base.iconCount", { seat: opp, icon }))) {
          total++;
        }
      }
    }
    // F082: each different value > 6 in score pile counts as an achievement.
    if (hasTopFigure(ctx, seat, "F082")) {
      const vals = new Set<number>();
      for (const id of ctx.pile(Z.score(seat)).cards) {
        const v = cardOf(ctx, id).age;
        if (v > 6) vals.add(v);
      }
      if (hasTopFigure(ctx, seat, "F039")) {
        for (const id of computeEffectiveHand(ctx, seat)) {
          const v = cardOf(ctx, id).age;
          if (v > 6) vals.add(v);
        }
      }
      if (hasTopFigure(ctx, seat, "F093")) {
        const maxAge = baseCfg(ctx).ages.max;
        for (let age = 7; age <= maxAge; age++) {
          if (ctx.pile(Z.junk(age)).cards.length > 0) vals.add(age);
        }
      }
      total += vals.size;
    }
    // F086: each 2 Person on board counts as an achievement.
    if (hasTopFigure(ctx, seat, "F086")) {
      total += Math.floor(ctx.query<number>("base.iconCount", { seat, icon: "person" }) / 2);
    }
    return total;
  },

  modAchieveMaxAge(ctx: Ctx, { input, value }: { input: { seat: Seat }; value: number }): number {
    if (isEliminated(ctx, input.seat) || !hasTopFigure(ctx, input.seat, "F010")) return value;
    let unsplayed = 0;
    for (const color of COLORS) {
      const pile = boardPile(ctx, input.seat, color);
      if (pile.cards.length > 0 && pile.splay === "none") unsplayed++;
    }
    return value + unsplayed;
  },

  modAchieveCost(
    ctx: Ctx,
    { input, value }: { input: { seat: Seat; age: number }; value: number },
  ): number {
    if (isEliminated(ctx, input.seat) || !hasTopFigure(ctx, input.seat, "F048")) return value;
    const matching = computeEffectiveHand(ctx, input.seat).filter((id) => cardOf(ctx, id).age === input.age).length;
    return Math.max(0, value - matching * 10);
  },

  modSpecialAchievementDelta(ctx: Ctx, { input, value }: { input: { seat: Seat }; value: number }): number {
    if (isEliminated(ctx, input.seat) || !hasTopFigure(ctx, input.seat, "F090")) return value;
    return value + 1;
  },

  modEffectiveHand(ctx: Ctx, { input, value }: { input: { seat: Seat }; value: CardId[] }): CardId[] {
    if (!isF074Active(ctx, input.seat)) return value;
    const out = [...value];
    for (const opp of opponentsInTurnOrder(ctx, input.seat)) {
      for (const id of ctx.pile(Z.hand(opp)).cards) {
        if (!out.includes(id)) out.push(id);
      }
    }
    return out;
  },

  modBookkeepingChanges(ctx: Ctx, { value }: { value: number }): number {
    return (
      value +
      ctx.store<KarmaGuardState>("karmaGuard").writes +
      ctx.store<DogmaContextState>("dogmaContext").writes +
      ctx.store<F106PendingDrawsState>("f106PendingDraws").writes
    );
  },

  // -- Hooks ---------------------------------------------------------------

  onPrepareSupply(ctx: Ctx): void {
    ctx.op("figuresPrepareSupply", {});
  },

  onTurnStart(ctx: Ctx): void {
    ctx.op("figuresResetTurnState", {});
  },

  onWhenMeld(
    ctx: Ctx,
    input: { seat: Seat; card: CardId; startEpoch?: number },
  ): void {
    if (ctx.finished()) return;
    if (input.startEpoch !== undefined && subGameStateOf(ctx).epoch !== input.startEpoch) return;
    const spec = getFigureSpec(input.card);
    if (!spec) return;
    for (const k of spec.karmas) {
      if (k.kind !== "when_meld") continue;
      if (ctx.finished()) return;
      if (input.startEpoch !== undefined && subGameStateOf(ctx).epoch !== input.startEpoch) return;
      withKarmaGuard(ctx, false, () => k.run(ctx, input.seat));
    }
  },

  onBeforeDogma(
    ctx: Ctx,
    payload: {
      input: {
        seat: Seat;
        color: string;
        card: CardId;
        boardOwner: Seat;
        featured: string | null;
        endorsed: boolean;
        auspice: boolean;
        foreseen: boolean;
      };
      value: {
        cancel?: boolean;
        seat: Seat;
        color: string;
        card: CardId;
        boardOwner: Seat;
        valueDelta?: number;
        soleMajoritySeat?: Seat | null;
      };
    },
  ) {
    const { input, value } = payload;
    if (value.cancel) return value;
    const featured = cardOf(ctx, value.card).featuredIcon;
    const res = dispatchWouldDogma(ctx, {
      seat: value.seat,
      color: value.color,
      card: value.card,
      boardOwner: value.boardOwner,
      featured,
      endorsed: input.endorsed,
      auspice: input.auspice,
      foreseen: input.foreseen,
    });
    if (res.cancel || ctx.finished()) {
      return { ...value, cancel: true };
    }
    ctx.op("figuresPushDogmaContext", { card: value.card, featured });
    return {
      ...value,
      ...(res.valueDelta > 0 ? { valueDelta: (value.valueDelta ?? 0) + res.valueDelta } : {}),
      ...(res.soleMajoritySeat !== null ? { soleMajoritySeat: res.soleMajoritySeat } : {}),
    };
  },

  onBeforeSharingEligibility(
    ctx: Ctx,
    payload: {
      input: {
        seat: Seat;
        card: CardId;
        featured: string | null;
        auspice?: boolean;
        soleMajoritySeat?: Seat | null;
        mode?: string;
        boardOwner?: Seat;
        color?: string;
      };
      value: {
        mine: number;
        opponents: Array<{ seat: Seat; icons: number; forceShare?: boolean }>;
      };
    },
  ) {
    const { input, value } = payload;
    let mine = value.mine;
    const opponents = value.opponents.map((o) => ({ ...o }));

    // 1. Auspice icon comparison
    if (input.auspice && input.featured !== null) {
      const mode = figuresCfg(ctx).auspice.mode;
      if (mode === "add_person") {
        mine += ctx.query<number>("base.iconCount", { seat: input.seat, icon: "person" });
        for (const opp of opponents) {
          opp.icons += ctx.query<number>("base.iconCount", { seat: opp.seat, icon: "person" });
        }
      } else {
        mine = ctx.query<number>("base.iconCount", { seat: input.seat, icon: "person" });
        for (const opp of opponents) {
          opp.icons = ctx.query<number>("base.iconCount", { seat: opp.seat, icon: "person" });
        }
      }
    }

    // 2. Apply soleMajoritySeat before checking F009 so sharing eligibility is exact.
    if (input.soleMajoritySeat === input.seat) {
      const maxOpp = opponents.reduce((m, o) => Math.max(m, o.icons), 0);
      mine = Math.max(mine, maxOpp + 1);
    } else if (input.soleMajoritySeat != null) {
      for (const opp of opponents) {
        if (opp.seat === input.soleMajoritySeat) {
          opp.icons = Math.max(opp.icons, mine + 1);
        }
      }
    }

    // 3. Dispatch before_sharing karmas (F009).
    const ev = {
      seat: input.seat,
      card: input.card,
      featured: input.featured,
      auspice: Boolean(input.auspice),
      soleMajoritySeat: input.soleMajoritySeat ?? null,
      mine,
      opponents,
    };
    dispatchBeforeSharing(ctx, ev);

    return { mine: ev.mine, opponents: ev.opponents };
  },

  onBeforeDemandAgainst(
    ctx: Ctx,
    payload: {
      input: { card: CardId; ordinal: number; actor: Seat; activator: Seat };
      value: { skip?: boolean };
    },
  ) {
    if (payload.value.skip) return payload.value;
    const res = dispatchBeforeDemand(ctx, payload.input);
    return res.skip ? { ...payload.value, skip: true } : payload.value;
  },

  onBeforeExecuteEffect(
    ctx: Ctx,
    payload: {
      input: {
        card: CardId;
        ordinal: number;
        actor: Seat;
        activator: Seat;
        demand: boolean;
        sharing: boolean;
        repeatCopy?: boolean;
        resumed?: boolean;
      };
      value: { skip?: boolean; extraRepeats?: number; valueDelta?: number };
    },
  ) {
    if (payload.value.skip) return payload.value;
    const beforeF106Len = ctx.store<F106PendingDrawsState>("f106PendingDraws").stack.length;
    const res = dispatchBeforeExecute(ctx, {
      ...payload.input,
      repeatCopy: Boolean(payload.input.repeatCopy),
      resumed: Boolean(payload.input.resumed),
    });
    if (res.skip) {
      while (ctx.store<F106PendingDrawsState>("f106PendingDraws").stack.length > beforeF106Len) {
        ctx.op("figuresPopF106Draw", {});
      }
    }
    return {
      ...payload.value,
      ...(res.skip ? { skip: true } : {}),
      ...(res.extraRepeats > 0 ? { extraRepeats: (payload.value.extraRepeats ?? 0) + res.extraRepeats } : {}),
      ...(res.valueDelta > 0 ? { valueDelta: (payload.value.valueDelta ?? 0) + res.valueDelta } : {}),
    };
  },

  onAfterExecuteRepeats(
    ctx: Ctx,
    input: { card: CardId; ordinal: number; actor: Seat; activator: Seat },
  ): void {
    if (ctx.finished()) return;
    const pending = ctx.store<F106PendingDrawsState>("f106PendingDraws").stack;
    const top = pending[pending.length - 1];
    if (!top || top.seat !== input.actor || top.card !== input.card || top.ordinal !== input.ordinal) return;
    ctx.op("figuresPopF106Draw", {});
    if (isEliminated(ctx, top.seat) || ctx.finished()) return;
    withKarmaGuard(ctx, false, () => {
      ctx.op("draw", { seat: top.seat, age: 11, purpose: "draw" });
    });
  },

  onAfterDogma(
    ctx: Ctx,
    input: { seat: Seat; color: string; card: CardId; anyOpponentShared: boolean; aborted: boolean },
  ): void {
    if (!ctx.finished() && !input.aborted && !input.anyOpponentShared) {
      dispatchAfterDogmaNoShare(ctx, { activator: input.seat, color: input.color, card: input.card });
    }
    if (!ctx.finished()) {
      ctx.op("figuresPopDogmaContext", {});
    }
  },

  onAfterAction(ctx: Ctx, input: { seat: Seat | null }): void {
    if (ctx.finished()) return;
    const entryEpoch = subGameStateOf(ctx).epoch;
    ctx.op("figuresCompleteAction", {});

    // Fading: active seat clockwise, each player with >1 top Figure fades until <=1 unless F085 is top.
    const order = input.seat !== null ? activeSeatsFrom(ctx, input.seat) : activeSeats(ctx);
    for (const seat of order) {
      for (;;) {
        if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
        if (isEliminated(ctx, seat)) break;
        if (hasTopFigure(ctx, seat, "F085")) break;
        const figs = topFiguresOf(ctx, seat);
        if (figs.length <= 1) break;
        const [picked] = ctx.choose({
          seat,
          prompt: "figures.fade_pick",
          options: figs.map((id) => ({ id })),
          min: 1,
          max: 1,
          ordered: false,
        });
        const card = picked ?? figs[0]!;
        const scored = withKarmaGuard(ctx, false, () =>
          ctx.op<boolean>("score", { seat, card, from: "board_top", owner: seat }),
        );
        if (!scored) break;
      }
    }
  },

  onEliminate(ctx: Ctx, input: { seat: Seat }): void {
    ctx.op("figuresReturnEliminatedDecrees", { seat: input.seat });
  },

  onVictoryCheck(ctx: Ctx, payload: { value: VictoryVerdict }): VictoryVerdict {
    return dispatchVictoryCheck(ctx, payload.value);
  },

  onSharedHandVisibility(
    ctx: Ctx,
    input: { zone: string; seat?: Seat; viewer: Seat | null },
  ): { cards?: boolean; count?: boolean } | null {
    if (input.zone !== "hand") return null;
    if (input.seat === undefined || input.viewer === null || input.seat === input.viewer) return null;
    if (isEliminated(ctx, input.seat)) return null;
    if (!isF074Active(ctx, input.viewer)) return null;
    return { cards: true };
  },

  // -- Op Interceptors (`instead`) -----------------------------------------

  intOpDraw(
    ctx: Ctx,
    { args }: { args: { seat: Seat; age: number; set?: string; purpose?: DrawPurpose; to?: PileRef } },
  ) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };

    const predictDraw = () => {
      const predictedSet =
        args.set !== undefined
          ? args.set
          : args.purpose === "share" && hasFiguresDeckAtOrAbove(ctx, args.age)
            ? "figures"
            : undefined;
      const picked = ctx.slot<{ deck: PileRef; age: number } | null>("draw.selectDeck", {
        seat: args.seat,
        age: args.age,
        purpose: args.purpose ?? "draw",
        ...(predictedSet !== undefined ? { set: predictedSet } : {}),
      });
      const resolvedAge = picked !== null ? picked.age : args.age;
      const isFigureDraw =
        picked !== null ? picked.deck.zone === "figuresDeck" && picked.age >= 1 : predictedSet === "figures";
      return { resolvedAge, isFigureDraw };
    };

    if (args.purpose === "action") {
      const pred = predictDraw();
      const actRes = dispatchWouldOp(ctx, {
        op: "draw_action",
        actor: args.seat,
        age: pred.resolvedAge,
        purpose: "action",
        set: args.set,
        isFigureDraw: pred.isFigureDraw,
        to: args.to,
      });
      if (actRes.cancelled) return { action: "replace", result: actRes.result ?? null };
    }

    const pred2 = predictDraw();
    const drawRes = dispatchWouldOp(ctx, {
      op: "draw",
      actor: args.seat,
      age: pred2.resolvedAge,
      purpose: args.purpose ?? "draw",
      set: args.set,
      isFigureDraw: pred2.isFigureDraw,
      to: args.to,
    });
    if (drawRes.cancelled) return { action: "replace", result: drawRes.result ?? null };

    // Share-bonus replacement: draw a Figure if available, otherwise fall back to base.
    if (args.purpose === "share" && args.set === undefined && hasFiguresDeckAtOrAbove(ctx, args.age)) {
      const drawn = withKarmaGuard(ctx, false, () =>
        ctx.op<CardId | null>("draw", { ...args, set: "figures" }),
      );
      return { action: "replace", result: drawn };
    }

    return { action: "pass" };
  },

  intOpMeld(
    ctx: Ctx,
    { args }: { args: { seat: Seat; card: CardId; from?: Source; owner?: Seat; fromAction?: boolean } },
  ) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "meld",
      actor: args.seat,
      card: args.card,
      from: args.from ?? "hand",
      owner: args.owner ?? args.seat,
      fromAction: Boolean(args.fromAction),
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  intOpTuck(
    ctx: Ctx,
    { args }: { args: { seat: Seat; card: CardId; from?: Source; owner?: Seat } },
  ) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "tuck",
      actor: args.seat,
      card: args.card,
      from: args.from ?? "hand",
      owner: args.owner ?? args.seat,
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  intOpScore(
    ctx: Ctx,
    { args }: { args: { seat: Seat; card: CardId; from?: Source; owner?: Seat; revealed?: boolean } },
  ) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "score",
      actor: args.seat,
      card: args.card,
      from: args.from ?? "hand",
      owner: args.owner ?? args.seat,
      revealed: args.revealed,
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  intOpReturn(ctx: Ctx, { args }: { args: { seat?: Seat; card: CardId; from?: Source } }) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    const from = args.from ?? "hand";
    const actor = args.seat ?? (isPileRef(from) ? from.seat : undefined);
    if (!actor) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "return",
      actor,
      card: args.card,
      from,
      owner: actor,
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  intOpTransfer(
    ctx: Ctx,
    {
      args,
    }: {
      args: { from: Seat; to: Seat; card: CardId; source: Source; dest: Dest; at?: "top" | "bottom" };
    },
  ) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "transfer",
      actor: args.from,
      card: args.card,
      from: args.source,
      owner: args.from,
      transferFrom: args.from,
      transferTo: args.to,
      transferDest: args.dest,
      transferAt: args.at,
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  intOpJunk(ctx: Ctx, { args }: { args: { seat?: Seat; card: CardId; from?: Source } }) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    const from = args.from ?? "hand";
    const actor = args.seat ?? (isPileRef(from) ? from.seat : undefined);
    if (!actor) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "junk",
      actor,
      card: args.card,
      from,
      owner: actor,
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  intOpSplay(
    ctx: Ctx,
    { args }: { args: { seat: Seat; color: string; direction: Splay; actor?: Seat } },
  ) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    if (!canSplayPile(ctx, args.seat, args.color, args.direction)) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "splay",
      actor: args.actor ?? args.seat,
      owner: args.seat,
      splayColor: args.color,
      splayDirection: args.direction,
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  intOpExchange(
    ctx: Ctx,
    {
      args,
    }: {
      args: {
        a: Seat;
        zoneA: ExchangeZone;
        cardsA: CardId[];
        b: Seat;
        zoneB: ExchangeZone;
        cardsB: CardId[];
      };
    },
  ) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    if (args.cardsA.length === 0 && args.cardsB.length === 0) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "exchange",
      actor: args.a,
      exchangeArgs: args,
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  intOpAchieve(ctx: Ctx, { args }: { args: { seat: Seat; age: number } }) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    if (ctx.pile(Z.pool(args.age)).cards.length === 0) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "achieve",
      actor: args.seat,
      age: args.age,
      isStandardAchieve: true,
      rawOp: "achieve",
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  intOpAchieveCard(
    ctx: Ctx,
    { args }: { args: { seat: Seat; card: CardId; from?: Source; owner?: Seat; fromAction?: boolean } },
  ) {
    if (isInKarmaGuard(ctx)) return { action: "pass" };
    const res = dispatchWouldOp(ctx, {
      op: "achieve",
      actor: args.seat,
      card: args.card,
      age: cardOf(ctx, args.card).age,
      from: args.from ?? "hand",
      owner: args.owner ?? args.seat,
      fromAction: Boolean(args.fromAction),
      isStandardAchieve: Boolean(args.fromAction),
      rawOp: "achieveCard",
    });
    return res.cancelled ? { action: "replace", result: res.result ?? false } : { action: "pass" };
  },

  // -- Op Interceptors (`after`) -------------------------------------------

  afterSpendAction(ctx: Ctx): void {
    if (!ctx.finished()) ctx.op("figuresIncActionsStarted", {});
  },

  afterTuck(ctx: Ctx, input: { args: { seat?: Seat }; result: unknown }): void {
    if (input.result === true && typeof input.args?.seat === "string" && !ctx.finished()) {
      ctx.op("figuresIncTucked", { seat: input.args.seat });
    }
  },

  afterScore(ctx: Ctx, input: { args: { seat?: Seat }; result: unknown }): void {
    if (input.result === true && typeof input.args?.seat === "string" && !ctx.finished()) {
      ctx.op("figuresIncScored", { seat: input.args.seat });
    }
  },

  afterAchieve(ctx: Ctx, input: { args: { seat: Seat }; result: unknown }): void {
    if (input.result === true) opponentStandardAchieveDraw(ctx, input.args.seat);
  },

  afterAchieveCard(
    ctx: Ctx,
    input: { args: { seat: Seat; fromAction?: boolean }; result: unknown },
  ): void {
    if (input.result === true && input.args.fromAction === true) {
      opponentStandardAchieveDraw(ctx, input.args.seat);
    }
  },

  afterSubGameBegin(ctx: Ctx): void {
    ctx.op("figuresSubGamePush", {});
  },

  afterSubGameEnd(ctx: Ctx): void {
    ctx.op("figuresSubGamePop", {});
  },
};
