import type { CardRecord, HandlerFn, Json, Manifest, NativePluginBundle } from "@innovation/engine";
import { codeHash } from "../code-hash.json";
import config from "../config.json";
import configSchema from "../config.schema.json";
import manifest from "../plugin.json";
import { CITIES_CARD_DATA } from "./model.ts";
import { citiesRuleHandlers } from "./rules.ts";

export function citiesPlugin(): NativePluginBundle {
  const handlers: Record<string, HandlerFn> = {
    ...citiesRuleHandlers,
  };
  return {
    manifest: manifest as Manifest,
    handlers,
    cards: CITIES_CARD_DATA.cards as unknown as CardRecord[],
    config: config as unknown as Json,
    configSchema: configSchema as unknown as Json,
    codeHash,
  };
}

export {
  CITIES_CARD_DATA,
  CZ,
  flagFountainCounts,
  hasCityInHand,
  type CitiesConfig,
} from "./model.ts";

/** Canonical `PluginModule` factory export. */
export const createPlugin = citiesPlugin;
