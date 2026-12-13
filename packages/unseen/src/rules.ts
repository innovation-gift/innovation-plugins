import { cardOf, COLORS, isCardImplemented, type Source, type TurnState } from "@innovation/card-sdk";
import type { CardId, Ctx, OpCtx, PileRef, Seat } from "@innovation/engine";
import {
  baseCfg,
  highestTopOf,
  safeLimitOf,
  safeOf,
  topCardsOf,
  UNSEEN_CARD_DATA,
  unseenCfg,
  UZ,
} from "./model.js";

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface AchieveFromSafeArgs {
  type?: string;
  seat: Seat;
  age?: unknown;
  fromSafeIndex?: unknown;
}

function validateSafeAchieve(ctx: Ctx, args: AchieveFromSafeArgs): { idx: number; card: CardId; age: number } {
  ctx.invoke("base", "assertTurnAction", { seat: args.seat });
  const safe = safeOf(ctx, args.seat);
  const idx = args.fromSafeIndex;
  if (typeof idx !== "number" || !Number.isSafeInteger(idx) || idx < 0 || idx >= safe.length) {
    ctx.reject("INVALID_SAFE_INDEX");
  }
  const card = safe[idx]!;
  const age = cardOf(ctx, card).age;
  if (args.age !== undefined) {
    if (typeof args.age !== "number" || !Number.isSafeInteger(args.age) || args.age < 0) {
      ctx.reject("INVALID_AGE");
    }
    if (args.age !== age) {
      ctx.reject("SAFE_AGE_MISMATCH", { age });
    }
  }
  if (ctx.query<number>("base.achieveMaxAge", { seat: args.seat }) < age) {
    ctx.reject("TOP_CARD_TOO_LOW", { age });
  }
  const required = ctx.slot<number>("achieve.cost", { seat: args.seat, age });
  if (ctx.query<number>("base.scoreTotal", { seat: args.seat }) < required) {
    ctx.reject("SCORE_TOO_LOW", { age, required });
  }
  return { idx, card, age };
}

function orderedDecksForAge(ctx: Ctx, age: number): PileRef[] {
  const decks = ctx.query<PileRef[]>("base.decksForAge", { age });
  const preferredZone = unseenCfg(ctx).draw.deckOrder === "base_first" ? "deck" : "unseenDeck";
  const preferred = decks.filter((d) => d.zone === preferredZone);
  const rest = decks.filter((d) => d.zone !== preferredZone);
  return [...preferred, ...rest];
}

function qualifiesForUnseenSpecial(ctx: Ctx, seat: Seat, id: string): boolean {
  const highest = highestTopOf(ctx, seat);
  const delta = ctx.query<number>("base.specialAchievementDelta", { seat });
  const req = (n: number): number => Math.max(1, n - delta);
  switch (id) {
    case "unseen-confidence":
      return highest >= req(5) && safeOf(ctx, seat).length >= req(4);
    case "unseen-zen": {
      if (highest < req(6)) return false;
      const tops = topCardsOf(ctx, seat);
      return tops.length > 0 && tops.every((card) => cardOf(ctx, card).value % 2 === 0);
    }
    case "unseen-anonymity":
      return highest >= req(7) && !ctx.store<boolean>("everClaimedStandard", seat);
    case "unseen-folklore":
      return highest >= req(8) && ctx.query<number>("base.iconCount", { seat, icon: "factory" }) === 0;
    case "unseen-mystery":
      return highest >= req(9) && topCardsOf(ctx, seat).length < COLORS.length;
    default:
      return false;
  }
}

