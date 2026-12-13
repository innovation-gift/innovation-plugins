import { Z, type CardCtx, type Source } from "@innovation/card-sdk";
import type { CardId, PileRef, Seat } from "@innovation/engine";
import { EZ } from "../model.js";

/** Cards currently in `seat`'s forecast pile. */
export function forecastCards(c: CardCtx, seat: Seat): CardId[] {
  return c.pileOf(EZ.forecast(seat)).cards;
}

/** Maximum number of cards `seat` may hold in forecast under current splay. */
export function forecastLimit(c: CardCtx, seat: Seat): number {
  return c.query<number>("echoes.forecastLimit", { seat });
}

/** Remaining forecast slots available for `seat` (clamped at 0). */
export function forecastRemaining(c: CardCtx, seat: Seat): number {
  return Math.max(0, forecastLimit(c, seat) - forecastCards(c, seat).length);
}

/** Moves `card` into `seat`'s forecast if below capacity. */
export function foreshadow(c: CardCtx, seat: Seat, card: CardId, from?: Source, owner?: Seat): boolean {
  return c.op<boolean>("foreshadow", {
    seat,
    card,
    ...(from !== undefined ? { from } : {}),
    ...(owner !== undefined ? { owner } : {}),
  });
}

/** Draws directly into `seat`'s forecast if below capacity. */
export function drawAndForeshadow(c: CardCtx, seat: Seat, age: number, set?: string): CardId | null {
  return c.op<CardId | null>("drawAndForeshadow", {
    seat,
    age,
    ...(set !== undefined ? { set } : {}),
  });
}

/** Checks whether `seat` meets both max-age and score-cost requirements to achieve `age`. */
export function isEligibleToAchieve(c: CardCtx, seat: Seat, age: number): boolean {
  return isEligibleToAchieveWithMultiplier(c, seat, age, 1);
}

/**
 * Checks whether `seat` meets max-age and score-cost requirements to achieve `age`
 * when `seat`'s score is multiplied by `scoreMultiplier` (e.g. `2` for E102).
 */
export function isEligibleToAchieveWithMultiplier(
  c: CardCtx,
  seat: Seat,
  age: number,
  scoreMultiplier = 1,
): boolean {
  const maxAge = c.query<number>("base.achieveMaxAge", { seat });
  if (maxAge < age) return false;
  const cost = c.query<number>("base.achieveCost", { seat, age });
  return c.scoreTotal(seat) * scoreMultiplier >= cost;
}

/**
 * Claims an available standard achievement of `age` via `base`'s `"achieve"` op so
 * `unseen-anonymity` tracks claims and face-down `Z.pool` card IDs never leak.
 */
export function claimAvailableStandardAchievement(c: CardCtx, seat: Seat, age: number): boolean {
  return c.op<boolean>("achieve", { seat, age });
}

/**
 * Junks one available achievement (standard `std:<age>` or special `sp:<id>`),
 * using key-only option IDs so face-down `Z.pool` card IDs never leak.
 */
export function junkAnyAvailableAchievement(
  c: CardCtx,
  seat: Seat,
  promptPrefix: string,
  options: { optional?: boolean } = {},
): boolean {
  const opts: Array<{ id: string }> = [
    ...c.availableAchievementAges().map((age) => ({ id: `std:${age}` })),
    ...c.availableSpecials().map((id) => ({ id: `sp:${id}` })),
  ];
  if (opts.length === 0) return false;
  let picked: string | undefined;
  if (!options.optional && opts.length === 1) {
    picked = opts[0]!.id;
  } else {
    picked = c.chooseOptions({
      seat,
      prompt: promptPrefix,
      options: opts,
      min: options.optional ? 0 : 1,
      max: 1,
    })[0];
  }
  if (!picked) return false;
  if (picked.startsWith("std:")) {
    return c.junkAchievement(Number(picked.slice(4)));
  }
  if (picked.startsWith("sp:")) {
    return c.junkSpecial(picked.slice(3));
  }
  return false;
}

