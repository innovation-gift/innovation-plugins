import { describe, expect, test } from "bun:test";
import { isPluginPack } from "@innovation/engine";
import { createPluginPack } from "../src/index.ts";

describe("@innovation/plugins scaffold", () => {
  test("exports a valid PluginPack", () => {
    expect(isPluginPack(createPluginPack())).toBe(true);
  });
});
