import { artifactsPlugin } from "@innovation/artifacts";
import { basePlugin } from "@innovation/base";
import { citiesPlugin } from "@innovation/cities";
import { echoesPlugin } from "@innovation/echoes";
import type { ConfigLayer, PluginPack } from "@innovation/engine";
import { figuresPlugin } from "@innovation/figures";
import { unseenPlugin } from "@innovation/unseen";
import officialPreset from "../presets/official.json";

export const OFFICIAL_PRESET: ConfigLayer = officialPreset as unknown as ConfigLayer;

/**
 * Canonical `PluginPackModule` factory returning all six game plugins in
 * dependency order, the `official` conflict-resolution preset, and
 * `defaultPlugins: ["base"]`.
 */
export function createPluginPack(): PluginPack {
  return {
    plugins: [
      basePlugin(),
      unseenPlugin(),
      echoesPlugin(),
      citiesPlugin(),
      artifactsPlugin(),
      figuresPlugin(),
    ],
    presets: {
      official: OFFICIAL_PRESET,
    },
    defaultPlugins: ["base"],
  };
}

export { artifactsPlugin, basePlugin, citiesPlugin, echoesPlugin, figuresPlugin, unseenPlugin };
