import { describe, expect, test } from "bun:test";
import { mergeAges } from "../src/card-index.ts";
import type { CardEffect } from "../src/cardctx.ts";
import { CARD_DATA, CARD_SCRIPTS } from "../src/index.ts";

/** The real age files, rebuilt from CARD_SCRIPTS (index 0 = age 1). */
function realAges(): Record<string, CardEffect[]>[] {
  const ages: Record<string, CardEffect[]>[] = Array.from({ length: 11 }, () => ({}));
  for (const card of CARD_DATA.cards) ages[card.age - 1]![card.id] = CARD_SCRIPTS[card.id]!;
  return ages;
}

/** The first card scripted in an age file (index 0 = age 1). */
function firstCard(ages: Record<string, CardEffect[]>[], index: number): string {
  return Object.keys(ages[index]!)[0]!;
}

const noop: CardEffect = () => undefined;

describe("base card index", () => {
  test("scripts every base card exactly once", () => {
    expect(Object.keys(CARD_SCRIPTS).sort()).toEqual(CARD_DATA.cards.map((c) => c.id).sort());
  });

  test("refuses a base card with no script", () => {
    const ages = realAges();
    const dropped = firstCard(ages, 5);
    delete ages[5]![dropped];
    expect(() => mergeAges(ages, CARD_DATA.cards)).toThrow(`base card(s) without a script: ${dropped}`);
  });

  test("refuses a card moved to a later or an earlier age file", () => {
    const later = realAges();
    const age1 = firstCard(later, 0);
    later[1]![age1] = later[0]![age1]!;
    delete later[0]![age1];
    expect(() => mergeAges(later, CARD_DATA.cards)).toThrow(`card ${age1} is age 1, scripted in age2.ts`);

    const earlier = realAges();
    const age2 = firstCard(earlier, 1);
    earlier[0]![age2] = earlier[1]![age2]!;
    delete earlier[1]![age2];
    expect(() => mergeAges(earlier, CARD_DATA.cards)).toThrow(`card ${age2} is age 2, scripted in age1.ts`);
  });

  test("refuses a second copy in a later or an earlier age file", () => {
    const later = realAges();
    const age1 = firstCard(later, 0);
    later[1]![age1] = later[0]![age1]!;
    expect(() => mergeAges(later, CARD_DATA.cards)).toThrow(`card ${age1} is age 1, scripted in age2.ts`);

    const earlier = realAges();
    const age2 = firstCard(earlier, 1);
    earlier[0]![age2] = earlier[1]![age2]!;
    expect(() => mergeAges(earlier, CARD_DATA.cards)).toThrow(`card ${age2} is age 2, scripted in age1.ts`);
  });

  test("refuses one effect function too many or too few", () => {
    const card = CARD_DATA.cards.find((c) => c.effects.length >= 2)!;
    const expected = card.effects.length;

    const tooMany = realAges();
    tooMany[card.age - 1]![card.id] = [...CARD_SCRIPTS[card.id]!, noop];
    expect(() => mergeAges(tooMany, CARD_DATA.cards)).toThrow(
      `card ${card.id} has ${expected} effect(s) but ${expected + 1} function(s)`,
    );

    const tooFew = realAges();
    tooFew[card.age - 1]![card.id] = CARD_SCRIPTS[card.id]!.slice(0, -1);
    expect(() => mergeAges(tooFew, CARD_DATA.cards)).toThrow(
      `card ${card.id} has ${expected} effect(s) but ${expected - 1} function(s)`,
    );
  });

  test("refuses a card that is not a base card", () => {
    const foreign = realAges();
    foreign[0]!.X001 = [noop];
    expect(() => mergeAges(foreign, CARD_DATA.cards)).toThrow("card X001 is not a base card");
  });
});
