import {
  cardOf,
  COLORS,
  hasDogmaEffects,
  isCardImplemented,
  isPileRef,
  subGameStateOf,
  Z,
  type Source,
  type Splay,
} from "@innovation/card-sdk";
import type { CardId, Ctx, PileRef, Seat } from "@innovation/engine";
import {
  activeSeats,
  activeTurnSeat,
  baseCfg,
  boardPile,
  canSplayPile,
  hasTopFigure,
  isEliminated,
  isFigureCard,
  opponentsInTurnOrder,
  topCardOf,
  topCardsOf,
  type DecreeId,
} from "../model.ts";
import type { FigureKarmaDef } from "../karma.ts";

/** Builds a Decree eligibility karma definition. */
export function decreeKarma(ordinal: number, decree: DecreeId | "any", figureCount = 2): FigureKarmaDef {
  return { ordinal, kind: "decree", decree, figureCount };
}

/** Builds a passive marker karma definition (implemented in `rules.ts` modifiers/slots). */
export function passiveKarma(ordinal: number, tag: string): FigureKarmaDef {
  return { ordinal, kind: "passive", tag };
}

export function cardHasIcon(ctx: Ctx, cardId: CardId, icon: string): boolean {
  return Object.values(cardOf(ctx, cardId).slots).includes(icon);
}

export function effectiveHand(ctx: Ctx, seat: Seat): CardId[] {
  return ctx.query<CardId[]>("base.effectiveHand", { seat });
}

export function scorePileOf(ctx: Ctx, seat: Seat): CardId[] {
  return ctx.pile(Z.score(seat)).cards;
}

export function actionsStarted(ctx: Ctx): number {
  return ctx.store<number>("actionsStartedThisTurn");
}

export function actionsCompleted(ctx: Ctx): number {
  return ctx.store<number>("actionsCompletedThisTurn");
}

export function isFirstAction(ctx: Ctx, seat: Seat): boolean {
  return activeTurnSeat(ctx) === seat && actionsStarted(ctx) === 1 && actionsCompleted(ctx) === 0;
}

export function isSecondAction(ctx: Ctx, seat: Seat): boolean {
  return activeTurnSeat(ctx) === seat && actionsStarted(ctx) === 2 && actionsCompleted(ctx) === 1;
}

export function activeSetList(ctx: Ctx): string[] {
  const order = ["base", "echoes", "figures", "cities", "artifacts", "unseen"];
  const present = new Set<string>();
  for (const id of ctx.cardIds()) present.add(cardOf(ctx, id).set);
  const out: string[] = [];
  for (const s of order) if (present.delete(s)) out.push(s);
  return [...out, ...[...present].sort()];
}

export function chooseOne<T extends string>(
  ctx: Ctx,
  seat: Seat,
  prompt: string,
  ids: readonly T[],
  optional = false,
): T | undefined {
  if (ids.length === 0) return undefined;
  if (!optional && ids.length === 1) return ids[0];
  const [picked] = ctx.choose({
    seat,
    prompt,
    options: ids.map((id) => ({ id })),
    min: optional ? 0 : 1,
    max: 1,
    ordered: false,
  });
  return picked as T | undefined;
}

export function chooseCards(
  ctx: Ctx,
  seat: Seat,
  prompt: string,
  cards: readonly CardId[],
  min: number,
  max: number,
  ordered = false,
): CardId[] {
  const clampedMax = Math.min(max, cards.length);
  const clampedMin = Math.min(min, clampedMax);
  if (clampedMax === 0) return [];
  if (clampedMin === clampedMax && cards.length === clampedMax && !ordered) return [...cards];
  return ctx.choose({
    seat,
    prompt,
    options: cards.map((id) => ({ id })),
    min: clampedMin,
    max: clampedMax,
    ordered,
  });
}

export function confirmChoice(ctx: Ctx, seat: Seat, prompt: string): boolean {
  const [picked] = ctx.choose({
    seat,
    prompt,
    options: [{ id: "yes" }, { id: "no" }],
    min: 1,
    max: 1,
    ordered: false,
  });
  return picked === "yes";
}

export function chooseValue(ctx: Ctx, seat: Seat, prompt: string, minVal = 1, maxVal?: number): number | undefined {
  const hi = maxVal ?? baseCfg(ctx).ages.max;
  const opts: string[] = [];
  for (let v = minVal; v <= hi; v++) opts.push(String(v));
  const picked = chooseOne(ctx, seat, prompt, opts);
  return picked !== undefined ? Number(picked) : undefined;
}

export function availableStandardAges(ctx: Ctx): number[] {
  const maxAge = baseCfg(ctx).ages.max;
  const out: number[] = [];
  for (let age = 1; age <= maxAge; age++) {
    if (ctx.pile(Z.pool(age)).cards.length > 0) out.push(age);
  }
  return out;
}