export const unseenRuleHandlers = {
  /** Spawns and shuffles implemented Unseen age decks during `base`'s `prepareSupply` hook. */
  opUnseenPrepareSupply(ctx: OpCtx): void {
    const maxAge = baseCfg(ctx).ages.max;
    for (let age = 1; age <= maxAge; age++) {
      const ids = UNSEEN_CARD_DATA.cards
        .filter((card) => card.age === age && isCardImplemented(ctx, card.id))
        .sort((a, b) => a.order - b.order || compareIds(a.id, b.id))
        .map((card) => card.id);
      for (const id of ids) ctx.spawn(id, UZ.deck(age));
      if (ids.length > 0) ctx.shuffle(UZ.deck(age));
    }
  },

  /**
   * Moves a card into `seat`'s `safe` if below `unseen.safeLimit`.
   * Delegates the actual move to `base`'s `transfer` op so source board piles
   * unsplay cleanly under `base` zone ownership.
   */
  opSafeguard(ctx: OpCtx, args: { seat: Seat; card: CardId; from?: Source; owner?: Seat }): boolean {
    const safe = safeOf(ctx, args.seat);
    const limit = ctx.query<number>("unseen.safeLimit", { seat: args.seat });
    if (safe.length >= limit) return false;
    return ctx.op<boolean>("transfer", {
      from: args.owner ?? args.seat,
      to: args.seat,
      card: args.card,
      source: args.from ?? "hand",
      dest: UZ.safe(args.seat),
    });
  },

  /**
   * Draws a card directly into `seat`'s `safe` (never routing through `hand`,
   * so `safe.ownerCanSee === false` never leaks the secret to its owner via
   * move events); returns `null` when safe is full or the draw is cancelled.
   */
  opDrawAndSafeguard(ctx: OpCtx, args: { seat: Seat; age: number; set?: string }): CardId | null {
    const safe = safeOf(ctx, args.seat);
    const limit = ctx.query<number>("unseen.safeLimit", { seat: args.seat });
    if (safe.length >= limit) return null;
    return ctx.op<CardId | null>("draw", {
      seat: args.seat,
      age: args.age,
      purpose: "safeguard",
      to: UZ.safe(args.seat),
      ...(args.set !== undefined ? { set: args.set } : {}),
    });
  },

  /** Junks every card remaining in an eliminated seat's `safe`. */
  opUnseenClearSafe(ctx: OpCtx, args: { seat: Seat }): void {
    const ref = UZ.safe(args.seat);
    for (const card of [...safeOf(ctx, args.seat)]) {
      ctx.op("junk", { seat: args.seat, card, from: ref });
    }
  },

  /** Records that `seat` has claimed a standard achievement (disqualifying `unseen-anonymity`). */
  opUnseenMarkStandardAchieved(ctx: OpCtx, args: { seat: Seat }): void {
    ctx.setStore("everClaimedStandard", true, args.seat);
  },

  /** Pushes a temporary U081 visibility delegation onto the stack. */
  opPushDelegatedViewer(ctx: OpCtx, args: { owner: Seat; viewer: Seat }): void {
    const stack = ctx.store<Array<{ owner: Seat; viewer: Seat }>>("delegatedViewer");
    ctx.setStore("delegatedViewer", [...stack, { owner: args.owner, viewer: args.viewer }]);
  },

  /** Pops the most recent temporary U081 visibility delegation from the stack. */
  opPopDelegatedViewer(ctx: OpCtx): void {
    const stack = ctx.store<Array<{ owner: Seat; viewer: Seat }>>("delegatedViewer");
    if (stack.length > 0) ctx.setStore("delegatedViewer", stack.slice(0, -1));
  },

  /** Clears all temporary U081 visibility delegations (backstop after dogma/abort). */
  opClearDelegatedViewers(ctx: OpCtx): void {
    if (ctx.store<unknown[]>("delegatedViewer").length > 0) {
      ctx.setStore("delegatedViewer", []);
    }
  },

  onPrepareSupply(ctx: Ctx): void {
    ctx.op("unseenPrepareSupply", {});
    for (const id of unseenCfg(ctx).achievements.special) {
      ctx.op("registerSpecial", { id });
    }
  },

  onEliminate(ctx: Ctx, input: { seat: Seat }): void {
    ctx.op("unseenClearSafe", { seat: input.seat });
  },

  /** Claims qualifying Unseen special achievements in seat order provided by `base`. */
  onSpecialCheck(ctx: Ctx, input: { seats: Seat[] }): void {
    if (ctx.store<string[]>("specialPool").length === 0) return;
    for (const seat of input.seats) {
      for (const id of ctx.store<string[]>("specialPool")) {
        if (qualifiesForUnseenSpecial(ctx, seat, id)) {
          ctx.op("claimSpecial", { seat, id });
        }
      }
    }
  },

  /**
   * Tracks standard achievement claims across `achieve`, `achieveCard`, and
   * `chainAchieve`. Guarded on truthy `result` so failed/cancelled ops never
   * flip the flag or increment `ctx.changes()`.
   */
  afterStandardAchieve(ctx: Ctx, input: { args: { seat?: Seat }; result: unknown }): void {
    if (!input.result) return;
    const seat = input.args.seat;
    if (typeof seat !== "string") return;
    if (ctx.store<boolean>("everClaimedStandard", seat)) return;
    ctx.op("unseenMarkStandardAchieved", { seat });
  },

  /**
   * Overrides `setup.deal` to deal `unseen.setup.dealUnseenAge1` Age 1 Unseen
   * cards (falling back to Base if depleted) plus the remainder from Base.
   */
  slotSetupDeal(ctx: Ctx, input: { seats: Seat[]; startingHandSize: number }): void {
    const wantUnseen = Math.min(unseenCfg(ctx).setup.dealUnseenAge1, input.startingHandSize);
    for (const seat of input.seats) {
      let dealtUnseen = 0;
      for (let i = 0; i < wantUnseen; i++) {
        if (ctx.pile(UZ.deck(1)).cards.length === 0) break;
        const drawn = ctx.op<CardId | null>("draw", { seat, age: 1, set: "unseen", purpose: "draw" });
        if (drawn !== null) dealtUnseen++;
      }
      const baseCount = input.startingHandSize - dealtUnseen;
      if (baseCount > 0) ctx.op("deal", { seat, count: baseCount });
    }
  },

  /**
   * Overrides `draw.selectDeck`: always honors explicit `input.set` first via
   * `base.decksForAge`, otherwise orders all registered age decks (including
   * any third-party/other expansions) per `unseen.draw.deckOrder`.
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
          : orderedDecksForAge(ctx, a);
      for (const deck of decks) {
        if (ctx.pile(deck).cards.length > 0) return { deck, age: a };
      }
    }
    return null;
  },

  onAfterDogma(ctx: Ctx): void {
    if (ctx.store<unknown[]>("delegatedViewer").length > 0) {
      ctx.op("unseenClearDelegatedViewers", {});
    }
  },

  /** Zone-scoped `"visibility"` hook for `safe`: reveals faces to owner only when `safe.ownerCanSee` is true. */
  onSafeVisibility(
    ctx: Ctx,
    input: { zone: string; seat?: Seat; viewer: Seat | null },
  ): { cards?: boolean; count?: boolean } | null {
    if (input.zone !== "safe") return null;
    if (!unseenCfg(ctx).safe.ownerCanSee) return null;
    if (input.viewer !== null && input.seat !== undefined && input.viewer === input.seat) {
      return { cards: true };
    }
    return null;
  },

  /**
   * Temporary U081 visibility widening: allows a delegated decision-maker to
   * inspect piles `owner` can see (`hand`, `score`, and `safe` iff `ownerCanSee`).
   * Returns `null` unconditionally once the match finishes (closing finish-unwind leaks).
   */
  onDelegatedVisibility(
    ctx: Ctx,
    input: { zone: string; seat?: Seat; viewer: Seat | null },
  ): { cards?: boolean; count?: boolean } | null {
    if (ctx.finished()) return null;
    if (input.viewer === null || input.seat === undefined) return null;
    if (input.zone === "safe" && !unseenCfg(ctx).safe.ownerCanSee) return null;
    if (input.zone !== "hand" && input.zone !== "score" && input.zone !== "safe") return null;
    const stack = ctx.store<Array<{ owner: Seat; viewer: Seat }>>("delegatedViewer");
    if (stack.some((entry) => entry.owner === input.seat && entry.viewer === input.viewer)) {
      return { cards: true };
    }
    return null;
  },

  qSafeLimit(ctx: Ctx, input: { seat: Seat }): number {
    return safeLimitOf(ctx, input.seat);
  },

  qOrderedDecksForAge(ctx: Ctx, input: { age: number }): PileRef[] {
    return orderedDecksForAge(ctx, input.age);
  },

  qTeleprompterMode(ctx: Ctx): string {
    return unseenCfg(ctx).teleprompter.mode;
  },

  modDeckForCard(_ctx: Ctx, { input, value }: { input: { set: string; age: number }; value: PileRef }): PileRef {
    return input.set === "unseen" ? UZ.deck(input.age) : value;
  },

  modDecksForAge(_ctx: Ctx, { input, value }: { input: { age: number; set?: string }; value: PileRef[] }): PileRef[] {
    if (input.age < 1) return value;
    if (input.set !== undefined && input.set !== "unseen") return value;
    return [...value, UZ.deck(input.age)];
  },

  modAchievementTarget(ctx: Ctx, { value }: { value: number }): number {
    return value + unseenCfg(ctx).achievementTargetDelta;
  },

  /** Additive legal actions: `achieve` variants targeting eligible cards in `seat`'s `safe`. */
  legal(ctx: Ctx, input: { seat: Seat }): unknown[] {
    const { seat } = input;
    const eliminated = ctx.store<Seat[]>("eliminated");
    if (eliminated.includes(seat)) return [];
    const turn = ctx.store<TurnState>("turn");
    if (turn.phase !== "playing") return [];
    if (ctx.seats()[turn.active] !== seat || turn.actionsRemaining <= 0) return [];

    const maxAge = ctx.query<number>("base.achieveMaxAge", { seat });
    const score = ctx.query<number>("base.scoreTotal", { seat });
    const safe = safeOf(ctx, seat);
    const out: unknown[] = [];
    for (let i = 0; i < safe.length; i++) {
      const age = cardOf(ctx, safe[i]!).age;
      if (maxAge < age) continue;
      const required = ctx.slot<number>("achieve.cost", { seat, age });
      if (score < required) continue;
      out.push({ type: "achieve", seat, age, fromSafeIndex: i, required });
    }
    return out;
  },

  /** Read-only validator for `achieve` when `fromSafeIndex` is provided. */
  valAchieveFromSafe(ctx: Ctx, { args }: { args: AchieveFromSafeArgs }) {
    if (args.fromSafeIndex === undefined) return { action: "pass" };
    if ((args as { fromBoardColor?: unknown }).fromBoardColor !== undefined) {
      ctx.reject("CONFLICTING_ACHIEVE_SOURCE");
    }
    validateSafeAchieve(ctx, args);
    return { action: "replace", result: null };
  },

  /** Executes `achieve` from `safe` via `base`'s `achieveCard` op and turn lifecycle. */
  intAchieveFromSafe(ctx: Ctx, { args }: { args: AchieveFromSafeArgs }) {
    if (args.fromSafeIndex === undefined) return { action: "pass" };
    if ((args as { fromBoardColor?: unknown }).fromBoardColor !== undefined) {
      ctx.reject("CONFLICTING_ACHIEVE_SOURCE");
    }
    const { card } = validateSafeAchieve(ctx, args);
    ctx.op("spendAction");
    ctx.op("achieveCard", { seat: args.seat, card, from: UZ.safe(args.seat), owner: args.seat, fromAction: true });
    ctx.invoke("base", "finishAction");
    return { action: "replace", result: null };
  },
};
