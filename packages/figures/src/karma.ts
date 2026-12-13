import {
  cardOf,
  COLORS,
  subGameStateOf,
  type Dest,
  type DrawPurpose,
  type ExchangeZone,
  type Source,
  type Splay,
} from "@innovation/card-sdk";
import type { CardId, Ctx, PileRef, Seat } from "@innovation/engine";
import {
  activeSeats,
  activeSeatsFrom,
  activeTurnSeat,
  topCardOf,
  type DecreeId,
  type KarmaGuardState,
} from "./model.js";

export type WouldOpName =
  | "draw_action"
  | "draw"
  | "meld"
  | "tuck"
  | "score"
  | "return"
  | "transfer"
  | "junk"
  | "splay"
  | "exchange"
  | "achieve";

export interface WouldOpEvent {
  op: WouldOpName;
  /** The seat performing the operation. */
  actor: Seat;
  /** Target card, when applicable. */
  card?: CardId;
  /** Resolved draw age (or requested age when decks are empty). */
  age?: number;
  /** Requested draw purpose. */
  purpose?: DrawPurpose | string;
  /** Explicit draw set, if specified. */
  set?: string;
  /** True when the draw targets a Figures deck (age >= 1). */
  isFigureDraw?: boolean;
  /** Destination pile for `draw` (undefined => hand). */
  to?: PileRef;
  /** Source shorthand or pile for move ops. */
  from?: Source;
  /** Source owner for move ops (`meld`/`tuck`/`score`/`achieveCard`). */
  owner?: Seat;
  /** True for `meld` / `achieveCard` invoked from a turn action. */
  fromAction?: boolean;
  /** True for `achieve` (standard pool) or `achieveCard` with `fromAction: true`. */
  isStandardAchieve?: boolean;
  /** Underlying op name (`achieve` vs `achieveCard`) for `achieve` events. */
  rawOp?: "achieve" | "achieveCard";
  /** Transfer fields. */
  transferFrom?: Seat;
  transferTo?: Seat;
  transferDest?: Dest;
  transferAt?: "top" | "bottom";
  /** Splay fields. */
  splayColor?: string;
  splayDirection?: Splay;
  /** Exchange fields. */
  exchangeArgs?: {
    a: Seat;
    zoneA: ExchangeZone;
    cardsA: CardId[];
    b: Seat;
    zoneB: ExchangeZone;
    cardsB: CardId[];
  };
  /** Score `revealed` flag. */
  revealed?: boolean;
}

export interface WouldOpResult {
  cancel?: boolean;
  result?: unknown;
}

export interface WouldDogmaEvent {
  seat: Seat;
  color: string;
  card: CardId;
  boardOwner: Seat;
  featured: string | null;
  endorsed: boolean;
  auspice: boolean;
  foreseen: boolean;
}

export interface WouldDogmaResult {
  cancel?: boolean;
  valueDelta?: number;
  soleMajoritySeat?: Seat | null;
}

export interface BeforeSharingEvent {
  seat: Seat;
  card: CardId;
  featured: string | null;
  auspice: boolean;
  soleMajoritySeat: Seat | null;
  mine: number;
  opponents: Array<{ seat: Seat; icons: number; forceShare?: boolean }>;
}

export interface BeforeDemandEvent {
  card: CardId;
  ordinal: number;
  actor: Seat;
  activator: Seat;
}

export interface BeforeExecuteEvent {
  card: CardId;
  ordinal: number;
  actor: Seat;
  activator: Seat;
  demand: boolean;
  sharing: boolean;
  repeatCopy: boolean;
  resumed: boolean;
}

export interface AfterDogmaNoShareEvent {
  activator: Seat;
  color: string;
  card: CardId;
}

export interface BeforeDecreeEvent {
  seat: Seat;
  decreeId: DecreeId;
}

export interface VictoryVerdict {
  winners: Seat[];
  reason: string;
  cancel?: boolean;
  forceCancel?: boolean;
}