/**
 * Lets `seat` choose and claim an available achievement (standard or special),
 * optionally constrained by `maxAge` or eligibility.
 */
export function claimAvailableAchievement(
  ctx: Ctx,
  seat: Seat,
  prompt: string,
  options: {
    includeSpecials?: boolean;
    maxAge?: number;
    exactAge?: number;
    excludeAge?: number;
    requireEligible?: boolean;
  } = {},
): boolean {
  const choices: string[] = [];
  for (const age of availableStandardAges(ctx)) {
    if (options.exactAge !== undefined && age !== options.exactAge) continue;
    if (options.maxAge !== undefined && age > options.maxAge) continue;
    if (options.excludeAge !== undefined && age === options.excludeAge) continue;
    if (options.requireEligible) {
      const elig = ctx.slot<{ ok: boolean }>("achieve.eligibility", { seat, age });
      if (!elig.ok) continue;
    }
    choices.push(`std:${age}`);
  }
  if (options.includeSpecials && options.exactAge === undefined && options.maxAge === undefined && !options.requireEligible) {
    for (const sp of ctx.store<string[]>("specialPool")) {
      choices.push(`spc:${sp}`);
    }
  }
  const picked = chooseOne(ctx, seat, prompt, choices);
  if (!picked) return false;
  if (picked.startsWith("std:")) {
    return ctx.op<boolean>("achieve", { seat, age: Number(picked.slice(4)) });
  }
  return ctx.op<boolean>("claimSpecial", { seat, id: picked.slice(4) });
}

export function drawAndMeld(ctx: Ctx, seat: Seat, age: number, set?: string): CardId | null {
  const card = ctx.op<CardId | null>("draw", { seat, age, purpose: "meld", ...(set ? { set } : {}) });
  if (!card || ctx.finished()) return null;
  return ctx.op<boolean>("meld", { seat, card, from: "hand", owner: seat }) ? card : null;
}

export function drawAndTuck(ctx: Ctx, seat: Seat, age: number, set?: string): CardId | null {
  const card = ctx.op<CardId | null>("draw", { seat, age, purpose: "tuck", ...(set ? { set } : {}) });
  if (!card || ctx.finished()) return null;
  return ctx.op<boolean>("tuck", { seat, card, from: "hand", owner: seat }) ? card : null;
}

export function drawAndScore(ctx: Ctx, seat: Seat, age: number, set?: string): CardId | null {
  const card = ctx.op<CardId | null>("draw", { seat, age, purpose: "score", ...(set ? { set } : {}) });
  if (!card || ctx.finished()) return null;
  return ctx.op<boolean>("score", { seat, card, from: "hand", owner: seat }) ? card : null;
}

export function drawAndReveal(ctx: Ctx, seat: Seat, age: number, set?: string): CardId | null {
  const card = ctx.op<CardId | null>("draw", { seat, age, purpose: "reveal", ...(set ? { set } : {}) });
  if (!card || ctx.finished()) return null;
  ctx.op("reveal", { seat, card, from: "hand" });
  return card;
}

export function drawAndAchieve(ctx: Ctx, seat: Seat, age: number, set?: string): CardId | null {
  const card = ctx.op<CardId | null>("draw", { seat, age, purpose: "achieve", ...(set ? { set } : {}) });
  if (!card || ctx.finished()) return null;
  return ctx.op<boolean>("achieveCard", { seat, card, from: "hand", owner: seat }) ? card : null;
}

export function trySelfExecute(ctx: Ctx, seat: Seat, cardId: CardId): boolean {
  if (ctx.finished() || isEliminated(ctx, seat)) return false;
  const data = cardOf(ctx, cardId);
  if (!hasDogmaEffects(data) || !isCardImplemented(ctx, cardId)) return false;
  ctx.invoke("base", "runSelfExecute", { seat, card: cardId });
  return true;
}

export function trySuperExecute(ctx: Ctx, seat: Seat, cardId: CardId): boolean {
  if (ctx.finished() || isEliminated(ctx, seat)) return false;
  const data = cardOf(ctx, cardId);
  if (!hasDogmaEffects(data) || !isCardImplemented(ctx, cardId)) return false;
  ctx.invoke("base", "runSuperExecute", { seat, card: cardId });
  return true;
}

export function winByCardEffect(ctx: Ctx, seat: Seat): boolean {
  if (!baseCfg(ctx).victory.cardEffectWins || isEliminated(ctx, seat)) return false;
  return ctx.op<boolean>("endGame", { winners: [seat], reason: "card_effect" });
}

export interface TopBoardEntry {
  seat: Seat;
  color: string;
  card: CardId;
}

export function allTopBoardCards(ctx: Ctx, predicate?: (entry: TopBoardEntry) => boolean): TopBoardEntry[] {
  const out: TopBoardEntry[] = [];
  for (const seat of activeSeats(ctx)) {
    for (const { color, card } of topCardsOf(ctx, seat)) {
      const entry = { seat, color, card };
      if (!predicate || predicate(entry)) out.push(entry);
    }
  }
  return out;
}

