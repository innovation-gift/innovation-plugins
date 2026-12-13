import type { CardRecord, HandlerFn, Json, Manifest, NativePluginBundle } from "@innovation/engine";
import { codeHash } from "../code-hash.json";
import config from "../config.json";
import configSchema from "../config.schema.json";
import manifest from "../plugin.json";
import { actionHandlers } from "./actions.js";
import { mergeAges } from "./card-index.js";
import { effectHandler, type CardEffect } from "./cardctx.js";
import { age1 } from "./cards/age1.js";
import { age10 } from "./cards/age10.js";
import { age11 } from "./cards/age11.js";
import { age2 } from "./cards/age2.js";
import { age3 } from "./cards/age3.js";
import { age4 } from "./cards/age4.js";
import { age5 } from "./cards/age5.js";
import { age6 } from "./cards/age6.js";
import { age7 } from "./cards/age7.js";
import { age8 } from "./cards/age8.js";
import { age9 } from "./cards/age9.js";
import { CARD_DATA, effectHandlerName } from "./model.js";
import { opHandlers } from "./ops.js";
import { lifecycleHandlers } from "./rules.js";
import { queryHandlers, slotHandlers } from "./slots.js";

/** The card scripts, one file per age. */
const AGES: ReadonlyArray<Record<string, CardEffect[]>> = [age1, age2, age3, age4, age5, age6, age7, age8, age9, age10, age11];

export const CARD_SCRIPTS: Readonly<Record<string, CardEffect[]>> = mergeAges(AGES, CARD_DATA.cards);

function cardHandlers(): Record<string, HandlerFn> {
  const out: Record<string, HandlerFn> = {};
  for (const [card, effects] of Object.entries(CARD_SCRIPTS)) {
    effects.forEach((effect, ordinal) => {
      out[effectHandlerName(card, ordinal)] = effectHandler(effect);
    });
  }
  return out;
}

export function basePlugin(): NativePluginBundle {
  const handlers: Record<string, HandlerFn> = {
    ...actionHandlers,
    ...lifecycleHandlers,
    ...opHandlers,
    ...slotHandlers,
    ...queryHandlers,
    ...cardHandlers(),
  };
  return {
    manifest: manifest as Manifest,
    handlers,
    cards: CARD_DATA.cards as unknown as CardRecord[],
    config: config as unknown as Json,
    configSchema: configSchema as unknown as Json,
    codeHash,
  };
}

export type { CardCtx, CardEffect, EffectInput, EffectOutput } from "./cardctx.js";
export { CARD_DATA, COLORS, Z, type BaseCard, type BaseConfig, type Splay, type TurnState } from "./model.js";

/** Canonical `PluginModule` factory export. */
export const createPlugin = basePlugin;