export type FigureKarmaDef =
  | {
      ordinal: number;
      kind: "decree";
      decree: DecreeId | "any";
      figureCount: number;
    }
  | {
      ordinal: number;
      kind: "passive";
      tag: string;
    }
  | {
      ordinal: number;
      kind: "when_meld";
      run: (ctx: Ctx, owner: Seat) => void;
    }
  | {
      ordinal: number;
      kind: "would_op";
      ops: readonly WouldOpName[];
      mode: "first" | "instead";
      skipGuard?: boolean;
      matches: (ctx: Ctx, owner: Seat, ev: WouldOpEvent) => boolean;
      run: (ctx: Ctx, owner: Seat, ev: WouldOpEvent) => WouldOpResult | void;
    }
  | {
      ordinal: number;
      kind: "would_dogma";
      mode: "first" | "instead";
      matches: (ctx: Ctx, owner: Seat, ev: WouldDogmaEvent) => boolean;
      run: (ctx: Ctx, owner: Seat, ev: WouldDogmaEvent) => WouldDogmaResult | void;
    }
  | {
      ordinal: number;
      kind: "before_sharing";
      matches: (ctx: Ctx, owner: Seat, ev: BeforeSharingEvent) => boolean;
      run: (ctx: Ctx, owner: Seat, ev: BeforeSharingEvent) => void;
    }
  | {
      ordinal: number;
      kind: "before_demand";
      mode: "first" | "instead";
      matches: (ctx: Ctx, owner: Seat, ev: BeforeDemandEvent) => boolean;
      run: (ctx: Ctx, owner: Seat, ev: BeforeDemandEvent) => { skip?: boolean } | void;
    }
  | {
      ordinal: number;
      kind: "before_execute";
      matches: (ctx: Ctx, owner: Seat, ev: BeforeExecuteEvent) => boolean;
      run: (ctx: Ctx, owner: Seat, ev: BeforeExecuteEvent) => {
        skip?: boolean;
        extraRepeats?: number;
        valueDelta?: number;
      } | void;
    }
  | {
      ordinal: number;
      kind: "after_dogma_no_share";
      matches: (ctx: Ctx, owner: Seat, ev: AfterDogmaNoShareEvent) => boolean;
      run: (ctx: Ctx, owner: Seat, ev: AfterDogmaNoShareEvent) => void;
    }
  | {
      ordinal: number;
      kind: "before_decree";
      matches: (ctx: Ctx, owner: Seat, ev: BeforeDecreeEvent) => boolean;
      run: (ctx: Ctx, owner: Seat, ev: BeforeDecreeEvent) => void;
    }
  | {
      ordinal: number;
      kind: "victory_check";
      run: (ctx: Ctx, owner: Seat, verdict: VictoryVerdict) => VictoryVerdict;
    };

export interface FigureCardSpec {
  id: CardId;
  karmas: readonly FigureKarmaDef[];
}

const REGISTRY = new Map<CardId, FigureCardSpec>();

export function registerFigureSpecs(specs: readonly FigureCardSpec[]): void {
  for (const spec of specs) {
    REGISTRY.set(spec.id, spec);
  }
}

export function getFigureSpec(id: CardId): FigureCardSpec | undefined {
  return REGISTRY.get(id);
}

export function allRegisteredFigureSpecs(): Map<CardId, FigureCardSpec> {
  return REGISTRY;
}

export function isInKarmaGuard(ctx: Ctx): boolean {
  return ctx.store<KarmaGuardState>("karmaGuard").depth > 0;
}

/** Runs `fn` inside `karmaGuard` unless `skipGuard` is true; guards exit on finish/epoch change. */
export function withKarmaGuard<T>(ctx: Ctx, skipGuard: boolean, fn: () => T): T {
  if (skipGuard) return fn();
  const entryEpoch = subGameStateOf(ctx).epoch;
  ctx.op("figuresEnterKarma", {});
  try {
    return fn();
  } finally {
    if (!ctx.finished() && subGameStateOf(ctx).epoch === entryEpoch) {
      ctx.op("figuresExitKarma", {});
    }
  }
}

interface MatchedKarma<K extends FigureKarmaDef> {
  key: string;
  cardId: CardId;
  owner: Seat;
  karma: K;
}