/** Chooses one icon from `icons` (defaults to `c.coreIcons()`). */
export function chooseCoreIcon(
  c: CardCtx,
  options: { icons?: readonly string[]; seat?: Seat; prompt?: string; optional?: boolean } = {},
): string | null {
  const icons = options.icons ?? c.coreIcons();
  if (icons.length === 0) return null;
  if (!options.optional && icons.length === 1) return icons[0]!;
  const [picked] = c.chooseOptions({
    seat: options.seat,
    prompt: options.prompt ?? "choose_icon",
    options: icons.map((id) => ({ id })),
    min: options.optional ? 0 : 1,
    max: 1,
  });
  return picked ?? null;
}

/**
 * Achieves the highest-value card currently in `Z.junk(1..maxAge)` if `seat` is eligible.
 * Prompts by set ID only when multiple sets tie at that highest value so hidden junk card
 * IDs never leak through pending options.
 */
export function achieveHighestJunkIfEligible(c: CardCtx, seat: Seat, promptPrefix: string): boolean {
  const allJunk: CardId[] = [];
  for (let age = 1; age <= c.maxAge(); age++) {
    allJunk.push(...c.pileOf(Z.junk(age)).cards);
  }
  if (allJunk.length === 0) return false;

  const highestVal = Math.max(...allJunk.map((id) => c.value(id)));
  const highest = allJunk.filter((id) => c.value(id) === highestVal);
  const eligible = highest.filter((id) => isEligibleToAchieve(c, seat, c.age(id)));
  if (eligible.length === 0) return false;

  const sets = [...new Set(eligible.map((id) => c.setOf(id)))].sort();
  const chosenSet =
    sets.length === 1
      ? sets[0]!
      : c.chooseOptions({
          seat,
          prompt: `${promptPrefix}_set`,
          options: sets.map((s) => ({ id: s })),
          min: 1,
          max: 1,
        })[0];
  if (!chosenSet) return false;

  const target = eligible.find((id) => c.setOf(id) === chosenSet);
  if (!target) return false;
  return c.achieveCard(seat, target, Z.junk(c.age(target)));
}

/** Colors on `seat`'s board whose pile is currently splayed in any direction. */
export function splayedColors(c: CardCtx, seat: Seat): string[] {
  return c.colors().filter((color) => c.pile(seat, color).splay !== "none");
}

/** Melds every card in `cards` into `seat`'s board, prompting for order when `cards.length > 1`. */
export function meldAllInChosenOrder(
  c: CardCtx,
  seat: Seat,
  cards: readonly CardId[],
  from: Source = "hand",
  options: { owner?: Seat; chooser?: Seat; prompt?: string } = {},
): CardId[] {
  if (cards.length === 0) return [];
  const ordered =
    cards.length <= 1
      ? [...cards]
      : c.chooseCards({
          seat: options.chooser ?? seat,
          prompt: options.prompt ?? "meld_order",
          cards,
          min: cards.length,
          max: cards.length,
          ordered: true,
        });
  const moved: CardId[] = [];
  for (const id of ordered) {
    if (c.meld(seat, id, from, options.owner ?? seat)) moved.push(id);
  }
  return moved;
}

/** Tucks every card in `cards` into `seat`'s board, prompting for order when `cards.length > 1`. */
export function tuckAllInChosenOrder(
  c: CardCtx,
  seat: Seat,
  cards: readonly CardId[],
  from: Source = "hand",
  options: { owner?: Seat; chooser?: Seat; prompt?: string } = {},
): CardId[] {
  if (cards.length === 0) return [];
  const ordered =
    cards.length <= 1
      ? [...cards]
      : c.chooseCards({
          seat: options.chooser ?? seat,
          prompt: options.prompt ?? "tuck_order",
          cards,
          min: cards.length,
          max: cards.length,
          ordered: true,
        });
  const moved: CardId[] = [];
  for (const id of ordered) {
    if (c.tuck(seat, id, from, options.owner ?? seat)) moved.push(id);
  }
  return moved;
}

/** Returns true when at least one deck registered for `age` has cards remaining. */
export function hasCardsInAgeDecks(c: CardCtx, age: number): boolean {
  const decks = c.query<PileRef[]>("base.decksForAge", { age });
  return decks.some((ref) => c.pileOf(ref).cards.length > 0);
}
