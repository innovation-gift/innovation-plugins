import { Z, type CardCtx, type Source } from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import { UZ } from "../model.js";

export function safeCards(c: CardCtx, seat: Seat): CardId[] {
  return c.pileOf(UZ.safe(seat)).cards;
}

export function safeLimit(c: CardCtx, seat: Seat): number {
  return c.query<number>("unseen.safeLimit", { seat });
}

export function safeguard(c: CardCtx, seat: Seat, card: CardId, from: Source = "hand", owner?: Seat): boolean {
  return c.op<boolean>("safeguard", {
    seat,
    card,
    from,
    ...(owner !== undefined ? { owner } : {}),
  });
}

export function drawAndSafeguard(c: CardCtx, seat: Seat, age: number, set?: string): CardId | null {
  return c.op<CardId | null>("drawAndSafeguard", {
    seat,
    age,
    ...(set !== undefined ? { set } : {}),
  });
}

/** Safeguards the available standard achievement of `age` if present and safe has room. */
export function safeguardAchievement(c: CardCtx, seat: Seat, age: number): boolean {
  if (!c.availableAchievementAges().includes(age)) return false;
  const poolRef = Z.pool(age);
  const cards = c.pileOf(poolRef).cards;
  const top = cards[cards.length - 1];
  if (top === undefined) return false;
  return safeguard(c, seat, top, poolRef);
}

/**
 * Selects an index into `seat`'s `safe` using index-only options (`"0"`, `"1"`, ...)
 * so hidden secret IDs never leak when `ownerCanSee === false`.
 */
export function chooseSafeIndex(
  c: CardCtx,
  seat: Seat,
  prompt: string,
  options: {
    filter?: (card: CardId, index: number) => boolean;
    optional?: boolean;
    chooser?: Seat;
  } = {},
): number | null {
  const safe = safeCards(c, seat);
  const indices: number[] = [];
  for (let i = 0; i < safe.length; i++) {
    if (!options.filter || options.filter(safe[i]!, i)) indices.push(i);
  }
  if (indices.length === 0) return null;
  if (!options.optional && indices.length === 1) return indices[0]!;
  const [picked] = c.chooseOptions({
    seat: options.chooser ?? seat,
    prompt,
    options: indices.map((idx) => ({ id: String(idx) })),
    min: options.optional ? 0 : 1,
    max: 1,
  });
  return picked === undefined ? null : Number(picked);
}

/** Active player immediately after `seat` in turn order (left). */
export function seatOnLeft(c: CardCtx, seat: Seat): Seat | null {
  return c.opponents(seat)[0] ?? null;
}

/** Active player immediately before `seat` in turn order (right). */
export function seatOnRight(c: CardCtx, seat: Seat): Seat | null {
  const opps = c.opponents(seat);
  return opps[opps.length - 1] ?? null;
}

/** Prompts to choose one available achievement age from `ages` and safeguards it. */
export function chooseAndSafeguardAchievement(
  c: CardCtx,
  seat: Seat,
  ages: readonly number[],
  prompt: string,
  optional = false,
): number | null {
  const avail = c.availableAchievementAges().filter((a) => ages.includes(a));
  if (avail.length === 0 || safeCards(c, seat).length >= safeLimit(c, seat)) return null;
  let age: number | undefined;
  if (!optional && avail.length === 1) {
    age = avail[0];
  } else {
    const [picked] = c.chooseOptions({
      seat,
      prompt,
      options: avail.map((a) => ({ id: String(a) })),
      min: optional ? 0 : 1,
      max: 1,
    });
    age = picked === undefined ? undefined : Number(picked);
  }
  if (age === undefined) return null;
  return safeguardAchievement(c, seat, age) ? age : null;
}
