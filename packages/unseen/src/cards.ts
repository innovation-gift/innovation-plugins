import { effectHandler, type CardEffect } from "@innovation/card-sdk";
import type { HandlerFn } from "@innovation/engine";
import { mergeUnseenAges } from "./card-index.ts";
import { age1 } from "./cards/age1.ts";
import { age2 } from "./cards/age2.ts";
import { age3 } from "./cards/age3.ts";
import { age4 } from "./cards/age4.ts";
import { age5 } from "./cards/age5.ts";
import { age6 } from "./cards/age6.ts";
import { age7 } from "./cards/age7.ts";
import { age8 } from "./cards/age8.ts";
import { age9 } from "./cards/age9.ts";
import { age10 } from "./cards/age10.ts";
import { age11 } from "./cards/age11.ts";
import { UNSEEN_CARD_DATA } from "./model.ts";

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
