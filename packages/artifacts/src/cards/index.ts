import { effectHandler, type CardEffect } from "@innovation/card-sdk";
import type { HandlerFn } from "@innovation/engine";
import { DEFERRED_ARTIFACTS_CARDS, mergeArtifactsAges } from "../card-index.ts";
import { ARTIFACTS_CARD_DATA } from "../model.ts";
import { age1 } from "./age1.ts";
import { age10 } from "./age10.ts";
import { age11 } from "./age11.ts";
import { age2 } from "./age2.ts";
import { age3 } from "./age3.ts";
import { age4 } from "./age4.ts";
import { age5 } from "./age5.ts";
import { age6 } from "./age6.ts";
import { age7 } from "./age7.ts";
import { age8 } from "./age8.ts";
import { age9 } from "./age9.ts";

export const ARTIFACTS_AGE_FILES: ReadonlyArray<Record<string, CardEffect[]>> = [
  age1,
  age2,
  age3,
  age4,
  age5,
  age6,
  age7,
  age8,
  age9,
  age10,
  age11,
];

export const ARTIFACTS_CARDS: Readonly<Record<string, CardEffect[]>> = mergeArtifactsAges(
  ARTIFACTS_AGE_FILES,
  ARTIFACTS_CARD_DATA.cards,
  DEFERRED_ARTIFACTS_CARDS,
);

export function artifactsCardHandlers(): Record<string, HandlerFn> {
  const out: Record<string, HandlerFn> = {};
  for (const [card, effects] of Object.entries(ARTIFACTS_CARDS)) {
    effects.forEach((effect, ordinal) => {
      out[`card.${card}.${ordinal}`] = effectHandler(effect);
    });
  }
  return out;
}

export { DEFERRED_ARTIFACTS_CARDS, mergeArtifactsAges };
