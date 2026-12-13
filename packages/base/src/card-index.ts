import type { CardEffect } from "./cardctx.js";

/**
 * Merges the age files (index 0 = age 1). Throws when a card is not a base
 * card, sits in the wrong age file (so no card can sit in two files), has the
 * wrong number of effect functions, or when any base card has no script.
 */
export function mergeAges(
  ages: ReadonlyArray<Record<string, CardEffect[]>>,
  cards: ReadonlyArray<{ id: string; age: number; effects: readonly unknown[] }>,
): Record<string, CardEffect[]> {
  const out: Record<string, CardEffect[]> = {};
  ages.forEach((scripts, index) => {
    for (const [card, effects] of Object.entries(scripts)) {
      const data = cards.find((c) => c.id === card);
      if (!data) throw new Error(`card ${card} is not a base card`);
      if (data.age !== index + 1) throw new Error(`card ${card} is age ${data.age}, scripted in age${index + 1}.ts`);
      const expected = data.effects.length;
      if (effects.length !== expected) {
        throw new Error(`card ${card} has ${expected} effect(s) but ${effects.length} function(s)`);
      }
      out[card] = effects;
    }
  });
  const missing = cards.filter((c) => !Object.hasOwn(out, c.id)).map((c) => c.id);
  if (missing.length > 0) throw new Error(`base card(s) without a script: ${missing.join(", ")}`);
  return out;
}
