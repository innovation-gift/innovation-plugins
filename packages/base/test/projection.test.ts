/**
 * The projection must not pass vacuously: anything a seat can see that the
 * legacy view would hide has to show up in `hiddenVisible`.
 */
import { describe, expect, test } from "bun:test";
import { basePlugin, COLORS } from "@innovation/base";
import { loadRuleset, matchView, startMatch, type MatchView } from "@innovation/engine";
import { projectKernel } from "./projection.ts";

const ruleset = loadRuleset([basePlugin()]);

function viewFor(viewer: string): MatchView {
  const { match } = startMatch(ruleset, { matchId: "p", seats: ["alice", "bob"], seed: "projection" });
  return matchView(ruleset, match, viewer);
}

describe("parity projection: hidden information", () => {
  test("a clean view reports nothing hidden", () => {
    expect(projectKernel(viewFor("alice"), COLORS, 11).hiddenVisible).toEqual([]);
  });

  test("an option list shown to a seat that is not choosing is flagged", () => {
    const view = viewFor("alice");
    view.pending = {
      own: false,
      seat: "bob",
      prompt: "base.pick",
      index: 0,
      options: [{ id: "B004", enabled: true }],
    } as unknown as MatchView["pending"];
    expect(projectKernel(view, COLORS, 11).hiddenVisible).toEqual(["pending:options"]);
  });

  test("another seat's owner-only store value is flagged", () => {
    const view = viewFor("alice");
    view.store.meldCommit = { alice: null, bob: "B004" };
    expect(projectKernel(view, COLORS, 11).hiddenVisible).toEqual(["store:meldCommit:bob"]);
  });

  test("a store entry the projection has not classified is flagged, whatever its content", () => {
    const view = viewFor("alice");
    view.store.secretPlans = { bob: ["B004"] };
    expect(projectKernel(view, COLORS, 11).hiddenVisible).toEqual(["store:secretPlans:unclassified"]);
  });

  test("every store entry the base plugin declares is classified", () => {
    const declared = basePlugin().manifest.store!.map((s) => s.id);
    const view = viewFor("alice");
    expect("subGameState" in view.store).toBe(false);
    for (const id of declared) view.store[id] ??= null;
    const flagged = projectKernel(view, COLORS, 11).hiddenVisible.filter((h) => h.endsWith(":unclassified"));
    expect(flagged).toEqual([]);
  });
});
