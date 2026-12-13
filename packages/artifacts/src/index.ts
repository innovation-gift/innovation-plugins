import type { CardRecord, HandlerFn, Json, Manifest, NativePluginBundle } from "@innovation/engine";
import { codeHash } from "../code-hash.json";
import config from "../config.json";
import configSchema from "../config.schema.json";
import manifest from "../plugin.json";
import { artifactsCardHandlers } from "./cards/index.js";
import { ARTIFACTS_CARD_DATA } from "./model.js";
import { artifactsRuleHandlers } from "./rules.js";

export function artifactsPlugin(): NativePluginBundle {
  const handlers: Record<string, HandlerFn> = {
    ...artifactsRuleHandlers,
    ...artifactsCardHandlers(),
  };
  return {
    manifest: manifest as Manifest,
    handlers,
    cards: ARTIFACTS_CARD_DATA.cards as unknown as CardRecord[],
    config: config as unknown as Json,
    configSchema: configSchema as unknown as Json,
    codeHash,
  };
}

export { DEFERRED_ARTIFACTS_CARDS, mergeArtifactsAges } from "./card-index.js";
export {
  ARTIFACTS_CARD_DATA,
  AZ,
  claimedMuseums,
  displayOf,
  hexSlot,
  isShowcasePending,
  museumCount,
  museumOf,
  sameHexSlot,
  type ArtifactsConfig,
} from "./model.js";

/** Canonical `PluginModule` factory export. */
export const createPlugin = artifactsPlugin;