export function chooseTopBoardCard(
  ctx: Ctx,
  chooser: Seat,
  prompt: string,
  entries: readonly TopBoardEntry[],
): TopBoardEntry | undefined {
  if (entries.length === 0) return undefined;
  if (entries.length === 1) return entries[0];
  const [picked] = ctx.choose({
    seat: chooser,
    prompt,
    options: entries.map((e) => ({ id: e.card })),
    min: 1,
    max: 1,
    ordered: false,
  });
  return entries.find((e) => e.card === picked);
}

/**
 * Lets `chooser` pick a card from any seat's score pile without revealing
 * opponent score card identities (`seat:idx:age_<age>` when needed).
 */
export function chooseFromAnyScorePile(
  ctx: Ctx,
  chooser: Seat,
  prompt: string,
  filter?: (cardId: CardId) => boolean,
): { owner: Seat; card: CardId } | undefined {
  const candidates: Array<{ key: string; owner: Seat; card: CardId }> = [];
  for (const seat of activeSeats(ctx)) {
    const pile = scorePileOf(ctx, seat);
    for (let i = 0; i < pile.length; i++) {
      const card = pile[i]!;
      if (filter && !filter(card)) continue;
      // Show card ID for own score pile; blind seat:idx:age for opponent score piles.
      const key = seat === chooser ? `${seat}:${card}` : `${seat}:${i}:age_${cardOf(ctx, card).age}`;
      candidates.push({ key, owner: seat, card });
    }
  }
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return { owner: candidates[0]!.owner, card: candidates[0]!.card };
  const [picked] = ctx.choose({
    seat: chooser,
    prompt,
    options: candidates.map((c) => ({ id: c.key })),
    min: 1,
    max: 1,
    ordered: false,
  });
  const hit = candidates.find((c) => c.key === picked);
  return hit ? { owner: hit.owner, card: hit.card } : undefined;
}

export function isSourceOwnerScore(from: Source | undefined, owner: Seat | undefined, targetSeat: Seat): boolean {
  if (from === "score") return owner === targetSeat;
  if (isPileRef(from)) return from.zone === "score" && from.seat === targetSeat;
  return false;
}

export function isSourceOwnerHand(from: Source | undefined, owner: Seat | undefined, targetSeat: Seat): boolean {
  if (from === undefined || from === "hand") return owner === targetSeat;
  if (isPileRef(from)) return from.zone === "hand" && from.seat === targetSeat;
  return false;
}

/**
 * Junks all non-deck, non-achievement cards across all active seats and loaded
 * expansion zones (`safe`, `forecast`, `display`, `museum`), restoring Museum
 * markers when `@innovation/artifacts` is loaded (used by F110).
 */
export function junkAllNonDeckNonAchievementCards(ctx: Ctx): void {
  const entryEpoch = subGameStateOf(ctx).epoch;
  const hasSafe = ctx.hasQuery("unseen.safeLimit");
  const hasForecast = ctx.hasQuery("echoes.forecastLimit");
  const hasArtifacts = ctx.hasQuery("artifacts.museumCount");
  const junkPile = (seat: Seat, ref: PileRef) => {
    for (const card of [...ctx.pile(ref).cards]) {
      if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
      ctx.op("junk", { seat, card, from: ref });
    }
  };
  for (const seat of activeSeats(ctx)) {
    if (ctx.finished() || subGameStateOf(ctx).epoch !== entryEpoch) return;
    junkPile(seat, Z.hand(seat));
    junkPile(seat, Z.score(seat));
    for (const color of COLORS) {
      junkPile(seat, Z.board(seat, color));
    }
    if (hasSafe) junkPile(seat, { zone: "safe", seat });
    if (hasForecast) junkPile(seat, { zone: "forecast", seat });
    if (hasArtifacts) {
      junkPile(seat, { zone: "display", seat });
      const museumRef: PileRef = { zone: "museum", seat };
      const museumCountBefore = ctx.pile(museumRef).cards.length;
      junkPile(seat, museumRef);
      for (let i = 0; i < museumCountBefore; i++) {
        if (ctx.hasOp("artifactsRestoreMuseumMarker")) {
          ctx.op("artifactsRestoreMuseumMarker", {});
        }
      }
    }
  }
}

export function splayColor(ctx: Ctx, seat: Seat, color: string, direction: Splay): boolean {
  if (!canSplayPile(ctx, seat, color, direction)) return false;
  return ctx.op<boolean>("splay", { seat, color, direction });
}

export function boardHasColorSplay(ctx: Ctx, seat: Seat, color: string, direction: Splay): boolean {
  return boardPile(ctx, seat, color).splay === direction;
}

export { hasTopFigure, isFigureCard, opponentsInTurnOrder, topCardOf, topCardsOf };
