import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  hashData,
  loadRuleset,
  matchLegal,
  matchView,
  startMatch,
  submit,
  validateAction,
  type Action,
  type PluginBundle,
} from "@innovation/engine";
import { basePlugin } from "../src/index.ts";
import { lifecycleHandlers } from "../src/rules.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const GUIDE_PATH = join(REPO_ROOT, "docs/base-extension-guide.md");
const BASE_SRC_DIR = join(REPO_ROOT, "packages/base/src");

function parseSectionTableIds(markdown: string, sectionId: string): string[] {
  const marker = `<!-- GUIDE-SECTION: ${sectionId} -->`;
  const idx = markdown.indexOf(marker);
  if (idx === -1) throw new Error(`Missing guide marker: ${marker}`);
  const after = markdown.slice(idx + marker.length);
  const lines = after.split(/\r?\n/);
  const ids: string[] = [];
  let inTable = false;
  let seenSeparator = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!inTable) {
      if (line.startsWith("|")) {
        inTable = true;
      }
      continue;
    }
    if (!line.startsWith("|")) break;
    if (!seenSeparator) {
      if (/^\|[\s-:|]+\|$/.test(line)) {
        seenSeparator = true;
      }
      continue;
    }
    const firstCell = line.split("|")[1]?.trim() ?? "";
    const m = /^`([^`]+)`$/.exec(firstCell);
    if (!m) throw new Error(`Expected backticked identifier in section ${sectionId}, got: ${firstCell}`);
    ids.push(m[1]!);
  }
  return ids;
}

function readAllTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...readAllTsFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(readFileSync(full, "utf8"));
  }
  return out;
}

function sortedUnique(items: readonly string[]): string[] {
  return [...new Set(items)].sort();
}

describe("Phase 4 — Plugin-author guide parity and runnable example (§A10)", () => {
  const guide = readFileSync(GUIDE_PATH, "utf8");
  const base = basePlugin();

  test("parsed guide tables have exact 1-to-1 parity with basePlugin().manifest and base src hooks/lifecycles", () => {
    const assertExactParity = (section: string, actual: readonly string[]) => {
      const documented = parseSectionTableIds(guide, section);
      // No duplicate rows in the guide table.
      expect(documented.length).toBe(new Set(documented).size);
      expect(sortedUnique(documented)).toEqual(sortedUnique(actual));
    };

    // 1. Base manifest declarations.
    assertExactParity(
      "base-zones",
      (base.manifest.zones ?? []).map((z) => z.id),
    );
    assertExactParity(
      "base-store",
      (base.manifest.store ?? []).map((s) => s.id),
    );
    assertExactParity(
      "base-actions",
      (base.manifest.actions ?? []).map((a) => a.id),
    );
    assertExactParity(
      "base-ops",
      (base.manifest.ops ?? []).map((o) => o.id),
    );
    assertExactParity(
      "base-slots",
      (base.manifest.slots ?? []).map((s) => s.id),
    );
    assertExactParity(
      "base-queries",
      (base.manifest.queries ?? []).map((q) => q.id),
    );

    // 2. Base ctx.hook(...) and ctx.reduceHook(...) points parsed directly from packages/base/src/**/*.ts.
    const baseSources = readAllTsFiles(BASE_SRC_DIR).join("\n");
    const baseHooks = [...baseSources.matchAll(/ctx\.hook\(\s*"([^"]+)"/g)].map((m) => m[1]!);
    const baseReduceHooks = [...baseSources.matchAll(/ctx\.reduceHook(?:<[\s\S]*?>)?\(\s*"([^"]+)"/g)].map(
      (m) => m[1]!,
    );
    assertExactParity("base-hooks", baseHooks);
    assertExactParity("base-reduce-hooks", baseReduceHooks);

    // 3. Base callable lifecycle handlers exported in packages/base/src/rules.ts.
    assertExactParity("base-lifecycle", Object.keys(lifecycleHandlers));
  });

  test("Section 2 example plugin extracted directly from docs/base-extension-guide.md loads, validates, and runs end-to-end", () => {
    const section2 = guide.slice(guide.indexOf("## 2."));
    const codeMatch = /```ts\n([\s\S]*?)```/.exec(section2);
    expect(codeMatch).not.toBeNull();
    const tsSource = codeMatch![1]!;

    // Strip the module import and export keyword, transpile TS -> JS via Bun.Transpiler, and instantiate!
    const executableTs = tsSource
      .replace(/^import[\s\S]*?from\s+"@innovation\/engine";\s*/m, "")
      .replace(/export function discountExpansionPlugin/, "function discountExpansionPlugin");
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const jsBody = `${transpiler.transformSync(executableTs)}\nreturn discountExpansionPlugin();`;
    const factory = new Function("hashData", jsBody) as (h: typeof hashData) => PluginBundle;
    const discountPlugin = factory(hashData);

    // Load alongside base with custom match config override (`achieveDiscount: 5` + `two_actions` so turn 1 has 2 actions).
    const rs = loadRuleset([base, discountPlugin], {
      match: {
        config: {
          base: { turn: { firstTurnActionRule: "two_actions" } },
          discount: { achieveDiscount: 5 },
        },
      },
    });
    expect(rs.plugins.get("discount")?.codeHash).toBe(hashData("discount-expansion-v1"));

    let { match } = startMatch(rs, { matchId: "guide-demo", seats: ["alice", "bob"], seed: "guide-seed" });

    // Complete initial_meld for both seats (`opRevealMelds` does not fire `meldTriggers`, so meldsSeen stays 0).
    for (const seat of ["alice", "bob"]) {
      const legal = matchLegal(rs, match, seat) as Action[];
      const res = submit(rs, match, legal[0]!);
      expect(res.outcome.status).toBe("committed");
      match = res.match;
    }

    const viewAfterInit = matchView(rs, match, "alice");
    expect(viewAfterInit.store.meldsSeen).toEqual({ alice: 0, bob: 0 });
    const turn = viewAfterInit.store.turn as { active: number };
    const activeSeat = ["alice", "bob"][turn.active]!;
    const inactiveSeat = ["alice", "bob"][1 - turn.active]!;

    // Before melding on a turn, `bonus_draw` is not legal and validateAction rejects with NO_MELDS_YET.
    expect((matchLegal(rs, match, activeSeat) as Action[]).some((a) => a.type === "bonus_draw")).toBe(false);
    const valBeforeMeld = validateAction(rs, match, { type: "bonus_draw", seat: activeSeat });
    expect(valBeforeMeld.ok).toBe(false);
    if (!valBeforeMeld.ok) expect(valBeforeMeld.error.code).toBe("NO_MELDS_YET");

    // Because `achieveDiscount: 5` discounted age-1 achievement cost from 5 -> 0, age-1 achieve is immediately legal!
    expect(
      (matchLegal(rs, match, activeSeat) as Action[]).some((a) => a.type === "achieve" && a.age === 1),
    ).toBe(true);

    // Perform a regular meld on action 1 -> fires `meldTriggers` -> increments `meldsSeen[activeSeat]` to 1.
    const meldAct = (matchLegal(rs, match, activeSeat) as Action[]).find((a) => a.type === "meld")!;
    expect(meldAct).toBeDefined();
    const afterMeld = submit(rs, match, meldAct);
    expect(afterMeld.outcome.status).toBe("committed");
    match = afterMeld.match;
    expect((matchView(rs, match, activeSeat).store.meldsSeen as Record<string, number>)[activeSeat]).toBe(1);

    // Now on action 2, active seat sees `bonus_draw`, passes validateAction, and commits cleanly!
    const activeLegal = matchLegal(rs, match, activeSeat) as Action[];
    const bonusAction = activeLegal.find((a) => a.type === "bonus_draw");
    expect(bonusAction).toEqual({ type: "bonus_draw", seat: activeSeat });

    expect(validateAction(rs, match, bonusAction!).ok).toBe(true);
    expect(validateAction(rs, match, { type: "bonus_draw", seat: inactiveSeat }).ok).toBe(false);

    const handBefore = matchView(rs, match, activeSeat).piles.find(
      (p) => p.zone === "hand" && p.seat === activeSeat,
    )!.cards!.length;
    const turnBefore = matchView(rs, match, activeSeat).store.turn as {
      active: number;
      actionsRemaining: number;
      turnNumber: number;
    };
    expect(turnBefore.actionsRemaining).toBe(1);
    const afterBonus = submit(rs, match, bonusAction!);
    expect(afterBonus.outcome.status).toBe("committed");
    const viewAfterBonus = matchView(rs, afterBonus.match, activeSeat);
    const handAfter = viewAfterBonus.piles.find((p) => p.zone === "hand" && p.seat === activeSeat)!.cards!.length;
    expect(handAfter).toBe(handBefore + 1);
    // Verify `actBonusDraw` spent the action and advanced the turn (not infinite free actions!).
    const turnAfter = viewAfterBonus.store.turn as { active: number; actionsRemaining: number; turnNumber: number };
    expect(turnAfter.active).toBe(1 - turnBefore.active);
    expect(turnAfter.turnNumber).toBe(turnBefore.turnNumber + 1);
    expect(rs.modifiers.get("base.achieveCost")?.map((m) => m.id)).toEqual(["discount.cost"]);
  });
});
