import type { CardEffect } from "@innovation/card-sdk";

/** All 115 Artifacts cards are implemented (0 deferred). */
export const DEFERRED_ARTIFACTS_CARDS: ReadonlySet<string> = new Set();

/**
 * Merges Artifacts age files (index 0 = age 1). Throws when a card is unknown,
 * scripted in the wrong age file, duplicated, has the wrong effect count, is
 * both scripted and deferred, or is neither scripted nor deferred.
 */
export function mergeArtifactsAges(
  ages: ReadonlyArray<Record<string, CardEffect[]>>,
  cards: ReadonlyArray<{ id: string; age: number; effects: readonly unknown[] }>,
  deferred: ReadonlySet<string> = DEFERRED_ARTIFACTS_CARDS,
): Record<string, CardEffect[]> {
  const out: Record<string, CardEffect[]> = {};
  ages.forEach((scripts, index) => {
    for (const [card, effects] of Object.entries(scripts)) {
      const data = cards.find((c) => c.id === card);
      if (!data) throw new Error(`card ${card} is not an artifacts card`);
      if (data.age !== index + 1) {
        throw new Error(`card ${card} is age ${data.age}, scripted in age${index + 1}.ts`);
      }
      if (Object.hasOwn(out, card)) throw new Error(`card ${card} scripted more than once`);
      if (deferred.has(card)) throw new Error(`card ${card} is both scripted and listed in deferred`);
      const expected = data.effects.length;
      if (effects.length !== expected) {
        throw new Error(`card ${card} has ${expected} effect(s) but ${effects.length} function(s)`);
      }
      out[card] = effects;
    }
  });
  const missing = cards.filter((c) => !Object.hasOwn(out, c.id) && !deferred.has(c.id)).map((c) => c.id);
  if (missing.length > 0) throw new Error(`artifacts card(s) without a script: ${missing.join(", ")}`);
  return out;
}
