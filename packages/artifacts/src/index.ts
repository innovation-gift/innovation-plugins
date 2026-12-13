import type { CardRecord, HandlerFn, Json, Manifest, NativePluginBundle } from "@innovation/engine";
import { codeHash } from "../code-hash.json";
import config from "../config.json";
import configSchema from "../config.schema.json";
import manifest from "../plugin.json";
import { artifactsCardHandlers } from "./cards/index.ts";
import { ARTIFACTS_CARD_DATA } from "./model.ts";
import { artifactsRuleHandlers } from "./rules.ts";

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

export { DEFERRED_ARTIFACTS_CARDS, mergeArtifactsAges } from "./card-index.ts";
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
} from "./model.ts";

/** Canonical `PluginModule` factory export. */
export const createPlugin = artifactsPlugin;
