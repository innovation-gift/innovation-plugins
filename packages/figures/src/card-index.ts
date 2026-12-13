import { effectHandler, effectHandlerName, isDogmaEffectKind, type CardEffect } from "@innovation/card-sdk";
import type { CardId, HandlerFn } from "@innovation/engine";
import { AGE0_CARDS } from "./cards/age0.ts";
import { AGE1_FIGURES } from "./cards/age1.ts";
import { AGE2_FIGURES } from "./cards/age2.ts";
import { AGE3_FIGURES } from "./cards/age3.ts";
import { AGE4_FIGURES } from "./cards/age4.ts";
import { AGE5_FIGURES } from "./cards/age5.ts";
import { AGE6_FIGURES } from "./cards/age6.ts";
import { AGE7_FIGURES } from "./cards/age7.ts";
import { AGE8_FIGURES } from "./cards/age8.ts";
import { AGE9_FIGURES } from "./cards/age9.ts";
import { AGE10_FIGURES } from "./cards/age10.ts";
import { AGE11_FIGURES } from "./cards/age11.ts";
import { registerFigureSpecs, type FigureCardSpec } from "./karma.ts";
import { FIGURES_CARD_DATA } from "./model.ts";

export const DEFERRED_FIGURES_CARDS: readonly string[] = [];

const ALL_FIGURE_AGE_FILES: ReadonlyArray<{ age: number; specs: readonly FigureCardSpec[] }> = [
  { age: 1, specs: AGE1_FIGURES },
  { age: 2, specs: AGE2_FIGURES },
  { age: 3, specs: AGE3_FIGURES },
  { age: 4, specs: AGE4_FIGURES },
  { age: 5, specs: AGE5_FIGURES },
  { age: 6, specs: AGE6_FIGURES },
  { age: 7, specs: AGE7_FIGURES },
  { age: 8, specs: AGE8_FIGURES },
  { age: 9, specs: AGE9_FIGURES },
  { age: 10, specs: AGE10_FIGURES },
  { age: 11, specs: AGE11_FIGURES },
];

export function verifyFiguresCompleteness(
  age0: Record<CardId, CardEffect[]> = AGE0_CARDS,
  figureAges: ReadonlyArray<{ age: number; specs: readonly FigureCardSpec[] }> = ALL_FIGURE_AGE_FILES,
): { age0Handlers: Record<string, HandlerFn>; figureSpecs: FigureCardSpec[] } {
  const cardsById = new Map(FIGURES_CARD_DATA.cards.map((c) => [c.id, c] as const));
  const deferredSet = new Set(DEFERRED_FIGURES_CARDS);

  // 1. Validate Age 0 dogma scripts (Z001-Z015).
  const age0Handlers: Record<string, HandlerFn> = {};
  for (const [id, scripts] of Object.entries(age0)) {
    const card = cardsById.get(id);
    if (!card || card.age !== 0) {
      throw new Error(`Unknown or non-Age-0 card in age0.ts: ${id}`);
    }
    const dogmaEffects = card.effects.filter((e) => isDogmaEffectKind(e.kind));
    if (scripts.length !== dogmaEffects.length) {
      throw new Error(`Effect count mismatch for ${id}: expected ${dogmaEffects.length}, got ${scripts.length}`);
    }
    dogmaEffects.forEach((eff, idx) => {
      age0Handlers[effectHandlerName(id, eff.ordinal)] = effectHandler(scripts[idx]!);
    });
  }

  // 2. Validate Figure karma specs (F001-F115).
  const seenFigures = new Set<CardId>();
  const figureSpecs: FigureCardSpec[] = [];
  for (const { age, specs } of figureAges) {
    for (const spec of specs) {
      const card = cardsById.get(spec.id);
      if (!card || !spec.id.startsWith("F")) {
        throw new Error(`Unknown Figure card id: ${spec.id}`);
      }
      if (card.age !== age) {
        throw new Error(`Figure ${spec.id} placed in age${age}.ts but cards.json has age ${card.age}`);
      }
      if (seenFigures.has(spec.id)) {
        throw new Error(`Duplicate Figure spec for ${spec.id}`);
      }
      if (deferredSet.has(spec.id)) {
        throw new Error(`Figure ${spec.id} is both implemented and deferred`);
      }
      const expectedOrdinals = new Set(card.effects.map((e) => e.ordinal));
      const actualOrdinals = new Set(spec.karmas.map((k) => k.ordinal));
      if (
        expectedOrdinals.size !== actualOrdinals.size ||
        [...expectedOrdinals].some((o) => !actualOrdinals.has(o))
      ) {
        throw new Error(
          `Karma ordinal mismatch for ${spec.id}: expected [${[...expectedOrdinals].join(",")}], got [${[...actualOrdinals].join(",")}]`,
        );
      }
      seenFigures.add(spec.id);
      figureSpecs.push(spec);
    }
  }

  // 3. Assert 130/130 completeness (zero missing cards).
  for (const card of FIGURES_CARD_DATA.cards) {
    if (deferredSet.has(card.id)) continue;
    if (card.id.startsWith("Z")) {
      if (!(card.id in age0)) throw new Error(`Missing Age 0 card implementation: ${card.id}`);
    } else if (!seenFigures.has(card.id)) {
      throw new Error(`Missing Figure karma implementation: ${card.id}`);
    }
  }

  return { age0Handlers, figureSpecs };
}

const VERIFIED = verifyFiguresCompleteness();
registerFigureSpecs(VERIFIED.figureSpecs);

export function figuresCardHandlers(): Record<string, HandlerFn> {
  return { ...VERIFIED.age0Handlers };
}