function scanSeatsClockwise(ctx: Ctx, fallbackSeat?: Seat): Seat[] {
  const turnSeat = activeTurnSeat(ctx);
  if (turnSeat !== null) return activeSeatsFrom(ctx, turnSeat);
  if (fallbackSeat !== undefined) return activeSeatsFrom(ctx, fallbackSeat);
  return activeSeats(ctx);
}

function findMatchingKarmas<K extends FigureKarmaDef>(
  ctx: Ctx,
  kind: K["kind"],
  predicate: (owner: Seat, karma: K) => boolean,
  alreadyRan: Set<string>,
  fallbackSeat?: Seat,
): MatchedKarma<K>[] {
  const matches: MatchedKarma<K>[] = [];
  for (const seat of scanSeatsClockwise(ctx, fallbackSeat)) {
    for (const color of COLORS) {
      const top = topCardOf(ctx, seat, color);
      if (top === null) continue;
      const spec = REGISTRY.get(top);
      if (!spec) continue;
      for (const k of spec.karmas) {
        if (k.kind !== kind) continue;
        const key = `${top}.${k.ordinal}.${seat}`;
        if (alreadyRan.has(key)) continue;
        if (predicate(seat, k as K)) {
          matches.push({ key, cardId: top, owner: seat, karma: k as K });
        }
      }
    }
  }
  return matches;
}

function pickCompetingKarma<K extends FigureKarmaDef>(
  ctx: Ctx,
  matches: MatchedKarma<K>[],
  fallbackSeat?: Seat,
): MatchedKarma<K> {
  if (matches.length === 1) return matches[0]!;
  const chooser = activeTurnSeat(ctx) ?? fallbackSeat ?? activeSeats(ctx)[0]!;
  const [picked] = ctx.choose({
    seat: chooser,
    prompt: "figures.competing_would_karma",
    options: matches.map((m) => ({ id: m.key })),
    min: 1,
    max: 1,
    ordered: false,
  });
  return matches.find((m) => m.key === picked) ?? matches[0]!;
}

/** Dispatches `would_op` karmas for one op event. Returns `{ cancelled, result }` when replaced. */
export function dispatchWouldOp(
  ctx: Ctx,
  ev: WouldOpEvent,
): { cancelled: boolean; result?: unknown } {
  if (ctx.finished() || isInKarmaGuard(ctx)) return { cancelled: false };
  const entryEpoch = subGameStateOf(ctx).epoch;
  const alreadyRan = new Set<string>();
  for (;;) {
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) {
      return { cancelled: true, result: null };
    }
    const matches = findMatchingKarmas<Extract<FigureKarmaDef, { kind: "would_op" }>>(
      ctx,
      "would_op",
      (owner, k) => k.ops.includes(ev.op) && k.matches(ctx, owner, ev),
      alreadyRan,
      ev.actor,
    );
    if (matches.length === 0) return { cancelled: false };
    const chosen = pickCompetingKarma(ctx, matches, ev.actor);
    alreadyRan.add(chosen.key);
    const out = withKarmaGuard(ctx, Boolean(chosen.karma.skipGuard), () =>
      chosen.karma.run(ctx, chosen.owner, ev),
    );
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) {
      return { cancelled: true, result: out?.result ?? null };
    }
    if (chosen.karma.mode === "instead" || out?.cancel) {
      return { cancelled: true, result: out?.result };
    }
  }
}

/** Dispatches `would_dogma` karmas inside `beforeDogma`. */
export function dispatchWouldDogma(
  ctx: Ctx,
  ev: WouldDogmaEvent,
): { cancel: boolean; valueDelta: number; soleMajoritySeat: Seat | null } {
  let valueDelta = 0;
  let soleMajoritySeat: Seat | null = null;
  if (ctx.finished() || isInKarmaGuard(ctx)) {
    return { cancel: false, valueDelta, soleMajoritySeat };
  }
  const entryEpoch = subGameStateOf(ctx).epoch;
  const alreadyRan = new Set<string>();
  for (;;) {
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) {
      return { cancel: true, valueDelta, soleMajoritySeat };
    }
    const matches = findMatchingKarmas<Extract<FigureKarmaDef, { kind: "would_dogma" }>>(
      ctx,
      "would_dogma",
      (owner, k) => k.matches(ctx, owner, ev),
      alreadyRan,
      ev.seat,
    );
    if (matches.length === 0) return { cancel: false, valueDelta, soleMajoritySeat };
    const chosen = pickCompetingKarma(ctx, matches, ev.seat);
    alreadyRan.add(chosen.key);
    const out = withKarmaGuard(ctx, false, () => chosen.karma.run(ctx, chosen.owner, ev));
    if (out?.valueDelta) valueDelta += out.valueDelta;
    if (out?.soleMajoritySeat !== undefined) soleMajoritySeat = out.soleMajoritySeat;
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) {
      return { cancel: true, valueDelta, soleMajoritySeat };
    }
    if (chosen.karma.mode === "instead" || out?.cancel) {
      return { cancel: true, valueDelta, soleMajoritySeat };
    }
  }
}

