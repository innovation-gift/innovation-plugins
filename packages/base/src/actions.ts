import type { CardId, Ctx, Seat } from "@innovation/engine";
import type { EffectInput, EffectOutput, ScopeState } from "./cardctx.js";
import {
  cardOf,
  cfg,
  COLORS,
  effectHandlerName,
  effectsOf,
  handOf,
  isDistant,
  isEliminated,
  opponentsInTurnOrder,
  subGameStateOf,
  turnOf,
} from "./model.js";
import { advanceTurn, assertTurnAction, checkSpecials, checkVictory } from "./rules.js";
import type { AchieveEligibility, DogmaEligibility, DogmaFrame } from "./slots.js";

export const PLUGIN_ID = "base";

type ActionOf<T> = { seat: Seat } & T;

function setupHandler(ctx: Ctx): void {
  const config = cfg(ctx);
  const seats = ctx.seats();
  if (seats.length < config.players.min || seats.length > config.players.max) {
    ctx.reject("INVALID_PLAYER_COUNT", { min: config.players.min, max: config.players.max, got: seats.length });
  }
  ctx.op("prepareSupply");
  ctx.hook("prepareSupply", { seats, maxAge: config.ages.max });
  ctx.slot("setup.achievements");
  ctx.slot("setup.deal", { seats, startingHandSize: config.setup.startingHandSize });
}

function validateInitialMeld(ctx: Ctx, action: ActionOf<{ card: CardId }>): void {
  const turn = turnOf(ctx);
  if (turn.phase !== "setup") ctx.reject("INVALID_PHASE", { phase: turn.phase });
  if (ctx.store<boolean>("meldCommitted", action.seat)) ctx.reject("ALREADY_COMMITTED");
  if (typeof action.card !== "string") ctx.reject("INVALID_CARD");
  if (!handOf(ctx, action.seat).includes(action.card)) ctx.reject("CARD_NOT_IN_HAND");
}

/** Hidden simultaneous commit; when every seat has committed, all melds are revealed together. */
function initialMeld(ctx: Ctx, action: ActionOf<{ card: CardId }>): void {
  validateInitialMeld(ctx, action);
  ctx.op("commitMeld", { seat: action.seat, card: action.card });
  if (ctx.seats().every((seat) => ctx.store<boolean>("meldCommitted", seat))) {
    const first = ctx.op<number>("revealMelds");
    ctx.op("startTurn", { index: first });
  }
}

function validateDraw(ctx: Ctx, action: ActionOf<object>): void {
  assertTurnAction(ctx, action.seat);
}

function drawAction(ctx: Ctx, action: ActionOf<object>): void {
  validateDraw(ctx, action);
  ctx.op("spendAction");
  ctx.op("draw", { seat: action.seat, age: ctx.query<number>("base.drawAge", { seat: action.seat }), purpose: "action" });
  advanceTurn(ctx);
}

function validateMeld(ctx: Ctx, action: ActionOf<{ card: CardId }>): void {
  assertTurnAction(ctx, action.seat);
  if (typeof action.card !== "string") ctx.reject("INVALID_CARD");
  if (!handOf(ctx, action.seat).includes(action.card)) ctx.reject("CARD_NOT_IN_HAND");
}

function meldAction(ctx: Ctx, action: ActionOf<{ card: CardId }>): void {
  validateMeld(ctx, action);
  ctx.op("spendAction");
  ctx.op("meld", { seat: action.seat, card: action.card, fromAction: true });
  advanceTurn(ctx);
}

function validateAchieve(ctx: Ctx, action: ActionOf<{ age: number }>): void {
  assertTurnAction(ctx, action.seat);
  const elig = ctx.slot<AchieveEligibility>("achieve.eligibility", { seat: action.seat, age: action.age });
  if (!elig.ok) ctx.reject(elig.code, elig.params);
}

function achieveAction(ctx: Ctx, action: ActionOf<{ age: number }>): void {
  validateAchieve(ctx, action);
  ctx.op("spendAction");
  ctx.op("achieve", { seat: action.seat, age: action.age });
  advanceTurn(ctx);
}

