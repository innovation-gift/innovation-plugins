import {
  chooseCardValue,
  SPLAY_VISIBLE,
  Z,
  type CardCtx,
  type Source,
} from "@innovation/card-sdk";
import type { CardId, PileRef, Seat } from "@innovation/engine";
import { AZ } from "../model.js";

/** Face-down value for cards in score pile, hand, junk, deck, forecast, achievements. */
export function scorePileValue(c: CardCtx, card: CardId): number {
  return c.cardValue(card, false);
}

/** Face-up value for cards on board, display, museum, or revealed. */
export function boardValue(c: CardCtx, card: CardId): number {
  return c.cardValue(card, true);
}

/**
 * Claims an available achievement without revealing hidden `achievementPool`
 * card IDs. When `ages` is omitted and `standardOnly` is false, offers both
 * available standard ages and available special achievements.
 */
export function claimAvailableAchievement(
  c: CardCtx,
  options: {
    seat?: Seat;
    ages?: readonly number[];
    standardOnly?: boolean;
    optional?: boolean;
    prompt?: string;
  } = {},
): boolean {
  const seat = options.seat ?? c.me;
  const stdAges =
    options.ages !== undefined
      ? c.availableAchievementAges().filter((a) => options.ages!.includes(a))
      : c.availableAchievementAges();
  const specials = options.ages !== undefined || options.standardOnly ? [] : c.availableSpecials();

  const opts: Array<{ id: string }> = [
    ...stdAges.map((age) => ({ id: `std:${age}` })),
    ...specials.map((id) => ({ id: `sp:${id}` })),
  ];
  if (opts.length === 0) return false;

  let picked: string | undefined;
  if (!options.optional && opts.length === 1) {
    picked = opts[0]!.id;
  } else {
    picked = c.chooseOptions({
      seat,
      prompt: options.prompt ?? "claim_achievement",
      options: opts,
      min: options.optional ? 0 : 1,
      max: 1,
    })[0];
  }
  if (!picked) return false;
  if (picked.startsWith("std:")) {
    return c.op<boolean>("achieve", { seat, age: Number(picked.slice(4)) });
  }
  if (picked.startsWith("sp:")) {
    return c.claimSpecial(seat, picked.slice(3));
  }
  return false;
}

/** Junks an available standard achievement (optionally restricted to `ages`). */
export function junkAvailableAchievement(
  c: CardCtx,
  ages?: readonly number[],
  optional = false,
  prompt = "junk_achievement",
): number | null {
  const available =
    ages !== undefined
      ? c.availableAchievementAges().filter((a) => ages.includes(a))
      : c.availableAchievementAges();
  if (available.length === 0) return null;
  const chosen = chooseCardValue(c, available, { prompt, optional });
  if (chosen === null) return null;
  return c.junkAchievement(chosen) ? chosen : null;
}

/**
 * Locates `cardId` on any active player's board OR in any active player's
 * Display. Used ONLY by cards whose self-reference applies from Display too
 * (`A004`, `A019`).
 */
export function findCardOnBoardsOrDisplay(
  c: CardCtx,
  cardId: CardId,
): { owner: Seat; from: Source } | null {
  const color = c.colorOf(cardId);
  for (const seat of c.activePlayers()) {
    if (c.pile(seat, color).cards.includes(cardId)) {
      return { owner: seat, from: "board_any" };
    }
    if (c.pileOf(AZ.display(seat)).cards.includes(cardId)) {
      return { owner: seat, from: AZ.display(seat) };
    }
  }
  return null;
}

/**
 * Locates `cardId` strictly as a top card on any active player's board (NEVER
 * Display). Used by `A014`, `A079`, and `A104`.
 */
export function findTopCardOnAnyBoard(c: CardCtx, cardId: CardId): Seat | null {
  const color = c.colorOf(cardId);
  for (const seat of c.activePlayers()) {
    if (c.topCard(seat, color) === cardId) return seat;
  }
  return null;
}

/** Chooses one card from `cards` (auto-picks when mandatory with 1 candidate). */
export function pickCard(
  c: CardCtx,
  cards: readonly CardId[],
  options: { seat?: Seat; prompt?: string; optional?: boolean } = {},
): CardId | null {
  if (cards.length === 0) return null;
  if (!options.optional && cards.length === 1) return cards[0]!;
  const [picked] = c.chooseCards({
    seat: options.seat,
    prompt: options.prompt ?? "pick_card",
    cards,
    min: options.optional ? 0 : 1,
    max: 1,
  });
  return picked ?? null;
}

/** Chooses one active player from `seats` (auto-picks when mandatory with 1 candidate). */
export function pickSeat(
  c: CardCtx,
  seats: readonly Seat[],
  options: { seat?: Seat; prompt?: string; optional?: boolean } = {},
): Seat | null {
  if (seats.length === 0) return null;
  if (!options.optional && seats.length === 1) return seats[0]!;
  const [picked] = c.chooseOptions({
    seat: options.seat,
    prompt: options.prompt ?? "pick_seat",
    options: seats.map((s) => ({ id: s })),
    min: options.optional ? 0 : 1,
    max: 1,
  });
  return picked ?? null;
}

/** Chooses one loaded set from `c.loadedSets()`. */
export function pickSet(c: CardCtx, prompt = "choose_set"): string {
  const sets = c.loadedSets();
  if (sets.length === 1) return sets[0]!;
  const [picked] = c.chooseOptions({
    prompt,
    options: sets.map((id) => ({ id })),
    min: 1,
    max: 1,
  });
  return picked ?? sets[0]!;
}

/** Highest count of any single non-hex icon visible in `board(seat, color)`. */
export function maxVisibleSingleIconInPile(c: CardCtx, seat: Seat, color: string): number {
  const { cards, splay } = c.pile(seat, color);
  if (cards.length === 0) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < cards.length; i++) {
    const id = cards[i]!;
    const isTop = i === cards.length - 1;
    if (isTop) {
      for (const icon of c.slotIcons(id)) {
        counts.set(icon, (counts.get(icon) ?? 0) + 1);
      }
    } else {
      // Only check icons visible under splay using countVisibleSlotIcon? We can inspect per-icon safely.
      for (const icon of new Set(c.slotIcons(id))) {
        if (SPLAY_VISIBLE[splay].length > 0 && c.isCardSlotIconVisible(seat, id, icon)) {
          // Use countVisibleSlotIcon across the whole pile below for exact multiplicity.
          counts.set(icon, 0);
        }
      }
    }
  }
  let best = 0;
  for (const icon of counts.keys()) {
    const n = c.countVisibleSlotIcon(seat, color, icon);
    if (n > best) best = n;
  }
  return best;
}

/** Non-empty junk ages (`1..maxAge`), ascending. */
export function nonEmptyJunkAges(c: CardCtx): number[] {
  const ages: number[] = [];
  for (let age = 1; age <= c.maxAge(); age++) {
    if (c.pileOf(Z.junk(age)).cards.length > 0) ages.push(age);
  }
  return ages;
}

/** All registered age decks for `age` from `base.decksForAge`. */
export function decksForAge(c: CardCtx, age: number, set?: string): PileRef[] {
  return c.query<PileRef[]>("base.decksForAge", { age, ...(set !== undefined ? { set } : {}) });
}
