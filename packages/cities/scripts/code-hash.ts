import { join } from "node:path";
import { syncPluginCodeHash } from "@innovation/card-sdk/tooling";

syncPluginCodeHash({
  pluginRoot: join(import.meta.dir, ".."),
  pluginId: "cities",
  check: Bun.argv.includes("--check"),
});