/** One dogma scope: the dogma action itself, or one self/super-execution inside it. */
interface Scope {
  id: number;
  parent: number | null;
  activator: Seat;
  depth: number;
  selfExecute: boolean;
  /** A child execution started, directly or not, by a sharing seat's effect. */
  triggeredBySharing: boolean;
  /** True when optional ("may") choices are forced mandatory inside this scope. */
  forceOptional: boolean;
  /** When non-null, decisions for `activator` are routed to this seat (e.g. U081). */
  decisionSeat: Seat | null;
  /** True only on the root scope of a promoted Forecast card's foreseen dogma. */
  foreseen: boolean;
  mutated: boolean;
  /** Whether the most recently closed direct child scope mutated game state (one-shot). */
  lastChildMutated: boolean;
  anyOpponentShared: boolean;
  aborted: boolean;
  parleyShareDecision: Record<Seat, "paid" | "declined">;
  parleyDemandDecision: Record<Seat, "avoided" | "accepted">;
  state: ScopeState;
}

function newScope(
  id: number,
  parent: Scope | null,
  activator: Seat,
  triggeredBySharing: boolean,
  selfExecute: boolean,
  forceOptional = false,
  decisionSeat: Seat | null = null,
  foreseen = false,
): Scope {
  return {
    id,
    parent: parent?.id ?? null,
    activator,
    depth: parent === null ? 0 : parent.depth + 1,
    selfExecute,
    triggeredBySharing,
    forceOptional,
    decisionSeat,
    foreseen,
    mutated: false,
    lastChildMutated: false,
    anyOpponentShared: false,
    aborted: false,
    parleyShareDecision: {},
    parleyDemandDecision: {},
    state: { demandTransferred: false, demandReturned: false, data: {} },
  };
}

function buildFullDogmaFrames(
  ctx: Ctx,
  params: {
    seat: Seat;
    color: string;
    cardId: CardId;
    boardOwner: Seat;
    scopeId: number;
    mode: "dogma" | "superExecute";
    endorsed?: boolean;
    auspice?: boolean;
    soleMajoritySeat?: Seat | null;
  },
): DogmaFrame[] {
  const card = cardOf(ctx, params.cardId);
  const featured = card.featuredIcon;
  const rawMine = featured === null ? 0 : ctx.query<number>("base.iconCount", { seat: params.seat, icon: featured });
  const rawOpponents = opponentsInTurnOrder(ctx, params.seat).map((opp) => ({
    seat: opp,
    icons: featured === null ? 0 : ctx.query<number>("base.iconCount", { seat: opp, icon: featured }),
  }));
  const eligCounts = ctx.reduceHook<{
    mine: number;
    opponents: Array<{ seat: Seat; icons: number; forceShare?: boolean }>;
  }>(
    "beforeSharingEligibility",
    {
      seat: params.seat,
      card: card.id,
      featured,
      auspice: Boolean(params.auspice),
      soleMajoritySeat: params.soleMajoritySeat ?? null,
      mode: params.mode,
      boardOwner: params.boardOwner,
      color: params.color,
    },
    { mine: rawMine, opponents: rawOpponents },
  );

  if (params.soleMajoritySeat === params.seat) {
    const maxOpp = eligCounts.opponents.reduce((m, o) => Math.max(m, o.icons), 0);
    eligCounts.mine = Math.max(eligCounts.mine, maxOpp + 1);
  } else if (params.soleMajoritySeat != null) {
    for (const opp of eligCounts.opponents) {
      if (opp.seat === params.soleMajoritySeat) {
        opp.icons = Math.max(opp.icons, eligCounts.mine + 1);
      }
    }
  }

  const initialFrames: DogmaFrame[] = [];
  const makeFrame = (actor: Seat, ordinal: number, demand: boolean, sharing: boolean): DogmaFrame => ({
    scope: params.scopeId,
    card: card.id,
    ordinal,
    actor,
    activator: params.seat,
    demand,
    sharing,
  });
  for (const effect of effectsOf(card)) {
    if (effect.kind === "demand") {
      for (const opp of eligCounts.opponents) {
        if (opp.icons < eligCounts.mine) initialFrames.push(makeFrame(opp.seat, effect.ordinal, true, false));
      }
    } else if (effect.kind === "non_demand") {
      if (featured !== null) {
        for (const opp of eligCounts.opponents) {
          if (opp.forceShare || opp.icons >= eligCounts.mine) {
            initialFrames.push(makeFrame(opp.seat, effect.ordinal, false, true));
          }
        }
      }
      initialFrames.push(makeFrame(params.seat, effect.ordinal, false, false));
    }
  }
  return ctx.reduceHook<DogmaFrame[]>(
    "dogmaBuildFrames",
    {
      seat: params.seat,
      color: params.color,
      card: card.id,
      boardOwner: params.boardOwner,
      scopeId: params.scopeId,
      featured,
      mine: eligCounts.mine,
      opponents: eligCounts.opponents,
      mode: params.mode,
      endorsed: params.mode === "dogma" && Boolean(params.endorsed),
    },
    initialFrames,
  );
}

