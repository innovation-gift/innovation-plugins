import type { PluginPack } from "@innovation/engine";

/** Root plugin-pack factory. Populated on the extraction feature branch. */
export function createPluginPack(): PluginPack {
  return {
    plugins: [],
    presets: {},
  };
}
