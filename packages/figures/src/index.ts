import type { CardRecord, HandlerFn, Json, Manifest, NativePluginBundle } from "@innovation/engine";
import { codeHash } from "../code-hash.json";
import config from "../config.json";
import configSchema from "../config.schema.json";
import manifest from "../plugin.json";
import { figuresCardHandlers } from "./card-index.ts";
import { FIGURES_CARD_DATA } from "./model.ts";
import { figuresRuleHandlers } from "./rules.ts";

export function figuresPlugin(): NativePluginBundle {
  const handlers: Record<string, HandlerFn> = {
    ...figuresRuleHandlers,
    ...figuresCardHandlers(),
  };
  return {
    manifest: manifest as Manifest,
    handlers,
    cards: FIGURES_CARD_DATA.cards as unknown as CardRecord[],
    config: config as unknown as Json,
    configSchema: configSchema as unknown as Json,
    codeHash,
  };
}

export { DEFERRED_FIGURES_CARDS } from "./card-index.ts";
export {
  ALL_FIGURE_IDS,
  COLOR_TO_DECREE,
  DECREE_COLOR,
  DECREE_IDS,
  FIGURES_CARD_DATA,
  FZ,
  achievableBoardColors,
  canAuspice,
  decreesOf,
  hasTopFigure,
  isF074Active,
  isFigureCard,
  topFiguresOf,
  type DecreeId,
  type DecreeState,
  type FiguresConfig,
} from "./model.ts";

/** Canonical `PluginModule` factory export. */
export const createPlugin = figuresPlugin;