function buildSelfExecuteFrames(
  ctx: Ctx,
  params: { seat: Seat; cardId: CardId; scopeId: number; nonDemandIndex?: number },
): DogmaFrame[] {
  const reqCard = cardOf(ctx, params.cardId);
  if (params.nonDemandIndex !== undefined) {
    const target = effectsOf(reqCard).filter((e) => e.kind === "non_demand")[params.nonDemandIndex];
    return target
      ? [
          {
            scope: params.scopeId,
            card: params.cardId,
            ordinal: target.ordinal,
            actor: params.seat,
            activator: params.seat,
            demand: false,
            sharing: false,
          },
        ]
      : [];
  }
  const initialSelfFrames: DogmaFrame[] = effectsOf(reqCard)
    .filter((e) => e.kind === "non_demand")
    .map((e) => ({
      scope: params.scopeId,
      card: params.cardId,
      ordinal: e.ordinal,
      actor: params.seat,
      activator: params.seat,
      demand: false,
      sharing: false,
    }));
  return ctx.reduceHook<DogmaFrame[]>(
    "dogmaBuildFrames",
    {
      seat: params.seat,
      color: reqCard.color,
      card: reqCard.id,
      boardOwner: params.seat,
      scopeId: params.scopeId,
      featured: reqCard.featuredIcon,
      mine: 0,
      opponents: [],
      mode: "selfExecute",
      endorsed: false,
    },
    initialSelfFrames,
  );
}

type FrameQueueEntry =
  | { kind: "frame"; frame: DogmaFrame }
  | { kind: "afterRepeats"; scope: number; card: CardId; ordinal: number; actor: Seat; activator: Seat };

