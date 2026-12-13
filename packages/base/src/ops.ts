import {
  isPileRef,
  type Dest,
  type DrawPurpose,
  type ExchangeZone,
  type Source,
} from "@innovation/card-sdk";
import type { Audience, CardId, OpCtx, PileRef, Seat } from "@innovation/engine";
import {
  activeSeats,
  boardPile,
  canSplay,
  cardOf,
  cfg,
  COLORS,
  eliminatedSeats,
  handOf,
  isEliminated,
  scorePileOf,
  specialsOf,
  subGameStateOf,
  turnOf,
  Z,
  type Splay,
  type SubGameState,
  type TurnState,
} from "./model.js";

export type { Dest, ExchangeZone, Source };

interface BaseSubGameSnapshot {
  turn: TurnState;
  specials: Record<Seat, string[]>;
  eliminated: Seat[];
  splays: Record<Seat, Record<string, Splay>>;
}

interface InternalSubGameState extends SubGameState {
  snapshots?: BaseSubGameSnapshot[];
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function samePile(a: PileRef, b: PileRef): boolean {
  return a.zone === b.zone && a.seat === b.seat && a.key === b.key;
}

function sourcePile(ctx: OpCtx, owner: Seat | undefined, card: CardId, source: Source): PileRef | null {
  if (isPileRef(source)) return ctx.pile(source).cards.includes(card) ? source : null;
  if (owner === undefined) return null;
  if (source === "hand") {
    if (handOf(ctx, owner).includes(card)) return Z.hand(owner);
    const effective = ctx.query<CardId[]>("base.effectiveHand", { seat: owner });
    if (effective.includes(card)) {
      for (const other of activeSeats(ctx)) {
        if (other !== owner && handOf(ctx, other).includes(card)) return Z.hand(other);
      }
    }
    return null;
  }
  if (source === "score") return scorePileOf(ctx, owner).includes(card) ? Z.score(owner) : null;
  const ref = Z.board(owner, cardOf(ctx, card).color);
  const cards = ctx.pile(ref).cards;
  if (source === "board_top") return cards[cards.length - 1] === card ? ref : null;
  if (source === "board_bottom") return cards[0] === card ? ref : null;
  return cards.includes(card) ? ref : null;
}

function destPile(
  ctx: OpCtx,
  owner: Seat,
  card: CardId,
  dest: Dest,
  atOverride?: "top" | "bottom",
): { pile: PileRef; at: "top" | "bottom" } {
  if (isPileRef(dest)) return { pile: dest, at: atOverride ?? "top" };
  const color = cardOf(ctx, card).color;
  const pile = dest === "hand" ? Z.hand(owner) : dest === "score" ? Z.score(owner) : Z.board(owner, color);
  return { pile, at: atOverride ?? (dest === "board_bottom" ? "bottom" : "top") };
}

/**
 * Moves a card out of a pile. A board pile left with fewer than two cards
 * loses its splay.
 */
function take(
  ctx: OpCtx,
  owner: Seat | undefined,
  card: CardId,
  source: Source,
  to: PileRef,
  at: "top" | "bottom",
): boolean {
  const from = sourcePile(ctx, owner, card, source);
  if (!from) return false;
  ctx.move(card, from, to, at);
  if (from.zone === "board") {
    const remaining = ctx.pile(from);
    if (remaining.cards.length < 2 && remaining.attrs.splay !== "none") {
      ctx.setAttr(from, "splay", "none");
    }
  }
  return true;
}

/** Moves a pile's cards to the junk, top card first, as the legacy engine pops them. */
function junkAll(ctx: OpCtx, from: PileRef, fromTop: boolean): void {
  for (;;) {
    const cards = ctx.pile(from).cards;
    const card = fromTop ? cards[cards.length - 1] : cards[0];
    if (card === undefined) return;
    ctx.move(card, from, Z.junk(cardOf(ctx, card).age));
  }
}

/** Selects the next deck pile via `draw.selectDeck`, or triggers `draw.onEmptyDeck` if none remain. */
function drawTarget(
  ctx: OpCtx,
  seat: Seat,
  age: number,
  purpose: string,
  set?: string,
): { card: CardId; deck: PileRef; age: number } | null {
  const selected = ctx.slot<{ deck: PileRef; age: number } | null>("draw.selectDeck", {
    seat,
    age,
    purpose,
    ...(set !== undefined ? { set } : {}),
  });
  if (selected !== null) {
    const cards = ctx.pile(selected.deck).cards;
    const top = cards[cards.length - 1];
    if (top !== undefined) return { card: top, deck: selected.deck, age: selected.age };
  }
  ctx.slot<boolean>("draw.onEmptyDeck", { seat, age });
  return null;
}

export const opHandlers = {
  /** Setup: build and shuffle one deck per age, open the special pool, set the target. */
  opPrepareSupply(ctx: OpCtx) {
    const config = cfg(ctx);
    const own = ctx
      .cardIds()
      .map((id) => cardOf(ctx, id))
      .filter((card) => card.set === "base");
    for (let age = 1; age <= config.ages.max; age++) {
      const ids = own
        .filter((card) => card.age === age)
        .sort((a, b) => a.order - b.order || compareIds(a.id, b.id))
        .map((card) => card.id);
      for (const id of ids) ctx.spawn(id, Z.deck(age));
      if (ids.length > 0) ctx.shuffle(Z.deck(age));
    }
    if (config.achievements.specialEnabled) {
      ctx.setStore("specialPool", [...config.achievements.special].sort());
    }
    const target = ctx.slot<number>("victory.achievementTarget", { playerCount: ctx.seats().length });
    ctx.setStore("target", target);
  },

  /** Setup: one face-down standard achievement per age, keeping enough 1s to deal. */
  opSetAsideAchievements(ctx: OpCtx) {
    const config = cfg(ctx);
    const needed = ctx.seats().length * config.setup.startingHandSize;
    const maxAge = Math.min(config.ages.max, config.achievements.standardMaxAge);
    for (let age = 1; age <= maxAge; age++) {
      const cards = ctx.pile(Z.deck(age)).cards;
      if (cards.length === 0) continue;
      if (age === 1 && cards.length - 1 < needed) continue;
      ctx.move(cards[cards.length - 1]!, Z.deck(age), Z.pool(age));
    }
  },

  /** Setup: deal from the top of the 1 deck. */
  opDeal(ctx: OpCtx, args: { seat: Seat; count: number }) {
    for (let i = 0; i < args.count; i++) {
      const cards = ctx.pile(Z.deck(1)).cards;
      const top = cards[cards.length - 1];
      if (top === undefined) ctx.reject("NOT_ENOUGH_CARDS_TO_DEAL");
      ctx.move(top!, Z.deck(1), Z.hand(args.seat));
    }
  },

  opCommitMeld(ctx: OpCtx, args: { seat: Seat; card: CardId }) {
    ctx.setStore("meldCommit", args.card, args.seat);
    ctx.setStore("meldCommitted", true, args.seat);
  },

  /** Reveals every committed initial meld at once and picks the first player. */
  opRevealMelds(ctx: OpCtx): number {
    const seats = ctx.seats();
    const ranks: number[] = [];
    for (const seat of seats) {
      const card = ctx.store<CardId>("meldCommit", seat);
      const data = cardOf(ctx, card);
      ctx.move(card, Z.hand(seat), Z.board(seat, data.color));
      ranks.push(data.alphaRank);
    }
    for (const seat of seats) {
      ctx.setStore("meldCommit", null, seat);
      ctx.setStore("meldCommitted", false, seat);
    }
    const rule = cfg(ctx).setup.firstPlayerRule;
    let first = 0;
    if (rule === "alphabetical") {
      for (let i = 1; i < ranks.length; i++) if (ranks[i]! < ranks[first]!) first = i;
    } else if (rule === "random") {
      first = ctx.randomInt(seats.length);
    }
    ctx.setStore("turn", { ...turnOf(ctx), phase: "playing" } satisfies TurnState);
    return first;
  },

  opStartTurn(ctx: OpCtx, args: { index: number }) {
    const turn = turnOf(ctx);
    const turnsStarted = turn.turnsStarted + 1;
    const turnNumber = turn.turnNumber + 1;
    const seat = ctx.seats()[args.index]!;
    const actionsRemaining = ctx.slot<number>("turn.actionBudget", {
      seat,
      index: args.index,
      turnsStarted,
      turnNumber,
    });
    ctx.setStore("turn", {
      ...turn,
      active: args.index,
      turnNumber,
      turnsStarted,
      actionsRemaining,
    } satisfies TurnState);
    ctx.hook("turnStart", { seat, index: args.index, turnNumber, turnsStarted, actionsRemaining });
  },

  opSpendAction(ctx: OpCtx) {
    const turn = turnOf(ctx);
    ctx.setStore("turn", { ...turn, actionsRemaining: turn.actionsRemaining - 1 } satisfies TurnState);
    const sg = ctx.store<InternalSubGameState>("subGameState");
    if (sg.skipAdvance) {
      ctx.setStore("subGameState", { ...sg, skipAdvance: false });
    }
  },

  /** Draws from the deck chosen by `draw.selectDeck`; past the last deck `draw.onEmptyDeck` runs. */
  opDraw(
    ctx: OpCtx,
    args: { seat: Seat; age: number; set?: string; purpose?: DrawPurpose; to?: PileRef },
  ): CardId | null {
    const picked = drawTarget(ctx, args.seat, args.age, args.purpose ?? "draw", args.set);
    if (picked === null) return null;
    ctx.move(picked.card, picked.deck, args.to ?? Z.hand(args.seat));
    return picked.card;
  },

  /**
   * Chain rule: a self-execution started while already self-executing first
   * draws a card of `age` (or the next non-empty deck) straight into the seat's
   * standard achievements.
   */
  opChainAchieve(ctx: OpCtx, args: { seat: Seat; age: number; set?: string }): CardId | null {
    const picked = drawTarget(ctx, args.seat, args.age, "chainAchieve", args.set);
    if (picked === null) return null;
    ctx.move(picked.card, picked.deck, Z.achievements(args.seat, picked.age));
    return picked.card;
  },

  opMeld(
    ctx: OpCtx,
    args: { seat: Seat; card: CardId; from?: Source; owner?: Seat; fromAction?: boolean },
  ): boolean {
    const owner = args.owner ?? args.seat;
    const from = args.from ?? "hand";
    const to = Z.board(args.seat, cardOf(ctx, args.card).color);
    const before = ctx.pile(to);
    const prevCount = before.cards.length;
    const prevSplay = before.attrs.splay as Splay;
    const prevTopCard = before.cards[before.cards.length - 1] ?? null;
    const startEpoch = subGameStateOf(ctx).epoch;
    const moved = take(ctx, owner, args.card, from, to, "top");
    if (moved) {
      ctx.hook("meldTriggers", {
        seat: args.seat,
        card: args.card,
        from,
        owner,
        fromAction: Boolean(args.fromAction),
        prevCount,
        prevSplay,
        prevTopCard,
        startEpoch,
      });
    }
    return moved;
  },

  opTuck(ctx: OpCtx, args: { seat: Seat; card: CardId; from?: Source; owner?: Seat }): boolean {
    const to = Z.board(args.seat, cardOf(ctx, args.card).color);
    return take(ctx, args.owner ?? args.seat, args.card, args.from ?? "hand", to, "bottom");
  },

  /**
   * Scores a card. `revealed` shows a card taken from a non-board pile to
   * everyone first; a board card is public already.
   */
  opScore(
    ctx: OpCtx,
    args: { seat: Seat; card: CardId; from?: Source; owner?: Seat; revealed?: boolean },
  ): boolean {
    const owner = args.owner ?? args.seat;
    const from = args.from ?? "hand";
    const pile = sourcePile(ctx, owner, args.card, from);
    if (!pile) return false;
    if (args.revealed === true && pile.zone !== "board") ctx.reveal(args.card, pile);
    return take(ctx, owner, args.card, from, Z.score(args.seat), "top");
  },

  /** Returns a card to the bottom of its set's age deck (resolved via `base.deckForCard`). */
  opReturn(ctx: OpCtx, args: { seat?: Seat; card: CardId; from?: Source }): boolean {
    const card = cardOf(ctx, args.card);
    const to = ctx.query<PileRef>("base.deckForCard", { set: card.set, age: card.age });
    return take(ctx, args.seat, args.card, args.from ?? "hand", to, "bottom");
  },

  /** Places a card on top of its set's age deck (resolved via `base.deckForCard`). */
  opPlaceOnTopOfDeck(ctx: OpCtx, args: { seat?: Seat; card: CardId; from?: Source }): boolean {
    const card = cardOf(ctx, args.card);
    const to = ctx.query<PileRef>("base.deckForCard", { set: card.set, age: card.age });
    return take(ctx, args.seat, args.card, args.from ?? "hand", to, "top");
  },

  opTransfer(
    ctx: OpCtx,
    args: { from: Seat; to: Seat; card: CardId; source: Source; dest: Dest; at?: "top" | "bottom" },
  ): boolean {
    const { pile, at } = destPile(ctx, args.to, args.card, args.dest, args.at);
    return take(ctx, args.from, args.card, args.source, pile, at);
  },

  opSplay(ctx: OpCtx, args: { seat: Seat; color: string; direction: Splay; actor?: Seat }): boolean {
    if (!canSplay(ctx, args.seat, args.color, args.direction)) return false;
    ctx.setAttr(Z.board(args.seat, args.color), "splay", args.direction);
    return true;
  },

  opAchieve(ctx: OpCtx, args: { seat: Seat; age: number }): boolean {
    const cards = ctx.pile(Z.pool(args.age)).cards;
    const top = cards[cards.length - 1];
    if (top === undefined) return false;
    ctx.move(top, Z.pool(args.age), Z.achievements(args.seat, args.age));
    return true;
  },

  /** Achieves a specific card from any zone into `seat`'s standard achievements pile of its age. */
  opAchieveCard(
    ctx: OpCtx,
    args: { seat: Seat; card: CardId; from?: Source; owner?: Seat; fromAction?: boolean },
  ): boolean {
    const owner = args.owner ?? args.seat;
    const to = Z.achievements(args.seat, cardOf(ctx, args.card).age);
    return take(ctx, owner, args.card, args.from ?? "hand", to, "top");
  },

  opClaimSpecial(ctx: OpCtx, args: { seat: Seat; id: string }): boolean {
    const pool = ctx.store<string[]>("specialPool");
    if (!pool.includes(args.id)) return false;
    ctx.setStore(
      "specialPool",
      pool.filter((id) => id !== args.id),
    );
    ctx.setStore("specials", [...specialsOf(ctx, args.seat), args.id], args.seat);
    return true;
  },

  /** Registers an expansion special achievement id into the shared `specialPool`. */
  opRegisterSpecial(ctx: OpCtx, args: { id: string }): boolean {
    if (!cfg(ctx).achievements.specialEnabled) return false;
    const pool = ctx.store<string[]>("specialPool");
    if (pool.includes(args.id)) return false;
    ctx.setStore("specialPool", [...pool, args.id].sort());
    return true;
  },

  /** Shows a card to everyone (or `audience`). */
  opReveal(ctx: OpCtx, args: { seat?: Seat; card: CardId; from: Source; audience?: Audience }): boolean {
    const pile = sourcePile(ctx, args.seat, args.card, args.from);
    if (!pile) return false;
    ctx.reveal(args.card, pile, args.audience);
    return true;
  },

  /** Shows every card in a seat's hand/score or any explicit `PileRef`; returns revealed card ids. */
  opRevealZone(
    ctx: OpCtx,
    args: { seat?: Seat; zone?: "hand" | "score"; pile?: PileRef; audience?: Audience },
  ): CardId[] {
    const ref: PileRef | null =
      args.pile !== undefined
        ? args.pile
        : args.seat !== undefined && args.zone === "score"
          ? Z.score(args.seat)
          : args.seat !== undefined && (args.zone === undefined || args.zone === "hand")
            ? Z.hand(args.seat)
            : null;
    if (!ref) return [];
    const cards = ctx.pile(ref).cards;
    for (const card of cards) ctx.reveal(card, ref, args.audience);
    return cards;
  },

  /** Deterministic coin flip via the kernel CSPRNG. */
  opFlipCoin(ctx: OpCtx): boolean {
    return ctx.randomInt(2) === 1;
  },

  /** Moves a card to the junk pile of its age. */
  opJunk(ctx: OpCtx, args: { seat?: Seat; card: CardId; from?: Source }): boolean {
    const to = Z.junk(cardOf(ctx, args.card).age);
    return take(ctx, args.seat, args.card, args.from ?? "hand", to, "top");
  },

  /** Junks every card in the deck(s) resolved by `base.decksForAge`; returns how many. */
  opJunkDeck(ctx: OpCtx, args: { age: number; set?: string }): number {
    const decks = ctx.query<PileRef[]>("base.decksForAge", {
      age: args.age,
      ...(args.set !== undefined ? { set: args.set } : {}),
    });
    let count = 0;
    for (const deck of decks) {
      count += ctx.pile(deck).cards.length;
      junkAll(ctx, deck, true);
    }
    return count;
  },

  /** Junks the available standard achievement of one age. */
  opJunkAchievement(ctx: OpCtx, args: { age: number }): boolean {
    const cards = ctx.pile(Z.pool(args.age)).cards;
    const top = cards[cards.length - 1];
    if (top === undefined) return false;
    ctx.move(top, Z.pool(args.age), Z.junk(cardOf(ctx, top).age));
    return true;
  },

  /** Moves an available special achievement to the junk. */
  opJunkSpecial(ctx: OpCtx, args: { id: string }): boolean {
    const pool = ctx.store<string[]>("specialPool");
    if (!pool.includes(args.id)) return false;
    ctx.setStore(
      "specialPool",
      pool.filter((id) => id !== args.id),
    );
    ctx.setStore("junkedSpecials", [...ctx.store<string[]>("junkedSpecials"), args.id]);
    return true;
  },

  /** Makes a junked special achievement available again (the pool stays sorted). */
  opRestoreSpecial(ctx: OpCtx, args: { id: string }): boolean {
    const junked = ctx.store<string[]>("junkedSpecials");
    if (!junked.includes(args.id)) return false;
    ctx.setStore(
      "junkedSpecials",
      junked.filter((id) => id !== args.id),
    );
    ctx.setStore("specialPool", [...ctx.store<string[]>("specialPool"), args.id].sort());
    return true;
  },

  /**
   * Swaps two sets of cards between two piles (hand, score, or any `PileRef`).
   * Cards no longer in their pile are skipped; false when nothing moved. Each
   * side's cards land on top of the other pile in the order given.
   */
  opExchange(
    ctx: OpCtx,
    args: {
      a: Seat;
      zoneA: ExchangeZone;
      cardsA: CardId[];
      b: Seat;
      zoneB: ExchangeZone;
      cardsB: CardId[];
    },
  ): boolean {
    const pileA = isPileRef(args.zoneA) ? args.zoneA : args.zoneA === "hand" ? Z.hand(args.a) : Z.score(args.a);
    const pileB = isPileRef(args.zoneB) ? args.zoneB : args.zoneB === "hand" ? Z.hand(args.b) : Z.score(args.b);
    const resolveSide = (
      seat: Seat,
      zone: ExchangeZone,
      cards: CardId[],
    ): Array<{ card: CardId; from: PileRef }> => {
      const out: Array<{ card: CardId; from: PileRef }> = [];
      const seen = new Set<CardId>();
      for (const card of cards) {
        if (seen.has(card)) continue;
        seen.add(card);
        const from =
          zone === "hand"
            ? sourcePile(ctx, seat, card, "hand")
            : isPileRef(zone)
              ? ctx.pile(zone).cards.includes(card)
                ? zone
                : null
              : scorePileOf(ctx, seat).includes(card)
                ? Z.score(seat)
                : null;
        if (from) out.push({ card, from });
      }
      return out;
    };
    const pulledA = resolveSide(args.a, args.zoneA, args.cardsA);
    const pulledB = resolveSide(args.b, args.zoneB, args.cardsB);
    if (pulledA.length === 0 && pulledB.length === 0) return false;
    let moved = false;
    for (const { card, from } of pulledA) {
      if (!samePile(from, pileB)) {
        ctx.move(card, from, pileB);
        moved = true;
      }
    }
    for (const { card, from } of pulledB) {
      if (!samePile(from, pileA)) {
        ctx.move(card, from, pileA);
        moved = true;
      }
    }
    if (!moved) return false;
    if (pileA.zone === "board" && ctx.pile(pileA).cards.length < 2 && ctx.pile(pileA).attrs.splay !== "none") {
      ctx.setAttr(pileA, "splay", "none");
    }
    if (pileB.zone === "board" && ctx.pile(pileB).cards.length < 2 && ctx.pile(pileB).attrs.splay !== "none") {
      ctx.setAttr(pileB, "splay", "none");
    }
    return true;
  },

  /**
   * Eliminates a seat: its hand, board (each colour bottom to top), score pile
   * and standard achievements go to the junk, its special achievements to the
   * junked specials. If at most one seat is left, the game ends.
   */
  opEliminate(ctx: OpCtx, args: { seat: Seat }): boolean {
    const { seat } = args;
    if (isEliminated(ctx, seat)) return false;
    junkAll(ctx, Z.hand(seat), false);
    for (const color of COLORS) {
      const pile = Z.board(seat, color);
      junkAll(ctx, pile, false);
      if (ctx.pile(pile).attrs.splay !== "none") ctx.setAttr(pile, "splay", "none");
    }
    junkAll(ctx, Z.score(seat), false);
    for (let age = 0; age <= cfg(ctx).ages.max; age++) junkAll(ctx, Z.achievements(seat, age), false);
    const specials = specialsOf(ctx, seat);
    if (specials.length > 0) {
      ctx.setStore("junkedSpecials", [...ctx.store<string[]>("junkedSpecials"), ...specials]);
      ctx.setStore("specials", [], seat);
    }
    ctx.setStore("eliminated", [...ctx.store<string[]>("eliminated"), seat]);
    ctx.hook("onEliminate", { seat });
    const active = activeSeats(ctx);
    if (active.length <= 1) ctx.op("endGame", { winners: active, reason: "card_effect" });
    return true;
  },

  /**
   * Unified victory gate: every win condition passes through `victoryCheck`
   * here before `finish()`. `deck_exhaustion` may have its winners/reason
   * redirected by `victoryCheck`, and may only be cancelled when a sub-game
   * unwind sets `forceCancel: true`.
   */
  opEndGame(ctx: OpCtx, args: { winners: Seat[]; reason: string }): boolean {
    const cancellable = args.reason !== "deck_exhaustion";
    const verdict = ctx.reduceHook<{ winners: Seat[]; reason: string; cancel?: boolean; forceCancel?: boolean }>(
      "victoryCheck",
      { winners: args.winners, reason: args.reason, cancellable },
      { winners: args.winners, reason: args.reason },
    );
    if (verdict.cancel && (cancellable || verdict.forceCancel)) return false;
    return ctx.finish(verdict.winners, verdict.reason);
  },

  /**
   * Begins a nested sub-game: bumps `subGameState.epoch`, increments `depth`,
   * sets `skipAdvance`, snapshots `base` turn/specials/eliminated/splays, and
   * resets per-seat specials, board splays, and turn counters for the sub-game.
   */
  opSubGameBegin(ctx: OpCtx): number {
    const cur = ctx.store<InternalSubGameState>("subGameState");
    const seats = ctx.seats();
    const specials: Record<Seat, string[]> = {};
    const splays: Record<Seat, Record<string, Splay>> = {};
    for (const seat of seats) {
      specials[seat] = [...specialsOf(ctx, seat)];
      splays[seat] = {};
      for (const color of COLORS) {
        splays[seat]![color] = boardPile(ctx, seat, color).splay;
      }
    }
    const snapshot: BaseSubGameSnapshot = {
      turn: { ...turnOf(ctx) },
      specials,
      eliminated: [...eliminatedSeats(ctx)],
      splays,
    };
    const nextDepth = cur.depth + 1;
    ctx.setStore("subGameState", {
      epoch: cur.epoch + 1,
      depth: nextDepth,
      skipAdvance: true,
      snapshots: [...(cur.snapshots ?? []), snapshot],
    });
    ctx.setStore("turn", {
      phase: "playing",
      active: 0,
      actionsRemaining: 0,
      turnNumber: 0,
      turnsStarted: 0,
    } satisfies TurnState);
    for (const seat of seats) {
      if (specialsOf(ctx, seat).length > 0) ctx.setStore("specials", [], seat);
      for (const color of COLORS) {
        const pile = Z.board(seat, color);
        if (boardPile(ctx, seat, color).splay !== "none") ctx.setAttr(pile, "splay", "none");
      }
    }
    return nextDepth;
  },

  /**
   * Ends the innermost sub-game: bumps `epoch`, decrements `depth`, clears
   * `skipAdvance`, restores parent `turn`, `eliminated`, `splays`, and merges
   * the single non-parent-eliminated winner's sub-game specials into parent
   * `specials` while moving all other sub-game specials to `junkedSpecials`.
   */
  opSubGameEnd(ctx: OpCtx, args?: { winner?: Seat | null }): boolean {
    const cur = ctx.store<InternalSubGameState>("subGameState");
    const stack = cur.snapshots ?? [];
    if (stack.length === 0) return false;
    const snapshot = stack[stack.length - 1]!;
    const seats = ctx.seats();
    const winner =
      typeof args?.winner === "string" && seats.includes(args.winner) && !snapshot.eliminated.includes(args.winner)
        ? args.winner
        : null;

    const winnerSubSpecials = winner ? [...specialsOf(ctx, winner)] : [];
    const loserSubSpecials: string[] = [];
    for (const seat of seats) {
      if (seat === winner) continue;
      loserSubSpecials.push(...specialsOf(ctx, seat));
    }

    ctx.setStore("turn", snapshot.turn);
    ctx.setStore("eliminated", snapshot.eliminated);
    for (const seat of seats) {
      const restored = [...(snapshot.specials[seat] ?? [])];
      if (seat === winner) {
        for (const id of winnerSubSpecials) {
          if (!restored.includes(id)) restored.push(id);
        }
      }
      ctx.setStore("specials", restored, seat);
    }
    if (loserSubSpecials.length > 0) {
      const junked = [...ctx.store<string[]>("junkedSpecials")];
      for (const id of loserSubSpecials) {
        if (!junked.includes(id)) junked.push(id);
      }
      ctx.setStore("junkedSpecials", junked);
    }
    for (const seat of seats) {
      for (const color of COLORS) {
        const splay = snapshot.splays[seat]?.[color] ?? "none";
        ctx.setAttr(Z.board(seat, color), "splay", splay);
      }
    }

    const remaining = stack.slice(0, -1);
    ctx.setStore("subGameState", {
      epoch: cur.epoch + 1,
      depth: Math.max(0, cur.depth - 1),
      skipAdvance: false,
      ...(remaining.length > 0 ? { snapshots: remaining } : {}),
    });
    return true;
  },

  opClearSubGameSkipAdvance(ctx: OpCtx): void {
    const cur = ctx.store<InternalSubGameState>("subGameState");
    if (cur.skipAdvance) {
      ctx.setStore("subGameState", { ...cur, skipAdvance: false });
    }
  },
};
