import type { CardRecord, HandlerFn, Json, Manifest, NativePluginBundle } from "@innovation/engine";
import { codeHash } from "../code-hash.json";
import config from "../config.json";
import configSchema from "../config.schema.json";
import manifest from "../plugin.json";
import { echoesCardHandlers } from "./cards.js";
import { ECHOES_CARD_DATA } from "./model.js";
import { echoesRuleHandlers } from "./rules.js";

export function echoesPlugin(): NativePluginBundle {
  const handlers: Record<string, HandlerFn> = {
    ...echoesRuleHandlers,
    ...echoesCardHandlers(),
  };
  return {
    manifest: manifest as Manifest,
    handlers,
    cards: ECHOES_CARD_DATA.cards as unknown as CardRecord[],
    config: config as unknown as Json,
    configSchema: configSchema as unknown as Json,
    codeHash,
  };
}

export { bestSplayOf, ECHOES_CARD_DATA, EZ, forecastLimitOf, forecastOf, type EchoesConfig } from "./model.js";

/** Canonical `PluginModule` factory export. */
export const createPlugin = echoesPlugin;
