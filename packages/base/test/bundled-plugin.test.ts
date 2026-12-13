import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRuleset } from "@innovation/engine";
import { basePlugin } from "../src/index.ts";

test("a standalone Bun bundle keeps the source plugin and ruleset hashes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "innovation-base-"));
  try {
    const result = await Bun.build({
      entrypoints: [join(import.meta.dir, "../src/index.ts")],
      outdir: dir,
      target: "bun",
      minify: true,
    });
    expect(result.success).toBe(true);
    const { basePlugin: bundledPlugin } = await import(result.outputs[0]!.path) as typeof import("../src/index.ts");
    const source = basePlugin();
    const bundled = bundledPlugin();
    expect(bundled.codeHash).toBe(source.codeHash);
    expect(loadRuleset([bundled]).hash).toBe(loadRuleset([source]).hash);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