/** Dispatches `before_sharing` karmas (e.g. F009). */
export function dispatchBeforeSharing(ctx: Ctx, ev: BeforeSharingEvent): void {
  if (ctx.finished() || isInKarmaGuard(ctx)) return;
  const entryEpoch = subGameStateOf(ctx).epoch;
  const alreadyRan = new Set<string>();
  for (;;) {
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
    const matches = findMatchingKarmas<Extract<FigureKarmaDef, { kind: "before_sharing" }>>(
      ctx,
      "before_sharing",
      (owner, k) => k.matches(ctx, owner, ev),
      alreadyRan,
      ev.seat,
    );
    if (matches.length === 0) return;
    const chosen = pickCompetingKarma(ctx, matches, ev.seat);
    alreadyRan.add(chosen.key);
    withKarmaGuard(ctx, false, () => chosen.karma.run(ctx, chosen.owner, ev));
  }
}

/** Dispatches `before_demand` karmas (`F001`, `F059:0`). */
export function dispatchBeforeDemand(ctx: Ctx, ev: BeforeDemandEvent): { skip: boolean } {
  if (ctx.finished() || isInKarmaGuard(ctx)) return { skip: false };
  const entryEpoch = subGameStateOf(ctx).epoch;
  const alreadyRan = new Set<string>();
  for (;;) {
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return { skip: true };
    const matches = findMatchingKarmas<Extract<FigureKarmaDef, { kind: "before_demand" }>>(
      ctx,
      "before_demand",
      (owner, k) => k.matches(ctx, owner, ev),
      alreadyRan,
      ev.activator,
    );
    if (matches.length === 0) return { skip: false };
    const chosen = pickCompetingKarma(ctx, matches, ev.activator);
    alreadyRan.add(chosen.key);
    const out = withKarmaGuard(ctx, false, () => chosen.karma.run(ctx, chosen.owner, ev));
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return { skip: true };
    if (chosen.karma.mode === "instead" || out?.skip) return { skip: true };
  }
}

/** Dispatches `before_execute` karmas (`F022:1`, `F106`, `F112`). */
export function dispatchBeforeExecute(
  ctx: Ctx,
  ev: BeforeExecuteEvent,
): { skip: boolean; extraRepeats: number; valueDelta: number } {
  let extraRepeats = 0;
  let valueDelta = 0;
  if (ctx.finished() || isInKarmaGuard(ctx)) {
    return { skip: false, extraRepeats, valueDelta };
  }
  const entryEpoch = subGameStateOf(ctx).epoch;
  const alreadyRan = new Set<string>();
  for (;;) {
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) {
      return { skip: true, extraRepeats, valueDelta };
    }
    const matches = findMatchingKarmas<Extract<FigureKarmaDef, { kind: "before_execute" }>>(
      ctx,
      "before_execute",
      (owner, k) => k.matches(ctx, owner, ev),
      alreadyRan,
      ev.actor,
    );
    if (matches.length === 0) return { skip: false, extraRepeats, valueDelta };
    const chosen = pickCompetingKarma(ctx, matches, ev.actor);
    alreadyRan.add(chosen.key);
    const out = withKarmaGuard(ctx, false, () => chosen.karma.run(ctx, chosen.owner, ev));
    if (out?.extraRepeats) extraRepeats += out.extraRepeats;
    if (out?.valueDelta) valueDelta += out.valueDelta;
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch || out?.skip) {
      return { skip: true, extraRepeats, valueDelta };
    }
  }
}