function runFrameQueue(
  ctx: Ctx,
  scopes: Scope[],
  frames: DogmaFrame[],
  options: { actionValueDelta: number; soleMajoritySeat: Seat | null; startEpoch: number },
): void {
  const queue: FrameQueueEntry[] = frames.map((frame) => ({ kind: "frame", frame }));
  let nextScope = scopes.length;
  const effectiveChanges = (): number => ctx.changes() - ctx.query<number>("base.bookkeepingChanges", {});

  const run = (current: DogmaFrame): void => {
    const scope = scopes.find((s) => s.id === current.scope)!;
    const lastChildMutated = Boolean(current.resumed && scope.lastChildMutated);
    scope.lastChildMutated = false;
    if (current.demand) {
      const demandVerdict = ctx.reduceHook<{ skip?: boolean }>(
        "beforeDemandAgainst",
        { card: current.card, ordinal: current.ordinal, actor: current.actor, activator: current.activator },
        {},
      );
      if (demandVerdict.skip) return;
      if (isDistant(ctx, current.activator, current.actor)) {
        const decision = scope.parleyDemandDecision[current.actor];
        if (decision === "avoided") return;
        if (decision === undefined && !current.resumed && !current.repeatCopy) {
          const hand = ctx.query<CardId[]>("base.effectiveHand", { seat: current.actor });
          if (hand.length === 0) {
            scope.parleyDemandDecision[current.actor] = "accepted";
          } else {
            const [picked] = ctx.choose({
              seat: current.actor,
              prompt: `base.parley_avoid_demand:${current.card}`,
              options: hand.map((id) => ({ id })),
              min: 0,
              max: 1,
              ordered: false,
            });
            if (picked !== undefined && ctx.op<boolean>("return", { seat: current.actor, card: picked, from: "hand" })) {
              scope.parleyDemandDecision[current.actor] = "avoided";
              return;
            }
            scope.parleyDemandDecision[current.actor] = "accepted";
          }
        }
      }
    }
    if (current.sharing && isDistant(ctx, current.activator, current.actor)) {
      const decision = scope.parleyShareDecision[current.actor];
      if (decision === "declined") return;
      if (decision === undefined) {
        const hand = ctx.query<CardId[]>("base.effectiveHand", { seat: current.actor });
        if (hand.length === 0) {
          scope.parleyShareDecision[current.actor] = "declined";
          return;
        }
        const [picked] = ctx.choose({
          seat: current.actor,
          prompt: `base.parley_share:${current.card}`,
          options: hand.map((id) => ({ id })),
          min: 0,
          max: 1,
          ordered: false,
        });
        if (picked !== undefined && ctx.op<boolean>("return", { seat: current.actor, card: picked, from: "hand" })) {
          scope.parleyShareDecision[current.actor] = "paid";
        } else {
          scope.parleyShareDecision[current.actor] = "declined";
          return;
        }
      }
    }
    const execVerdict = ctx.reduceHook<{ skip?: boolean; extraRepeats?: number; valueDelta?: number }>(
      "beforeExecuteEffect",
      {
        card: current.card,
        ordinal: current.ordinal,
        actor: current.actor,
        activator: current.activator,
        demand: current.demand,
        sharing: current.sharing,
        repeatCopy: Boolean(current.repeatCopy),
        resumed: Boolean(current.resumed),
      },
      {},
    );
    if (execVerdict.skip) return;

    const totalValueDelta = options.actionValueDelta + (execVerdict.valueDelta ?? 0);
    const input: EffectInput = {
      card: current.card,
      ordinal: current.ordinal,
      actor: current.actor,
      activator: current.activator,
      demand: current.demand,
      sharing: current.sharing,
      scope: {
        ...scope.state,
        depth: scope.depth,
        selfExecute: scope.selfExecute,
        forceOptional: scope.forceOptional,
        ...(scope.decisionSeat !== null ? { decisionSeat: scope.decisionSeat } : {}),
        ...(scope.foreseen ? { foreseen: true } : {}),
        ...(lastChildMutated ? { lastChildMutated: true } : {}),
        ...(totalValueDelta > 0 ? { valueDelta: totalValueDelta } : {}),
      },
    };
    const beforeChanges = effectiveChanges();
    const out = ctx.invoke<EffectOutput>(
      ctx.cardOwner(current.card),
      effectHandlerName(current.card, current.ordinal),
      input,
    );
    scope.state = out.scope;
    if (effectiveChanges() > beforeChanges) {
      scope.mutated = true;
      if (current.sharing) scope.anyOpponentShared = true;
    }

    if (typeof execVerdict.extraRepeats === "number" && execVerdict.extraRepeats > 0) {
      const copies: FrameQueueEntry[] = [];
      for (let i = 0; i < execVerdict.extraRepeats; i++) {
        copies.push({ kind: "frame", frame: { ...current, repeatCopy: true, resumed: false } });
      }
      copies.push({
        kind: "afterRepeats",
        scope: current.scope,
        card: current.card,
        ordinal: current.ordinal,
        actor: current.actor,
        activator: current.activator,
      });
      queue.splice(1, 0, ...copies);
    }

    for (const request of out.requests) {
      if (request.type === "abort") {
        for (const s of scopes) s.aborted = true;
        queue.splice(1);
        continue;
      }
      const reqCard = cardOf(ctx, request.card);
      if (request.type === "superExecute") {
        const child = newScope(nextScope++, scope, request.seat, current.sharing || scope.triggeredBySharing, false);
        const childFrames = buildFullDogmaFrames(ctx, {
          seat: request.seat,
          color: reqCard.color,
          cardId: reqCard.id,
          boardOwner: request.seat,
          scopeId: child.id,
          mode: "superExecute",
          endorsed: false,
          soleMajoritySeat: options.soleMajoritySeat,
        });
        if (childFrames.length === 0) {
          scope.lastChildMutated = false;
          if (request.resumeAfter) queue.splice(1, 0, { kind: "frame", frame: { ...current, resumed: true } });
          continue;
        }
        scopes.push(child);
        queue.splice(
          1,
          0,
          ...childFrames.map((frame): FrameQueueEntry => ({ kind: "frame", frame })),
          ...(request.resumeAfter ? ([{ kind: "frame", frame: { ...current, resumed: true } }] as const) : []),
        );
        continue;
      }
      const childDecisionSeat =
        request.decisionSeat ?? (request.seat === scope.activator ? scope.decisionSeat : null);
      const child = newScope(
        nextScope++,
        scope,
        request.seat,
        current.sharing || scope.triggeredBySharing,
        true,
        Boolean(request.forceOptional),
        childDecisionSeat,
      );
      const childFrames = buildSelfExecuteFrames(ctx, {
        seat: request.seat,
        cardId: request.card,
        scopeId: child.id,
        nonDemandIndex: request.nonDemandIndex,
      });
      if (childFrames.length === 0) {
        scope.lastChildMutated = false;
        if (request.resumeAfter) queue.splice(1, 0, { kind: "frame", frame: { ...current, resumed: true } });
        continue;
      }
      scopes.push(child);
      queue.splice(
        1,
        0,
        ...childFrames.map((frame): FrameQueueEntry => ({ kind: "frame", frame })),
        ...(request.resumeAfter ? ([{ kind: "frame", frame: { ...current, resumed: true } }] as const) : []),
      );
    }
  };

  // A finished child scope (self- or super-execution) hands its "changed state"
  // and sharing outcome up to its parent scope.
  const closeChildScopes = (): void => {
    while (scopes.length > 1) {
      const last = scopes[scopes.length - 1]!;
      if (queue.some((entry) => (entry.kind === "frame" ? entry.frame.scope : entry.scope) === last.id)) return;
      scopes.pop();
      const parent = scopes.find((s) => s.id === last.parent);
      if (!parent) continue;
      parent.lastChildMutated = last.mutated;
      if (last.anyOpponentShared && last.activator === parent.activator) parent.anyOpponentShared = true;
      if (!last.mutated) continue;
      parent.mutated = true;
      if (!parent.selfExecute && last.triggeredBySharing) parent.anyOpponentShared = true;
    }
  };

  while (queue.length > 0) {
    const entry = queue[0]!;
    if (entry.kind === "afterRepeats") {
      ctx.hook("afterExecuteRepeats", {
        card: entry.card,
        ordinal: entry.ordinal,
        actor: entry.actor,
        activator: entry.activator,
      });
    } else {
      const current = entry.frame;
      if (!isEliminated(ctx, current.actor)) {
        run(current);
      } else {
        const skippedScope = scopes.find((s) => s.id === current.scope);
        if (skippedScope) skippedScope.lastChildMutated = false;
      }
    }
    if (subGameStateOf(ctx).epoch !== options.startEpoch) {
      scopes[0]!.aborted = true;
      queue.length = 0;
      break;
    }
    queue.shift();
    closeChildScopes();
  }
}

