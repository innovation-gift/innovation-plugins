import type { CardRecord, HandlerFn, Json, Manifest, NativePluginBundle } from "@innovation/engine";
import { codeHash } from "../code-hash.json";
import config from "../config.json";
import configSchema from "../config.schema.json";
import manifest from "../plugin.json";
import { unseenCardHandlers } from "./cards.js";
import { UNSEEN_CARD_DATA } from "./model.js";
import { unseenRuleHandlers } from "./rules.js";

export function unseenPlugin(): NativePluginBundle {
  const handlers: Record<string, HandlerFn> = {
    ...unseenRuleHandlers,
    ...unseenCardHandlers(),
  };
  return {
    manifest: manifest as Manifest,
    handlers,
    cards: UNSEEN_CARD_DATA.cards as unknown as CardRecord[],
    config: config as unknown as Json,
    configSchema: configSchema as unknown as Json,
    codeHash,
  };
}

export { bestSplayOf, safeLimitOf, safeOf, UNSEEN_CARD_DATA, UZ, type UnseenConfig } from "./model.js";

/** Canonical `PluginModule` factory export. */
export const createPlugin = unseenPlugin;