/** Dispatches `after_dogma_no_share` karmas (`F092`, `F102`). */
export function dispatchAfterDogmaNoShare(ctx: Ctx, ev: AfterDogmaNoShareEvent): void {
  if (ctx.finished() || isInKarmaGuard(ctx)) return;
  const entryEpoch = subGameStateOf(ctx).epoch;
  const alreadyRan = new Set<string>();
  for (;;) {
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
    const matches = findMatchingKarmas<Extract<FigureKarmaDef, { kind: "after_dogma_no_share" }>>(
      ctx,
      "after_dogma_no_share",
      (owner, k) => k.matches(ctx, owner, ev),
      alreadyRan,
      ev.activator,
    );
    if (matches.length === 0) return;
    const chosen = pickCompetingKarma(ctx, matches, ev.activator);
    alreadyRan.add(chosen.key);
    withKarmaGuard(ctx, false, () => chosen.karma.run(ctx, chosen.owner, ev));
  }
}

/** Dispatches `before_decree` karmas (`F018:1`). */
export function dispatchBeforeDecree(ctx: Ctx, ev: BeforeDecreeEvent): void {
  if (ctx.finished() || isInKarmaGuard(ctx)) return;
  const entryEpoch = subGameStateOf(ctx).epoch;
  const alreadyRan = new Set<string>();
  for (;;) {
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
    const matches = findMatchingKarmas<Extract<FigureKarmaDef, { kind: "before_decree" }>>(
      ctx,
      "before_decree",
      (owner, k) => k.matches(ctx, owner, ev),
      alreadyRan,
      ev.seat,
    );
    if (matches.length === 0) return;
    const chosen = pickCompetingKarma(ctx, matches, ev.seat);
    alreadyRan.add(chosen.key);
    withKarmaGuard(ctx, false, () => chosen.karma.run(ctx, chosen.owner, ev));
  }
}

/** Dispatches `victory_check` karmas (`F096:0`). */
export function dispatchVictoryCheck(ctx: Ctx, verdict: VictoryVerdict): VictoryVerdict {
  if (verdict.cancel) return verdict;
  let current = verdict;
  const alreadyRan = new Set<string>();
  const matches = findMatchingKarmas<Extract<FigureKarmaDef, { kind: "victory_check" }>>(
    ctx,
    "victory_check",
    () => true,
    alreadyRan,
  );
  for (const m of matches) {
    current = withKarmaGuard(ctx, false, () => m.karma.run(ctx, m.owner, current));
    if (current.cancel) break;
  }
  return current;
}

/** Checks if `seat` can issue `decreeId` via standard or karma Figure eligibility. */
export function canIssueDecree(ctx: Ctx, seat: Seat, decreeId: DecreeId, handCards: readonly CardId[]): boolean {
  const figureCards = handCards.filter((id) => {
    const c = cardOf(ctx, id);
    return c.set === "figures" && c.age >= 1;
  });
  if (figureCards.length === 0) return false;

  // Karma eligibility from seat's own top Figures.
  for (const color of COLORS) {
    const top = topCardOf(ctx, seat, color);
    if (top === null) continue;
    const spec = REGISTRY.get(top);
    if (!spec) continue;
    for (const k of spec.karmas) {
      if (k.kind !== "decree") continue;
      if ((k.decree === "any" || k.decree === decreeId) && figureCards.length >= k.figureCount) {
        return true;
      }
    }
  }

  // Standard eligibility: >= 3 Figures of distinct ages + at least one matching decree color.
  const decreeColor =
    decreeId === "figures-war"
      ? "red"
      : decreeId === "figures-trade"
        ? "green"
        : decreeId === "figures-expansion"
          ? "yellow"
          : decreeId === "figures-rivalry"
            ? "purple"
            : "blue";
  const distinctAges = new Set<number>();
  let hasColor = false;
  for (const id of figureCards) {
    const c = cardOf(ctx, id);
    distinctAges.add(c.age);
    if (c.color === decreeColor) hasColor = true;
  }
  return distinctAges.size >= 3 && hasColor;
}