/**
 * Dogma as one linear chain over an effect queue, as the legacy engine runs it.
 * Eligibility is fixed from icon counts at the start: opponents with fewer
 * featured icons are demanded, the others share each non-demand effect before
 * the activator. A self-execution queues the target card's non-demand effects
 * right after the running effect, in a scope of its own; an abort drops the
 * rest of the queue. Effects of eliminated seats are skipped. If a sharing
 * opponent changed state (itself or through a self-execution it started), the
 * activator gets the share-bonus draw after the special-achievement and
 * victory checks, unless the dogma was aborted or the activator is out.
 */
function validateDogma(ctx: Ctx, action: ActionOf<{ color: string; boardOwner?: Seat }>): DogmaEligibility & { ok: true } {
  assertTurnAction(ctx, action.seat);
  const elig = ctx.slot<DogmaEligibility>("dogma.eligibility", {
    seat: action.seat,
    color: action.color,
    ...(action.boardOwner !== undefined ? { boardOwner: action.boardOwner } : {}),
  });
  if (!elig.ok) ctx.reject(elig.code, elig.params);
  return elig;
}

export function executeDogma(
  ctx: Ctx,
  params: {
    seat: Seat;
    color: string;
    card: CardId;
    boardOwner?: Seat;
    foreseen?: boolean;
    endorsed?: boolean;
    auspice?: boolean;
  },
): void {
  const { seat, color } = params;
  const boardOwner = params.boardOwner ?? seat;
  const card = cardOf(ctx, params.card);
  const before = ctx.reduceHook<{
    cancel?: boolean;
    seat: Seat;
    color: string;
    card: CardId;
    boardOwner: Seat;
    valueDelta?: number;
    soleMajoritySeat?: Seat | null;
  }>(
    "beforeDogma",
    {
      seat,
      color,
      card: card.id,
      boardOwner,
      featured: card.featuredIcon,
      endorsed: Boolean(params.endorsed),
      auspice: Boolean(params.auspice),
      foreseen: Boolean(params.foreseen),
    },
    { seat, color, card: card.id, boardOwner },
  );
  if (before.cancel) return;

  const effSeat = before.seat;
  const effColor = before.color;
  const effCard = before.card;
  const effBoardOwner = before.boardOwner;
  const actionValueDelta = before.valueDelta ?? 0;
  const soleMajoritySeat = before.soleMajoritySeat ?? null;

  const root = newScope(0, null, effSeat, false, false, false, null, Boolean(params.foreseen));
  const scopes: Scope[] = [root];
  const frames: DogmaFrame[] = buildFullDogmaFrames(ctx, {
    seat: effSeat,
    color: effColor,
    cardId: effCard,
    boardOwner: effBoardOwner,
    scopeId: root.id,
    mode: "dogma",
    endorsed: Boolean(params.endorsed),
    auspice: Boolean(params.auspice),
    soleMajoritySeat,
  });

  const startEpoch = subGameStateOf(ctx).epoch;
  runFrameQueue(ctx, scopes, frames, { actionValueDelta, soleMajoritySeat, startEpoch });

  if (!root.aborted && subGameStateOf(ctx).epoch === startEpoch) {
    checkSpecials(ctx);
    if (subGameStateOf(ctx).epoch === startEpoch) {
      checkVictory(ctx);
    }
  }
  if (subGameStateOf(ctx).epoch !== startEpoch) {
    root.aborted = true;
  }
  ctx.slot("dogma.shareBonus", { seat: effSeat, anyOpponentShared: root.anyOpponentShared, aborted: root.aborted });
  ctx.hook("afterDogma", {
    seat: effSeat,
    color: effColor,
    card: effCard,
    anyOpponentShared: root.anyOpponentShared,
    aborted: root.aborted,
  });
}

