import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { implementedCardsOf, ICON_SLOTS, SPLAY_VISIBLE } from "@innovation/card-sdk";
import { isPluginPack, loadRuleset, startMatch } from "@innovation/engine";
import { loadPluginModule, loadPluginPack, PluginRegistry, startHttpServer } from "@innovation/server";
import { createPluginPack } from "../src/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");

describe("@innovation/plugins typed PluginPack and package exports", () => {
  test("createPluginPack returns all 6 plugins, official preset, and 705 implemented cards via @innovation/card-sdk", () => {
    const pack = createPluginPack();
    expect(isPluginPack(pack)).toBe(true);
    expect(pack.plugins.map((p) => p.manifest.id)).toEqual([
      "base",
      "unseen",
      "echoes",
      "cities",
      "artifacts",
      "figures",
    ]);
    expect(pack.defaultPlugins).toEqual(["base"]);
    expect(Object.keys(pack.presets ?? {})).toEqual(["official"]);

    const counts = Object.fromEntries(pack.plugins.map((p) => [p.manifest.id, implementedCardsOf(p).length]));
    expect(counts).toEqual({
      base: 115,
      unseen: 115,
      echoes: 115,
      cities: 115,
      artifacts: 115,
      figures: 130,
    });
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(705);
    expect(ICON_SLOTS).toHaveLength(6);
    expect(SPLAY_VISIBLE.aslant).toEqual(["topLeft", "bottomLeft", "bottomCenter", "bottomRight"]);

    const rs = loadRuleset(pack.plugins, { preset: pack.presets!.official });
    const started = startMatch(rs, { matchId: "pack-all6", seats: ["alice", "bob"], seed: "pack-seed" });
    expect(started.match.committed.store.target).toBe(11);
  });

  test("loadPluginPack and loadPluginModule resolve built package exports (no raw src/index.ts) and boot HTTP server", async () => {
    const pack = await loadPluginPack(REPO_ROOT);
    expect(pack.plugins.map((p) => p.manifest.id)).toEqual([
      "base",
      "unseen",
      "echoes",
      "cities",
      "artifacts",
      "figures",
    ]);

    for (const id of ["base", "unseen", "echoes", "cities", "artifacts", "figures"] as const) {
      const bundle = await loadPluginModule(resolve(REPO_ROOT, "packages", id));
      expect(bundle.manifest.id).toBe(id);
    }

    const registry = PluginRegistry.fromPack(pack);
    const running = await startHttpServer({ port: 0, dbPath: ":memory:", registry, sseKeepAliveMs: 0 });
    try {
      const created = await fetch(`${running.url}/matches`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seats: ["alice", "bob"],
          plugins: ["base", "unseen", "echoes", "cities", "artifacts", "figures"],
          preset: "official",
        }),
      });
      expect(created.status).toBe(201);
      const body = (await created.json()) as { matchId: string; rulesetHash: string };
      expect(body.matchId).toMatch(/^m_/);
      expect(body.rulesetHash.length).toBe(64);
    } finally {
      await running.stop();
    }
  });
});
