import { effectHandler, type CardEffect } from "@innovation/card-sdk";
import type { HandlerFn } from "@innovation/engine";
import { mergeUnseenAges } from "./card-index.js";
import { age1 } from "./cards/age1.js";
import { age2 } from "./cards/age2.js";
import { age3 } from "./cards/age3.js";
import { age4 } from "./cards/age4.js";
import { age5 } from "./cards/age5.js";
import { age6 } from "./cards/age6.js";
import { age7 } from "./cards/age7.js";
import { age8 } from "./cards/age8.js";
import { age9 } from "./cards/age9.js";
import { age10 } from "./cards/age10.js";
import { age11 } from "./cards/age11.js";
import { UNSEEN_CARD_DATA } from "./model.js";

export const UNSEEN_AGE_FILES: ReadonlyArray<Record<string, CardEffect[]>> = [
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

export const UNSEEN_CARDS: Readonly<Record<string, CardEffect[]>> = mergeUnseenAges(
  UNSEEN_AGE_FILES,
  UNSEEN_CARD_DATA.cards,
);

export function unseenCardHandlers(): Record<string, HandlerFn> {
  const out: Record<string, HandlerFn> = {};
  for (const [card, effects] of Object.entries(UNSEEN_CARDS)) {
    effects.forEach((effect, ordinal) => {
      out[`card.${card}.${ordinal}`] = effectHandler(effect);
    });
  }
  return out;
}