export function executeStandaloneSelfExecute(
  ctx: Ctx,
  params: {
    seat: Seat;
    card: CardId;
    nonDemandIndex?: number;
    forceOptional?: boolean;
    decisionSeat?: Seat;
  },
): void {
  const startEpoch = subGameStateOf(ctx).epoch;
  const root = newScope(
    0,
    null,
    params.seat,
    false,
    true,
    Boolean(params.forceOptional),
    params.decisionSeat ?? null,
    false,
  );
  const scopes: Scope[] = [root];
  const frames = buildSelfExecuteFrames(ctx, {
    seat: params.seat,
    cardId: params.card,
    scopeId: root.id,
    nonDemandIndex: params.nonDemandIndex,
  });
  runFrameQueue(ctx, scopes, frames, { actionValueDelta: 0, soleMajoritySeat: null, startEpoch });
}

export function executeStandaloneSuperExecute(ctx: Ctx, params: { seat: Seat; card: CardId }): void {
  const startEpoch = subGameStateOf(ctx).epoch;
  const card = cardOf(ctx, params.card);
  const root = newScope(0, null, params.seat, false, false, false, null, false);
  const scopes: Scope[] = [root];
  const frames = buildFullDogmaFrames(ctx, {
    seat: params.seat,
    color: card.color,
    cardId: card.id,
    boardOwner: params.seat,
    scopeId: root.id,
    mode: "superExecute",
    endorsed: false,
  });
  runFrameQueue(ctx, scopes, frames, { actionValueDelta: 0, soleMajoritySeat: null, startEpoch });
  if (subGameStateOf(ctx).epoch === startEpoch) {
    ctx.slot("dogma.shareBonus", {
      seat: params.seat,
      anyOpponentShared: root.anyOpponentShared,
      aborted: root.aborted,
    });
  }
}

