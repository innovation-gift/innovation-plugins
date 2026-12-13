import { effectHandler, type CardEffect } from "@innovation/card-sdk";
import type { HandlerFn } from "@innovation/engine";
import { DEFERRED_ARTIFACTS_CARDS, mergeArtifactsAges } from "../card-index.js";
import { ARTIFACTS_CARD_DATA } from "../model.js";
import { age1 } from "./age1.js";
import { age10 } from "./age10.js";
import { age11 } from "./age11.js";
import { age2 } from "./age2.js";
import { age3 } from "./age3.js";
import { age4 } from "./age4.js";
import { age5 } from "./age5.js";
import { age6 } from "./age6.js";
import { age7 } from "./age7.js";
import { age8 } from "./age8.js";
import { age9 } from "./age9.js";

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
