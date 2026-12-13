import {
  cardOf,
  COLORS,
  effectsOf,
  hasDogmaEffects,
  isCardImplemented,
  subGameStateOf,
  Z,
  type Source,
  type Splay,
  type TurnState,
} from "@innovation/card-sdk";
import type { Action, CardId, Ctx, OpCtx, PileRef, Seat } from "@innovation/engine";
import {
  activeSeats,
  ARTIFACTS_CARD_DATA,
  artifactsCfg,
  AZ,
  baseCfg,
  claimedMuseums,
  displayOf,
  isEliminated,
  isShowcasePending,
  museumCount,
  museumOf,
  opponentsInTurnOrder,
  sameHexSlot,
} from "./model.ts";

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

interface MartianFrame {
  depth: number;
  museumSupply: number;
  museumMarkersTotal: number;
  museumClaimSeq: number;
  claimedMuseums: Record<Seat, string[]>;
  showcaseDoneThisTurn: boolean;
  actionsTakenThisTurn: number;
  parentEliminated: Seat[];
  pendingShowcaseRotate: { seat: Seat; card: CardId } | null;
}

interface ResolveMartianResult {
  winnerEnteredMuseum: boolean;
  transferredMuseums: number;
  pendingShowcaseRotate: { seat: Seat; card: CardId } | null;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function moveAllDirect(ctx: OpCtx, from: PileRef, to: PileRef): void {
  for (const card of [...ctx.pile(from).cards]) {
    ctx.move(card, from, to, "top");
  }
}

function junkPileDirect(ctx: OpCtx, ref: PileRef): void {
  for (const card of [...ctx.pile(ref).cards]) {
    ctx.move(card, ref, Z.junk(cardOf(ctx, card).age), "top");
  }
}

function restoreBottomDirect(ctx: OpCtx, stash: PileRef, dest: PileRef): void {
  const cards = [...ctx.pile(stash).cards];
  for (let i = cards.length - 1; i >= 0; i--) {
    ctx.move(cards[i]!, stash, dest, "bottom");
  }
}

/**
 * Runs Museum Check whenever `museumSupply` hits 0 after an artifact enters a
 * museum: unique active leader (> 0) claims a museum achievement (permanently
 * reducing `museumMarkersTotal`), checks victory, then returns all remaining
 * museum artifacts to `artifactsDeck` in active player's chosen order and
 * restores vacant markers to `museumSupply`.
 */
function runMuseumCheck(ctx: Ctx, activeSeat: Seat): void {
  const startEpoch = subGameStateOf(ctx).epoch;
  const counts = activeSeats(ctx)
    .map((seat) => ({ seat, count: museumCount(ctx, seat) }))
    .filter((e) => e.count > 0);
  if (counts.length > 0) {
    const best = Math.max(...counts.map((e) => e.count));
    const leaders = counts.filter((e) => e.count === best);
    if (leaders.length === 1) {
      ctx.op("artifactsClaimMuseum", { seat: leaders[0]!.seat });
      ctx.invoke("base", "checkVictory");
      if (ctx.finished() || subGameStateOf(ctx).epoch !== startEpoch) return;
    }
  }

  const allMuseumCards: Array<{ seat: Seat; card: CardId }> = [];
  for (const seat of ctx.seats()) {
    for (const card of museumOf(ctx, seat)) {
      allMuseumCards.push({ seat, card });
    }
  }
  if (allMuseumCards.length > 0) {
    const ownerByCard = new Map(allMuseumCards.map((e) => [e.card, e.seat] as const));
    const chooser = isEliminated(ctx, activeSeat) ? (activeSeats(ctx)[0] ?? activeSeat) : activeSeat;
    const ordered =
      allMuseumCards.length <= 1
        ? allMuseumCards.map((e) => e.card)
        : ctx.choose({
            seat: chooser,
            prompt: "artifacts.museum_return_order",
            options: allMuseumCards.map((e) => ({ id: e.card })),
            min: allMuseumCards.length,
            max: allMuseumCards.length,
            ordered: true,
          });
    for (const card of ordered) {
      const owner = ownerByCard.get(card);
      if (owner !== undefined) {
        ctx.op("return", { seat: owner, card, from: AZ.museum(owner) });
      }
    }
  }
  ctx.op("artifactsResetMuseumSupply", {});
}

function rotateDisplayAndCheckMuseums(ctx: Ctx, seat: Seat, card: CardId): void {
  const movedTo = ctx.op<"museum" | "hand" | "none">("artifactsRotateDisplay", { seat, card });
  if (movedTo === "museum" && !ctx.finished() && ctx.store<number>("museumSupply") === 0) {
    runMuseumCheck(ctx, seat);
  }
}

function validateShowcase(ctx: Ctx, action: { seat: Seat; dogma?: unknown }): { card: CardId; dogma: boolean } {
  const turn = ctx.store<TurnState>("turn");
  if (turn.phase !== "playing") ctx.reject("INVALID_PHASE", { phase: turn.phase });
  if (isEliminated(ctx, action.seat)) ctx.reject("NOT_YOUR_TURN", { eliminated: true });
  const active = ctx.seats()[turn.active];
  if (active !== action.seat) ctx.reject("NOT_YOUR_TURN", { active: active ?? null });
  if (!isShowcasePending(ctx, action.seat)) ctx.reject("NO_SHOWCASE_PENDING");
  if (typeof action.dogma !== "boolean") ctx.reject("INVALID_SHOWCASE_DOGMA");
  const card = displayOf(ctx, action.seat)[0];
  if (card === undefined) ctx.reject("NO_DISPLAY_CARD");
  if (action.dogma) {
    if (!hasDogmaEffects(cardOf(ctx, card))) {
      ctx.reject("NO_DOGMA_EFFECTS", { card });
    }
    if (!isCardImplemented(ctx, card)) {
      ctx.reject("UNIMPLEMENTED_CARD", { card });
    }
  }
  return { card, dogma: action.dogma };
}

export const artifactsRuleHandlers = {
  /** Spawns and shuffles implemented Artifacts decks and initializes Museum supply. */
  opArtifactsPrepareSupply(ctx: OpCtx): void {
    const initialMuseums = artifactsCfg(ctx).museums.initialCount;
    ctx.setStore("museumSupply", initialMuseums);
    ctx.setStore("museumMarkersTotal", initialMuseums);
    ctx.setStore("museumClaimSeq", 0);
    const maxAge = baseCfg(ctx).ages.max;
    for (let age = 1; age <= maxAge; age++) {
      const ids = ARTIFACTS_CARD_DATA.cards
        .filter((card) => card.age === age && isCardImplemented(ctx, card.id))
        .sort((a, b) => a.order - b.order || compareIds(a.id, b.id))
        .map((card) => card.id);
      for (const id of ids) ctx.spawn(id, AZ.deck(age));
      if (ids.length > 0) ctx.shuffle(AZ.deck(age));
    }
  },

  /** Digs the top card of `artifactsDeck(age)` onto `seat`'s empty Display. */
  opArtifactsDig(ctx: OpCtx, args: { seat: Seat; age: number }): CardId | null {
    if (displayOf(ctx, args.seat).length > 0) return null;
    const deck = AZ.deck(args.age);
    const cards = ctx.pile(deck).cards;
    const top = cards[cards.length - 1];
    if (top === undefined) return null;
    ctx.move(top, deck, AZ.display(args.seat), "top");
    return top;
  },

  /** Seizes an opponent's Museum artifact (with its marker) into `to`'s Museum. */
  opArtifactsSeize(ctx: OpCtx, args: { from: Seat; to: Seat; card: CardId }): boolean {
    const fromPile = AZ.museum(args.from);
    if (!ctx.pile(fromPile).cards.includes(args.card)) return false;
    ctx.move(args.card, fromPile, AZ.museum(args.to), "top");
    return true;
  },

  opArtifactsMarkShowcaseDone(ctx: OpCtx): void {
    if (!ctx.store<boolean>("showcaseDoneThisTurn")) {
      ctx.setStore("showcaseDoneThisTurn", true);
    }
  },

  opArtifactsResetTurnFlags(ctx: OpCtx): void {
    if (ctx.store<boolean>("showcaseDoneThisTurn")) {
      ctx.setStore("showcaseDoneThisTurn", false);
    }
    if (ctx.store<number>("actionsTakenThisTurn") !== 0) {
      ctx.setStore("actionsTakenThisTurn", 0);
    }
  },

  opArtifactsIncActionsTaken(ctx: OpCtx): void {
    ctx.setStore("actionsTakenThisTurn", ctx.store<number>("actionsTakenThisTurn") + 1);
  },

  /** Rotates `card` out of `display(seat)` into `museum(seat)` (or `hand(seat)` if supply is 0). */
  opArtifactsRotateDisplay(ctx: OpCtx, args: { seat: Seat; card: CardId }): "museum" | "hand" | "none" {
    const disp = AZ.display(args.seat);
    if (!ctx.pile(disp).cards.includes(args.card)) return "none";
    const supply = ctx.store<number>("museumSupply");
    if (supply > 0) {
      ctx.move(args.card, disp, AZ.museum(args.seat), "top");
      ctx.setStore("museumSupply", supply - 1);
      return "museum";
    }
    ctx.move(args.card, disp, Z.hand(args.seat), "top");
    return "hand";
  },

  /** Awards a permanent Museum achievement to `seat`, reducing total markers by 1. */
  opArtifactsClaimMuseum(ctx: OpCtx, args: { seat: Seat }): string {
    const seq = ctx.store<number>("museumClaimSeq") + 1;
    const id = `artifacts-museum-${seq}`;
    ctx.setStore("museumClaimSeq", seq);
    const total = ctx.store<number>("museumMarkersTotal");
    ctx.setStore("museumMarkersTotal", Math.max(0, total - 1));
    ctx.setStore("claimedMuseums", [...claimedMuseums(ctx, args.seat), id], args.seat);
    return id;
  },

  opArtifactsResetMuseumSupply(ctx: OpCtx): void {
    ctx.setStore("museumSupply", ctx.store<number>("museumMarkersTotal"));
  },

  opArtifactsRestoreMuseumMarker(ctx: OpCtx): void {
    const supply = ctx.store<number>("museumSupply");
    const total = ctx.store<number>("museumMarkersTotal");
    if (supply < total) ctx.setStore("museumSupply", supply + 1);
  },

  opArtifactsRollbackMuseumMarker(ctx: OpCtx): void {
    const supply = ctx.store<number>("museumSupply");
    if (supply > 0) ctx.setStore("museumSupply", supply - 1);
  },

  /** Junks an eliminated seat's Display and Museum, restoring vacated markers without altering total/seq. */
  opArtifactsClearEliminated(ctx: OpCtx, args: { seat: Seat }): void {
    const disp = AZ.display(args.seat);
    for (const card of [...displayOf(ctx, args.seat)]) {
      ctx.op("junk", { seat: args.seat, card, from: disp });
    }
    const mus = AZ.museum(args.seat);
    const musCards = [...museumOf(ctx, args.seat)];
    for (const card of musCards) {
      ctx.op("junk", { seat: args.seat, card, from: mus });
    }
    if (musCards.length > 0) {
      const supply = ctx.store<number>("museumSupply");
      const total = ctx.store<number>("museumMarkersTotal");
      ctx.setStore("museumSupply", Math.min(total, supply + musCards.length));
    }
    if (claimedMuseums(ctx, args.seat).length > 0) {
      ctx.setStore("claimedMuseums", [], args.seat);
    }
  },

  /**
   * Starts a nested Martian sub-game (`A113`): stashes parent cards into
   * visibility-matched zones, snapshots `base` and `artifacts` state, has each
   * active seat draw & meld a 9 without shuffling, and starts sub-game turn 1.
   */
  opStartMartianSubGame(ctx: OpCtx, args?: { sourceCard?: CardId; activator?: Seat }): boolean {
    const stack = ctx.store<MartianFrame[]>("martianStack");
    if (stack.length >= artifactsCfg(ctx).martian.maxDepth) return false;

    const depth = stack.length + 1;
    const seats = ctx.seats();
    const maxAge = baseCfg(ctx).ages.max;
    const hasEchoes = ctx.hasQuery("echoes.forecastLimit");
    const hasUnseen = ctx.hasQuery("unseen.safeLimit");

    const turn = ctx.store<TurnState>("turn");
    const activeSeat = turn.phase === "playing" ? seats[turn.active] : undefined;
    const inProgressShowcaseCard =
      activeSeat !== undefined &&
      ctx.store<boolean>("showcaseDoneThisTurn") &&
      ctx.store<number>("actionsTakenThisTurn") === 0
        ? displayOf(ctx, activeSeat)[0]
        : undefined;
    const pendingShowcaseRotate =
      inProgressShowcaseCard !== undefined && activeSeat !== undefined
        ? { seat: activeSeat, card: inProgressShowcaseCard }
        : args?.activator && args?.sourceCard && displayOf(ctx, args.activator).includes(args.sourceCard)
          ? { seat: args.activator, card: args.sourceCard }
          : null;

    const claimedSnap: Record<Seat, string[]> = {};
    for (const seat of seats) claimedSnap[seat] = [...claimedMuseums(ctx, seat)];

    const frame: MartianFrame = {
      depth,
      museumSupply: ctx.store<number>("museumSupply"),
      museumMarkersTotal: ctx.store<number>("museumMarkersTotal"),
      museumClaimSeq: ctx.store<number>("museumClaimSeq"),
      claimedMuseums: claimedSnap,
      showcaseDoneThisTurn: ctx.store<boolean>("showcaseDoneThisTurn"),
      actionsTakenThisTurn: ctx.store<number>("actionsTakenThisTurn"),
      parentEliminated: [...ctx.store<Seat[]>("eliminated")],
      pendingShowcaseRotate,
    };
    ctx.setStore("martianStack", [...stack, frame]);

    for (const seat of seats) {
      for (const color of COLORS) {
        moveAllDirect(ctx, Z.board(seat, color), AZ.martianStashPublic(seat, `${depth}:board:${color}`));
      }
      moveAllDirect(ctx, AZ.display(seat), AZ.martianStashPublic(seat, `${depth}:display`));
      moveAllDirect(ctx, AZ.museum(seat), AZ.martianStashPublic(seat, `${depth}:museum`));
      moveAllDirect(ctx, Z.hand(seat), AZ.martianStashOwner(seat, `${depth}:hand`));
      moveAllDirect(ctx, Z.score(seat), AZ.martianStashOwner(seat, `${depth}:score`));
      if (hasEchoes) {
        moveAllDirect(ctx, { zone: "forecast", seat }, AZ.martianStashOwner(seat, `${depth}:forecast`));
      }
      if (hasUnseen) {
        moveAllDirect(ctx, { zone: "safe", seat }, AZ.martianStashHidden(seat, `${depth}:safe`));
      }
      for (let age = 0; age <= maxAge; age++) {
        moveAllDirect(ctx, Z.achievements(seat, age), AZ.martianStashHidden(seat, `${depth}:ach:${age}`));
      }
    }

    ctx.op("subGameBegin", {});

    const initMuseums = artifactsCfg(ctx).museums.initialCount;
    ctx.setStore("museumSupply", initMuseums);
    ctx.setStore("museumMarkersTotal", initMuseums);
    ctx.setStore("museumClaimSeq", 0);
    for (const seat of seats) {
      if (claimedMuseums(ctx, seat).length > 0) ctx.setStore("claimedMuseums", [], seat);
    }
    ctx.setStore("showcaseDoneThisTurn", false);
    ctx.setStore("actionsTakenThisTurn", 0);

    const subEpoch = subGameStateOf(ctx).epoch;
    const active = activeSeats(ctx);
    const meldedRanks: Array<{ seat: Seat; rank: number }> = [];
    for (const seat of active) {
      if (ctx.finished() || subGameStateOf(ctx).epoch !== subEpoch) return true;
      const drawn = ctx.op<CardId | null>("draw", { seat, age: 9, purpose: "meld" });
      if (ctx.finished() || subGameStateOf(ctx).epoch !== subEpoch) return true;
      if (drawn !== null) {
        const ok = ctx.op<boolean>("meld", { seat, card: drawn, from: "hand", owner: seat, fromAction: false });
        if (ctx.finished() || subGameStateOf(ctx).epoch !== subEpoch) return true;
        if (ok) meldedRanks.push({ seat, rank: cardOf(ctx, drawn).alphaRank });
      }
    }

    if (ctx.finished() || subGameStateOf(ctx).epoch !== subEpoch) return true;
    const stillActive = activeSeats(ctx);
    if (stillActive.length === 0) return true;
    let firstSeat = stillActive[0]!;
    const rule = baseCfg(ctx).setup.firstPlayerRule;
    if (rule === "alphabetical" && meldedRanks.length > 0) {
      const liveRanks = meldedRanks.filter((r) => stillActive.includes(r.seat));
      if (liveRanks.length > 0) {
        let best = liveRanks[0]!;
        for (let i = 1; i < liveRanks.length; i++) {
          if (liveRanks[i]!.rank < best.rank) best = liveRanks[i]!;
        }
        firstSeat = best.seat;
      }
    } else if (rule === "random") {
      firstSeat = stillActive[ctx.randomInt(stillActive.length)]!;
    }
    ctx.op("startTurn", { index: seats.indexOf(firstSeat) });
    return true;
  },

  /**
   * Unwinds the innermost Martian sub-game, restores parent cards and snapshots,
   * transfers single non-parent-eliminated winner's sub-game cards (junking
   * overflow for Display/Museum/Forecast/Safe), and junks all other sub-game cards.
   */
  opResolveMartianSubGame(
    ctx: OpCtx,
    args: { winners: Seat[]; reason: string },
  ): ResolveMartianResult | null {
    const stack = ctx.store<MartianFrame[]>("martianStack");
    if (stack.length === 0) return null;
    const frame = stack[stack.length - 1]!;
    ctx.setStore("martianStack", stack.slice(0, -1));

    const depth = frame.depth;
    const seats = ctx.seats();
    const maxAge = baseCfg(ctx).ages.max;
    const hasEchoes = ctx.hasQuery("echoes.forecastLimit");
    const hasUnseen = ctx.hasQuery("unseen.safeLimit");

    const winner: Seat | null =
      args.winners.length === 1 &&
      seats.includes(args.winners[0]!) &&
      !frame.parentEliminated.includes(args.winners[0]!)
        ? args.winners[0]!
        : null;

    for (const seat of seats) {
      if (seat === winner) continue;
      for (const color of COLORS) junkPileDirect(ctx, Z.board(seat, color));
      junkPileDirect(ctx, AZ.display(seat));
      junkPileDirect(ctx, AZ.museum(seat));
      junkPileDirect(ctx, Z.hand(seat));
      junkPileDirect(ctx, Z.score(seat));
      if (hasEchoes) junkPileDirect(ctx, { zone: "forecast", seat });
      if (hasUnseen) junkPileDirect(ctx, { zone: "safe", seat });
      for (let age = 0; age <= maxAge; age++) junkPileDirect(ctx, Z.achievements(seat, age));
    }

    const winnerSubMuseumCount = winner ? claimedMuseums(ctx, winner).length : 0;

    ctx.op("subGameEnd", { winner });

    const transferredMuseums = Math.min(winnerSubMuseumCount, frame.museumSupply);
    const nextTotal = frame.museumMarkersTotal - transferredMuseums;
    const nextSupply = frame.museumSupply - transferredMuseums;
    let nextSeq = frame.museumClaimSeq;
    const transferredIds: string[] = [];
    for (let i = 0; i < transferredMuseums; i++) {
      nextSeq++;
      transferredIds.push(`artifacts-museum-${nextSeq}`);
    }

    ctx.setStore("museumSupply", nextSupply);
    ctx.setStore("museumMarkersTotal", nextTotal);
    ctx.setStore("museumClaimSeq", nextSeq);
    for (const seat of seats) {
      const baseMuseums = [...(frame.claimedMuseums[seat] ?? [])];
      if (seat === winner && transferredIds.length > 0) {
        baseMuseums.push(...transferredIds);
      }
      ctx.setStore("claimedMuseums", baseMuseums, seat);
    }
    ctx.setStore("showcaseDoneThisTurn", frame.showcaseDoneThisTurn);
    ctx.setStore("actionsTakenThisTurn", frame.actionsTakenThisTurn);

    // Restore core zones first so board splays are settled before Safe/Forecast limits are queried.
    for (const seat of seats) {
      for (const color of COLORS) {
        restoreBottomDirect(ctx, AZ.martianStashPublic(seat, `${depth}:board:${color}`), Z.board(seat, color));
      }
      restoreBottomDirect(ctx, AZ.martianStashOwner(seat, `${depth}:hand`), Z.hand(seat));
      restoreBottomDirect(ctx, AZ.martianStashOwner(seat, `${depth}:score`), Z.score(seat));
      for (let age = 0; age <= maxAge; age++) {
        restoreBottomDirect(ctx, AZ.martianStashHidden(seat, `${depth}:ach:${age}`), Z.achievements(seat, age));
      }
    }

    // Display (capacity 1): junk winner's sub-game display if parent display was occupied.
    for (const seat of seats) {
      const stash = AZ.martianStashPublic(seat, `${depth}:display`);
      if (seat === winner && ctx.pile(stash).cards.length > 0) {
        junkPileDirect(ctx, AZ.display(seat));
      }
      restoreBottomDirect(ctx, stash, AZ.display(seat));
    }

    // Museum: winner keeps up to `museumSupply` sub-game museum artifacts; overflow is junked.
    let winnerEnteredMuseum = false;
    for (const seat of seats) {
      const stash = AZ.martianStashPublic(seat, `${depth}:museum`);
      if (seat === winner) {
        const subMuseum = [...museumOf(ctx, seat)];
        let supply = ctx.store<number>("museumSupply");
        const keepCount = Math.min(supply, subMuseum.length);
        for (let i = keepCount; i < subMuseum.length; i++) {
          const id = subMuseum[i]!;
          ctx.move(id, AZ.museum(seat), Z.junk(cardOf(ctx, id).age), "top");
        }
        if (keepCount > 0) {
          supply -= keepCount;
          ctx.setStore("museumSupply", supply);
          winnerEnteredMuseum = true;
        }
      }
      restoreBottomDirect(ctx, stash, AZ.museum(seat));
    }

    // Forecast (Echoes): junk overflow above `echoes.forecastLimit`.
    if (hasEchoes) {
      for (const seat of seats) {
        const stash = AZ.martianStashOwner(seat, `${depth}:forecast`);
        const dest: PileRef = { zone: "forecast", seat };
        if (seat === winner) {
          const limit = ctx.query<number>("echoes.forecastLimit", { seat });
          const avail = Math.max(0, limit - ctx.pile(stash).cards.length);
          const subCards = [...ctx.pile(dest).cards];
          for (let i = avail; i < subCards.length; i++) {
            const id = subCards[i]!;
            ctx.move(id, dest, Z.junk(cardOf(ctx, id).age), "top");
          }
        }
        restoreBottomDirect(ctx, stash, dest);
      }
    }

    // Safe (Unseen): junk overflow above `unseen.safeLimit`.
    if (hasUnseen) {
      for (const seat of seats) {
        const stash = AZ.martianStashHidden(seat, `${depth}:safe`);
        const dest: PileRef = { zone: "safe", seat };
        if (seat === winner) {
          const limit = ctx.query<number>("unseen.safeLimit", { seat });
          const avail = Math.max(0, limit - ctx.pile(stash).cards.length);
          const subCards = [...ctx.pile(dest).cards];
          for (let i = avail; i < subCards.length; i++) {
            const id = subCards[i]!;
            ctx.move(id, dest, Z.junk(cardOf(ctx, id).age), "top");
          }
        }
        restoreBottomDirect(ctx, stash, dest);
      }
    }

    return {
      winnerEnteredMuseum,
      transferredMuseums,
      pendingShowcaseRotate: frame.pendingShowcaseRotate,
    };
  },

  // -- Hooks ---------------------------------------------------------------

  onPrepareSupply(ctx: Ctx): void {
    ctx.op("artifactsPrepareSupply", {});
  },

  onTurnStart(ctx: Ctx): void {
    ctx.op("artifactsResetTurnFlags", {});
  },

  afterSpendAction(ctx: Ctx): void {
    ctx.op("artifactsIncActionsTaken", {});
  },

  onEliminate(ctx: Ctx, input: { seat: Seat }): void {
    ctx.op("artifactsClearEliminated", { seat: input.seat });
  },

  /**
   * Dig trigger (`meldTriggers`): fires on Meld actions covering a previous
   * top card when `melded.value <= prevTop.value` or both share a `hex` slot.
   * Offers optional Seize from active opponents' Museums matching `prevTop.value`;
   * otherwise digs onto empty Display using Base deck availability `digValue..maxAge`.
   */
  onMeldDig(
    ctx: Ctx,
    input: {
      seat: Seat;
      card: CardId;
      from: Source;
      owner: Seat;
      fromAction?: boolean;
      prevCount?: number;
      prevSplay?: Splay;
      prevTopCard?: CardId | null;
      startEpoch?: number;
    },
  ): void {
    if (!input.fromAction || ctx.finished()) return;
    if (input.startEpoch !== undefined && subGameStateOf(ctx).epoch !== input.startEpoch) return;
    if (isEliminated(ctx, input.seat)) return;
    if (!input.prevTopCard) return;

    const melded = cardOf(ctx, input.card);
    const prevTop = cardOf(ctx, input.prevTopCard);
    if (melded.value > prevTop.value && !sameHexSlot(melded, prevTop)) return;

    const digValue = prevTop.value;
    const matchingMuseum: Array<{ owner: Seat; card: CardId }> = [];
    for (const opp of opponentsInTurnOrder(ctx, input.seat)) {
      for (const mCard of museumOf(ctx, opp)) {
        if (cardOf(ctx, mCard).value === digValue) {
          matchingMuseum.push({ owner: opp, card: mCard });
        }
      }
    }

    if (matchingMuseum.length > 0) {
      const [picked] = ctx.choose({
        seat: input.seat,
        prompt: "artifacts.seize",
        options: matchingMuseum.map((e) => ({ id: e.card })),
        min: 0,
        max: 1,
        ordered: false,
      });
      if (picked !== undefined) {
        const entry = matchingMuseum.find((e) => e.card === picked);
        if (entry) {
          ctx.op("artifactsSeize", { from: entry.owner, to: input.seat, card: entry.card });
          return;
        }
      }
    }

    if (displayOf(ctx, input.seat).length > 0) return;

    const maxAge = baseCfg(ctx).ages.max;
    let targetAge: number | null = null;
    for (let age = Math.max(1, digValue); age <= maxAge; age++) {
      if (ctx.pile(Z.deck(age)).cards.length > 0) {
        targetAge = age;
        break;
      }
    }
    if (targetAge !== null && ctx.pile(AZ.deck(targetAge)).cards.length > 0) {
      ctx.op("artifactsDig", { seat: input.seat, age: targetAge });
    }
  },

  /**
   * Compel (`dogmaBuildFrames`): for `mode === "dogma"`, inserts each `compel`
   * effect targeting active opponents with `opp.icons >= mine` right before the
   * first existing frame of `input.card` with `ordinal > effect.ordinal` (or at
   * the end), keeping any preceding Echo frames intact. Skipped on
   * `selfExecute` and `superExecute`.
   */
  onDogmaBuildFrames(
    ctx: Ctx,
    payload: { input: DogmaBuildFramesInput; value: DogmaFrame[] },
  ): DogmaFrame[] {
    const { input, value } = payload;
    if (input.mode !== "dogma" || input.featured === null) return value;
    const card = cardOf(ctx, input.card);
    const compelEffects = effectsOf(card).filter((e) => e.kind === "compel");
    if (compelEffects.length === 0) return value;

    const frames = [...value];
    for (const effect of compelEffects) {
      const compelFrames: DogmaFrame[] = [];
      for (const opp of input.opponents) {
        if (opp.icons >= input.mine) {
          compelFrames.push({
            scope: input.scopeId,
            card: input.card,
            ordinal: effect.ordinal,
            actor: opp.seat,
            activator: input.seat,
            demand: true,
            sharing: false,
          });
        }
      }
      if (compelFrames.length === 0) continue;
      const insertIdx = frames.findIndex((f) => f.card === input.card && f.ordinal > effect.ordinal);
      if (insertIdx === -1) frames.push(...compelFrames);
      else frames.splice(insertIdx, 0, ...compelFrames);
    }
    return frames;
  },

  /** Restricts legal actions strictly to `showcase` while Showcase is pending. */
  onLegalFilter(ctx: Ctx, input: { seat: Seat; actions: Action[] }): { actions: Action[] } {
    if (isShowcasePending(ctx, input.seat)) {
      return { actions: input.actions.filter((a) => a.type === "showcase") };
    }
    return { actions: input.actions };
  },

  /** Unwinds a nested Martian sub-game on any victory condition (including `deck_exhaustion`). */
  onVictoryCheck(
    ctx: Ctx,
    payload: {
      input: { winners: Seat[]; reason: string; cancellable: boolean };
      value: { winners: Seat[]; reason: string; cancel?: boolean; forceCancel?: boolean };
    },
  ): { winners: Seat[]; reason: string; cancel?: boolean; forceCancel?: boolean } {
    if (ctx.store<MartianFrame[]>("martianStack").length === 0) return payload.value;
    const { winners, reason } = payload.value;
    const info = ctx.op<ResolveMartianResult | null>("resolveMartianSubGame", { winners, reason });
    if (info) {
      const parentEpoch = subGameStateOf(ctx).epoch;
      if (
        (info.winnerEnteredMuseum || info.transferredMuseums > 0) &&
        !ctx.finished() &&
        subGameStateOf(ctx).epoch === parentEpoch &&
        ctx.store<number>("museumSupply") === 0 &&
        ctx.store<number>("museumMarkersTotal") > 0
      ) {
        const turn = ctx.store<TurnState>("turn");
        const activeSeat = ctx.seats()[turn.active] ?? activeSeats(ctx)[0];
        if (activeSeat) runMuseumCheck(ctx, activeSeat);
      }
      if (
        info.pendingShowcaseRotate &&
        !ctx.finished() &&
        subGameStateOf(ctx).epoch === parentEpoch &&
        displayOf(ctx, info.pendingShowcaseRotate.seat).includes(info.pendingShowcaseRotate.card)
      ) {
        rotateDisplayAndCheckMuseums(ctx, info.pendingShowcaseRotate.seat, info.pendingShowcaseRotate.card);
      }
    }
    return { winners, reason, cancel: true, forceCancel: true };
  },

  // -- Actions & Action Interceptors ---------------------------------------

  valShowcase(ctx: Ctx, action: { seat: Seat; dogma?: unknown }): void {
    validateShowcase(ctx, action);
  },

  actShowcase(ctx: Ctx, action: { seat: Seat; dogma: boolean }): void {
    const { card, dogma } = validateShowcase(ctx, action);
    const startEpoch = subGameStateOf(ctx).epoch;
    ctx.op("artifactsMarkShowcaseDone", {});
    if (dogma) {
      ctx.invoke("base", "runDogma", {
        seat: action.seat,
        color: cardOf(ctx, card).color,
        card,
        boardOwner: action.seat,
        foreseen: false,
      });
    }
    if (!ctx.finished() && subGameStateOf(ctx).epoch === startEpoch && displayOf(ctx, action.seat).includes(card)) {
      rotateDisplayAndCheckMuseums(ctx, action.seat, card);
    }
    if (!ctx.finished()) {
      ctx.invoke("base", "finishAction");
    }
  },

  valMeldFromMuseum(ctx: Ctx, { args }: { args: { seat: Seat; card?: unknown } }) {
    if (typeof args.card !== "string" || !museumOf(ctx, args.seat).includes(args.card)) {
      return { action: "pass" };
    }
    ctx.invoke("base", "assertTurnAction", { seat: args.seat });
    return { action: "replace", result: null };
  },

  intMeldFromMuseum(ctx: Ctx, { args }: { args: { seat: Seat; card?: unknown } }) {
    if (typeof args.card !== "string" || !museumOf(ctx, args.seat).includes(args.card)) {
      return { action: "pass" };
    }
    ctx.invoke("base", "assertTurnAction", { seat: args.seat });
    const startEpoch = subGameStateOf(ctx).epoch;
    ctx.op("spendAction");
    ctx.op("artifactsRestoreMuseumMarker", {});
    const melded = ctx.op<boolean>("meld", {
      seat: args.seat,
      card: args.card,
      from: AZ.museum(args.seat),
      owner: args.seat,
      fromAction: true,
    });
    if (!melded && !ctx.finished() && subGameStateOf(ctx).epoch === startEpoch) {
      ctx.op("artifactsRollbackMuseumMarker", {});
    }
    if (!ctx.finished()) {
      ctx.invoke("base", "finishAction");
    }
    return { action: "replace", result: null };
  },

  /** Additive legal actions: mandatory `showcase` (when pending) and `meld` from `museum`. */
  legal(ctx: Ctx, input: { seat: Seat }): unknown[] {
    const { seat } = input;
    if (isEliminated(ctx, seat)) return [];
    const turn = ctx.store<TurnState>("turn");
    if (turn.phase !== "playing" || ctx.seats()[turn.active] !== seat) return [];

    if (isShowcasePending(ctx, seat)) {
      const card = displayOf(ctx, seat)[0]!;
      const out: unknown[] = [{ type: "showcase", seat, dogma: false }];
      if (hasDogmaEffects(cardOf(ctx, card)) && isCardImplemented(ctx, card)) {
        out.push({ type: "showcase", seat, dogma: true });
      }
      return out;
    }

    if (turn.actionsRemaining <= 0) return [];
    return museumOf(ctx, seat).map((card) => ({ type: "meld", seat, card }));
  },

  // -- Queries & Modifiers -------------------------------------------------

  qMuseumCount(ctx: Ctx, input: { seat: Seat }): number {
    return museumCount(ctx, input.seat);
  },

  qIsShowcasePending(ctx: Ctx, input: { seat: Seat }): boolean {
    return isShowcasePending(ctx, input.seat);
  },

  modDeckForCard(_ctx: Ctx, { input, value }: { input: { set: string; age: number }; value: PileRef }): PileRef {
    return input.set === "artifacts" ? AZ.deck(input.age) : value;
  },

  modDecksForAge(_ctx: Ctx, { input, value }: { input: { age: number; set?: string }; value: PileRef[] }): PileRef[] {
    if (input.set !== "artifacts") return value;
    return [...value, AZ.deck(input.age)];
  },

  modAchievementTarget(ctx: Ctx, { value }: { value: number }): number {
    return value + artifactsCfg(ctx).achievementTargetDelta;
  },

  modMuseumAchievements(ctx: Ctx, { input, value }: { input: { seat: Seat }; value: number }): number {
    return value + claimedMuseums(ctx, input.seat).length;
  },

  modDisplayIcons(ctx: Ctx, { input, value }: { input: { seat: Seat; icon: string }; value: number }): number {
    if (!artifactsCfg(ctx).display.iconsCount || input.icon === "hex") return value;
    let extra = 0;
    for (const card of displayOf(ctx, input.seat)) {
      for (const icon of Object.values(cardOf(ctx, card).slots)) {
        if (icon === input.icon) extra++;
      }
    }
    return value + extra;
  },
};