export function executeStandaloneCardEffect(
  ctx: Ctx,
  params: {
    seat: Seat;
    activator: Seat;
    card: CardId;
    ordinal: number;
    demand?: boolean;
    sharing?: boolean;
  },
): void {
  const startEpoch = subGameStateOf(ctx).epoch;
  const root = newScope(0, null, params.activator, false, false, false, null, false);
  const scopes: Scope[] = [root];
  const frames: DogmaFrame[] = [
    {
      scope: root.id,
      card: params.card,
      ordinal: params.ordinal,
      actor: params.seat,
      activator: params.activator,
      demand: Boolean(params.demand),
      sharing: Boolean(params.sharing),
    },
  ];
  runFrameQueue(ctx, scopes, frames, { actionValueDelta: 0, soleMajoritySeat: null, startEpoch });
}

export function payParleyDogmaCost(ctx: Ctx, seat: Seat, card?: CardId): boolean {
  const hand = ctx.query<CardId[]>("base.effectiveHand", { seat });
  if (hand.length === 0) return false;
  const picked =
    hand.length === 1
      ? hand[0]!
      : ctx.choose({
          seat,
          prompt: card ? `base.parley_dogma:${card}` : "base.parley_dogma",
          options: hand.map((id) => ({ id })),
          min: 1,
          max: 1,
          ordered: false,
        })[0];
  if (picked === undefined) return false;
  return ctx.op<boolean>("return", { seat, card: picked, from: "hand" });
}

function dogmaAction(ctx: Ctx, action: ActionOf<{ color: string; boardOwner?: Seat }>): void {
  const { seat, color } = action;
  const boardOwner = action.boardOwner ?? seat;
  const elig = validateDogma(ctx, action);
  ctx.op("spendAction");
  if (elig.parley && !payParleyDogmaCost(ctx, seat, elig.card)) {
    advanceTurn(ctx);
    return;
  }
  executeDogma(ctx, { seat, color, card: elig.card, boardOwner, foreseen: false });
  advanceTurn(ctx);
}

/** Legal actions of a seat in committed state (read-only). */
function legal(ctx: Ctx, input: { seat: Seat }): unknown[] {
  const { seat } = input;
  const turn = turnOf(ctx);
  if (isEliminated(ctx, seat)) return [];
  if (turn.phase === "setup") {
    if (ctx.store<boolean>("meldCommitted", seat)) return [];
    return handOf(ctx, seat).map((card) => ({ type: "initial_meld", seat, card }));
  }
  if (ctx.seats()[turn.active] !== seat || turn.actionsRemaining <= 0) return [];

  const actions: unknown[] = [];
  actions.push({ type: "draw", seat, age: ctx.query<number>("base.drawAge", { seat }) });
  for (const card of handOf(ctx, seat)) actions.push({ type: "meld", seat, card });
  for (let age = 1; age <= cfg(ctx).ages.max; age++) {
    const elig = ctx.slot<AchieveEligibility>("achieve.eligibility", { seat, age });
    if (elig.ok) actions.push({ type: "achieve", seat, age, required: elig.required });
  }
  for (const color of COLORS) {
    const elig = ctx.slot<DogmaEligibility>("dogma.eligibility", { seat, color });
    if (elig.ok) actions.push({ type: "dogma", seat, color, card: elig.card });
  }
  if (ctx.query<CardId[]>("base.effectiveHand", { seat }).length > 0) {
    for (const opp of opponentsInTurnOrder(ctx, seat)) {
      if (!isDistant(ctx, seat, opp)) continue;
      for (const color of COLORS) {
        const elig = ctx.slot<DogmaEligibility>("dogma.eligibility", { seat, color, boardOwner: opp });
        if (elig.ok && elig.parley) {
          actions.push({ type: "dogma", seat, color, boardOwner: opp, card: elig.card, parley: true });
        }
      }
    }
  }
  return actions;
}

export const actionHandlers = {
  setup: setupHandler,
  actInitialMeld: initialMeld,
  valInitialMeld: validateInitialMeld,
  actDraw: drawAction,
  valDraw: validateDraw,
  actMeld: meldAction,
  valMeld: validateMeld,
  actAchieve: achieveAction,
  valAchieve: validateAchieve,
  actDogma: dogmaAction,
  valDogma: validateDogma,
  legal,
};
