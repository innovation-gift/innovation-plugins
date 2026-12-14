import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { artifactsPlugin, AZ } from "@innovation/artifacts";
import { basePlugin } from "@innovation/base";
import { CARD_SDK_CODE_HASH, Z, type Splay, type TurnState } from "@innovation/card-sdk";
import { computePluginCodeHash } from "@innovation/card-sdk/tooling";
import { citiesPlugin } from "@innovation/cities";
import { echoesPlugin } from "@innovation/echoes";
import {
  answer,
  hashData,
  loadRuleset,
  matchLegal,
  matchView,
  pileKey,
  startMatch,
  submit,
  validateAction,
  type Action,
  type CardId,
  type ConfigLayer,
  type KernelState,
  type MatchRecord,
  type PileRef,
  type Ruleset,
  type Seat,
} from "@innovation/engine";
import { unseenPlugin, UZ } from "@innovation/unseen";
import officialPresetJson from "../../../presets/official.json";
import {
  ALL_FIGURE_IDS,
  DEFERRED_FIGURES_CARDS,
  FIGURES_CARD_DATA,
  figuresPlugin,
  FZ,
} from "../src/index.ts";

const OFFICIAL_PRESET = officialPresetJson as ConfigLayer;

function cloneState(m: MatchRecord): KernelState {
  return structuredClone(m.committed) as KernelState;
}

function removeEverywhere(state: KernelState, card: CardId): void {
  for (const pile of Object.values(state.piles)) {
    const idx = pile.cards.indexOf(card);
    if (idx !== -1) pile.cards.splice(idx, 1);
  }
}

function ensurePile(
  state: KernelState,
  ref: PileRef,
): { ref: PileRef; cards: CardId[]; attrs: Record<string, unknown> } {
  const key = pileKey(ref);
  let pile = state.piles[key] as { ref: PileRef; cards: CardId[]; attrs: Record<string, unknown> } | undefined;
  if (!pile) {
    pile = { ref, cards: [], attrs: ref.zone === "board" ? { splay: "none" } : {} };
    state.piles[key] = pile as KernelState["piles"][string];
  }
  return pile;
}

function place(state: KernelState, card: CardId, ref: PileRef, at: "top" | "bottom" = "top"): void {
  removeEverywhere(state, card);
  const pile = ensurePile(state, ref);
  if (at === "bottom") pile.cards.unshift(card);
  else pile.cards.push(card);
}

function setSplay(state: KernelState, seat: Seat, color: string, splay: Splay): void {
  ensurePile(state, Z.board(seat, color)).attrs.splay = splay;
}

function setTurn(state: KernelState, patch: Partial<TurnState>): void {
  const prev = state.store.turn as unknown as TurnState;
  state.store.turn = { ...prev, ...patch } as unknown as KernelState["store"][string];
}

function clearSeat(state: KernelState, seat: Seat): void {
  ensurePile(state, Z.hand(seat)).cards.length = 0;
  ensurePile(state, Z.score(seat)).cards.length = 0;
  for (const col of ["red", "blue", "green", "yellow", "purple"]) {
    ensurePile(state, Z.board(seat, col)).cards.length = 0;
    setSplay(state, seat, col, "none");
  }
  for (let age = 0; age <= 11; age++) {
    ensurePile(state, Z.achievements(seat, age)).cards.length = 0;
  }
}

function newPlaying(
  rs: Ruleset,
  seats: Seat[] = ["alice", "bob"],
  seed = 1,
): { match: MatchRecord; state: KernelState } {
  const { match } = startMatch(rs, { matchId: `fig-${seed}`, seats, seed });
  const state = cloneState(match);
  setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
  for (const s of seats) clearSeat(state, s);
  return { match: { committed: state, open: null }, state };
}

function resolveAll(
  rs: Ruleset,
  match: MatchRecord,
  action: Action,
  picker?: (pending: NonNullable<MatchRecord["open"]>["pending"]) => string[],
) {
  let res = submit(rs, match, action);
  let guard = 0;
  const prompts: string[] = [];
  while (res.outcome.status === "pending") {
    guard++;
    if (guard > 60) throw new Error(`resolveAll exceeded 60 choices; last prompt=${res.outcome.pending.prompt}`);
    const p = res.outcome.pending;
    prompts.push(p.prompt);
    const chosen = picker
      ? picker(p)
      : p.options
          .filter((o) => o.enabled !== false)
          .slice(0, Math.min(p.min, p.options.length))
          .map((o) => o.id);
    res = answer(rs, res.match, p.seat, chosen);
  }
  return { res, prompts };
}

function collectTsFiles(dir: string, prefix = ""): Array<[string, string]> {
  const files: Array<[string, string]> = [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const e of entries) {
    const rel = prefix + e.name;
    const p = join(dir, e.name);
    if (e.isDirectory()) files.push(...collectTsFiles(p, rel + "/"));
    else if (e.isFile() && e.name.endsWith(".ts")) files.push([rel, readFileSync(p, "utf8")]);
  }
  return files;
}

// ---------------------------------------------------------------------------
// 1. Completeness, codeHash, supply & Age 0 lifecycle
// ---------------------------------------------------------------------------

describe("Phase B5 — Figures completeness, codeHash, supply & Age 0 lifecycle", () => {
  test("scripts all 130/130 cards (115 Figures + 15 Age 0) with empty DEFERRED_FIGURES_CARDS and valid codeHash", () => {
    expect(DEFERRED_FIGURES_CARDS).toEqual([]);
    expect(FIGURES_CARD_DATA.cards).toHaveLength(130);
    expect(ALL_FIGURE_IDS).toHaveLength(115);

    const plugin = figuresPlugin();
    const expectedHash = computePluginCodeHash(join(import.meta.dir, "../src"), "figures", CARD_SDK_CODE_HASH);
    expect(plugin.codeHash).toBe(expectedHash);

    const rs = loadRuleset([basePlugin(), plugin]);
    const { match } = startMatch(rs, { matchId: "supply", seats: ["alice", "bob"], seed: 1 });
    expect(match.committed.store.target).toBe(7); // 6 + 1
    expect(match.committed.store.age0Introduced).toBe(false);
    let figCount = 0;
    for (let age = 1; age <= 11; age++) {
      figCount += ensurePile(match.committed as KernelState, FZ.deck(age)).cards.length;
    }
    expect(figCount).toBe(115);
    expect(ensurePile(match.committed as KernelState, FZ.deck(0)).cards).toHaveLength(0);
  });

  test("includeAge0 config spawns Age 0 deck at setup; F110 introduces Age 0 dynamically; Age 0 achievements count & eliminate", () => {
    const rsInc = loadRuleset([basePlugin(), figuresPlugin()], {
      match: { config: { figures: { includeAge0: true } } },
    });
    const { match: mInc } = startMatch(rsInc, { matchId: "age0-on", seats: ["alice", "bob"], seed: 2 });
    expect(mInc.committed.store.age0Introduced).toBe(true);
    expect(ensurePile(mInc.committed as KernelState, FZ.deck(0)).cards).toHaveLength(15);

    // Verify Age 0 achievement counts in achievementCount and is junked on elimination.
    const state = cloneState(mInc);
    setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    clearSeat(state, "alice");
    clearSeat(state, "bob");
    place(state, "Z001", Z.achievements("alice", 0));
    // Place 6 more standard achievements (total 7 = target -> victory check!)
    for (let a = 1; a <= 6; a++) place(state, `B00${a}`, Z.achievements("alice", a));
    const { res } = resolveAll(rsInc, { committed: state, open: null }, { type: "draw", seat: "alice" });
    expect(res.outcome.status).toBe("committed");
    expect(res.match.committed.status.finished).toBe(true);
    expect(res.match.committed.status.winners).toEqual(["alice"]);

    // Verify F110 dynamically junks non-deck/non-achievement cards, introduces Age 0, and draws a 0.
    const rsDef = loadRuleset([basePlugin(), figuresPlugin()]);
    const { state: st2 } = newPlaying(rsDef, ["alice", "bob"], 3);
    place(st2, "F110", Z.hand("alice"));
    place(st2, "B001", Z.board("bob", "red"));
    place(st2, "B002", Z.score("bob"));
    place(st2, "B003", Z.achievements("bob", 1));
    const { res: r110 } = resolveAll(rsDef, { committed: st2, open: null }, { type: "meld", seat: "alice", card: "F110" });
    expect(r110.outcome.status).toBe("committed");
    const after110 = r110.match.committed as KernelState;
    expect(after110.store.age0Introduced).toBe(true);
    expect(ensurePile(after110, Z.board("bob", "red")).cards).toHaveLength(0);
    expect(ensurePile(after110, Z.score("bob")).cards).toHaveLength(0);
    expect(ensurePile(after110, Z.achievements("bob", 1)).cards).toEqual(["B003"]);
    expect(ensurePile(after110, Z.hand("alice")).cards.some((id) => id.startsWith("Z"))).toBe(true);
    expect(ensurePile(after110, FZ.deck(0)).cards).toHaveLength(14);
  });
});

// ---------------------------------------------------------------------------
// 2. Decrees (eligibility, all 5 effects, steal/re-issue, F018, F107, elimination)
// ---------------------------------------------------------------------------

describe("Phase B5 — Decrees", () => {
  const rs = loadRuleset([basePlugin(), figuresPlugin()]);

  test("standard 3-distinct-age + matching color eligibility, karma eligibility (2-fig & F045), and claim/steal/re-issue", () => {
    const { state } = newPlaying(rs, ["alice", "bob"], 10);
    // Standard eligibility: F001 (age 1 red), F017 (age 2 red), F026 (age 3 red) -> War eligible, Trade NOT eligible.
    place(state, "F001", Z.hand("alice"));
    place(state, "F017", Z.hand("alice"));
    place(state, "F026", Z.hand("alice"));
    place(state, "B001", Z.board("bob", "red")); // value 1
    place(state, "B016", Z.board("bob", "blue")); // value 2

    const legal = matchLegal(rs, { committed: state, open: null }, "alice") as Action[];
    expect(legal.some((a) => a.type === "decree" && a.decreeId === "figures-war")).toBe(true);
    expect(legal.some((a) => a.type === "decree" && a.decreeId === "figures-trade")).toBe(false);
    expect(validateAction(rs, { committed: state, open: null }, { type: "decree", seat: "alice", decreeId: "figures-war" }).ok).toBe(true);
    expect(validateAction(rs, { committed: state, open: null }, { type: "decree", seat: "alice", decreeId: "figures-trade" }).ok).toBe(false);

    // Issue War decree choosing value "1": junks hand, returns Bob's B001 (value 1), claims figures-war.
    const { res: rWar } = resolveAll(
      rs,
      { committed: state, open: null },
      { type: "decree", seat: "alice", decreeId: "figures-war" },
      (p) => (p.prompt === "figures.decree_war_value" ? ["1"] : [p.options[0]!.id]),
    );
    expect(rWar.outcome.status).toBe("committed");
    const stAfterWar = rWar.match.committed as KernelState;
    expect(ensurePile(stAfterWar, Z.hand("alice")).cards).toHaveLength(0);
    expect(ensurePile(stAfterWar, Z.board("bob", "red")).cards).toHaveLength(0);
    expect(ensurePile(stAfterWar, Z.board("bob", "blue")).cards).toEqual(["B016"]);
    expect((stAfterWar.store.decrees as Record<string, Seat | null>)["figures-war"]).toBe("alice");

    // Opponent (Bob) issuing War via F003 (2-fig karma) returns War to supply WITHOUT resolving effect.
    setTurn(stAfterWar, { active: 1, actionsRemaining: 2 });
    place(stAfterWar, "F003", Z.board("bob", "red"));
    place(stAfterWar, "F005", Z.hand("bob"));
    place(stAfterWar, "F007", Z.hand("bob"));
    place(stAfterWar, "B002", Z.board("alice", "red"));
    const { res: rSteal, prompts: stealPrompts } = resolveAll(
      rs,
      { committed: stAfterWar, open: null },
      { type: "decree", seat: "bob", decreeId: "figures-war" },
    );
    expect(rSteal.outcome.status).toBe("committed");
    expect(stealPrompts).not.toContain("figures.decree_war_value");
    expect((rSteal.match.committed.store.decrees as Record<string, Seat | null>)["figures-war"]).toBeNull();
    expect(ensurePile(rSteal.match.committed as KernelState, Z.board("alice", "red")).cards).toEqual(["B002"]);

    // F045 grants 1-figure Rivalry and 3-figure Any decree eligibility.
    const { state: st45 } = newPlaying(rs, ["alice", "bob"], 11);
    place(st45, "F045", Z.board("alice", "purple"));
    place(st45, "F001", Z.hand("alice")); // 1 figure -> Rivalry ok, Trade not ok
    expect(validateAction(rs, { committed: st45, open: null }, { type: "decree", seat: "alice", decreeId: "figures-rivalry" }).ok).toBe(true);
    expect(validateAction(rs, { committed: st45, open: null }, { type: "decree", seat: "alice", decreeId: "figures-trade" }).ok).toBe(false);
    place(st45, "F002", Z.hand("alice"));
    place(st45, "F003", Z.hand("alice")); // 3 figures -> Any decree ok!
    expect(validateAction(rs, { committed: st45, open: null }, { type: "decree", seat: "alice", decreeId: "figures-trade" }).ok).toBe(true);
  });

  test("Expansion, Trade, Rivalry (blind score return + top figures), Advancement, F018, F107 free decree & elimination cleanup", () => {
    // Expansion (splay up) + F018 (junks opp hands)
    const { state: stExp } = newPlaying(rs, ["alice", "bob"], 12);
    place(stExp, "F018", Z.board("alice", "yellow"));
    place(stExp, "B001", Z.board("alice", "red"));
    place(stExp, "B002", Z.board("alice", "red"));
    place(stExp, "F001", Z.hand("alice"));
    place(stExp, "F005", Z.hand("alice"));
    place(stExp, "B003", Z.hand("bob"));
    const { res: rExp } = resolveAll(rs, { committed: stExp, open: null }, { type: "decree", seat: "alice", decreeId: "figures-expansion" });
    expect(rExp.outcome.status).toBe("committed");
    expect(ensurePile(rExp.match.committed as KernelState, Z.board("alice", "red")).attrs.splay).toBe("up");
    expect(ensurePile(rExp.match.committed as KernelState, Z.hand("bob")).cards).toHaveLength(0);

    // Trade (draw 3 at highestTop) + Advancement (draw 1 at highestTop + 2)
    const { state: stTr } = newPlaying(rs, ["alice", "bob"], 13);
    place(stTr, "F008", Z.board("alice", "green")); // age 1
    place(stTr, "B026", Z.board("alice", "red")); // age 3 -> highestTop = 3
    place(stTr, "F001", Z.hand("alice"));
    place(stTr, "F005", Z.hand("alice"));
    const { res: rTr } = resolveAll(rs, { committed: stTr, open: null }, { type: "decree", seat: "alice", decreeId: "figures-trade" });
    expect(ensurePile(rTr.match.committed as KernelState, Z.hand("alice")).cards).toHaveLength(3);

    const { state: stAdv } = newPlaying(rs, ["alice", "bob"], 14);
    place(stAdv, "F012", Z.board("alice", "blue")); // age 1
    place(stAdv, "B026", Z.board("alice", "red")); // age 3 -> highestTop + 2 = 5
    place(stAdv, "F001", Z.hand("alice"));
    place(stAdv, "F005", Z.hand("alice"));
    const { res: rAdv } = resolveAll(rs, { committed: stAdv, open: null }, { type: "decree", seat: "alice", decreeId: "figures-advancement" });
    const drawnAdv = ensurePile(rAdv.match.committed as KernelState, Z.hand("alice")).cards;
    expect(drawnAdv).toHaveLength(1);
    expect((rs.cards.get(drawnAdv[0]!) as unknown as { age: number }).age).toBe(5);

    // Rivalry (blind score selection by index/age + returns top figures)
    const { state: stRiv } = newPlaying(rs, ["alice", "bob"], 15);
    place(stRiv, "F045", Z.board("alice", "purple"));
    place(stRiv, "F001", Z.hand("alice"));
    place(stRiv, "B001", Z.score("bob"));
    place(stRiv, "B002", Z.score("bob"));
    place(stRiv, "B003", Z.score("bob"));
    place(stRiv, "B004", Z.score("bob"));
    place(stRiv, "F010", Z.board("bob", "blue"));
    let rivalryOptionIds: string[] = [];
    const { res: rRiv } = resolveAll(
      rs,
      { committed: stRiv, open: null },
      { type: "decree", seat: "alice", decreeId: "figures-rivalry" },
      (p) => {
        if (p.prompt === "figures.decree_rivalry_score") {
          rivalryOptionIds = p.options.map((o) => o.id);
          return p.options.slice(0, p.min).map((o) => o.id);
        }
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(rRiv.outcome.status).toBe("committed");
    // Rivalry prompt options must contain ONLY index + age, NEVER card IDs!
    expect(rivalryOptionIds.length).toBe(4);
    for (const id of rivalryOptionIds) expect(id).toMatch(/^\d+:age_\d+$/);
    expect(ensurePile(rRiv.match.committed as KernelState, Z.score("bob")).cards).toHaveLength(1);
    expect(ensurePile(rRiv.match.committed as KernelState, Z.board("bob", "blue")).cards).toHaveLength(0);

    // F107 issues Decree with junkHand: false (keeps remaining hand cards!)
    const { state: st107 } = newPlaying(rs, ["alice", "bob"], 16);
    place(st107, "F107", Z.board("alice", "red"));
    place(st107, "B022", Z.board("alice", "blue")); // Calendar (leaf featured)
    place(st107, "B004", Z.hand("alice")); // Agriculture (yellow, has leaf -> Expansion!)
    place(st107, "B001", Z.hand("alice")); // Kept in hand!
    const { res: r107 } = resolveAll(
      rs,
      { committed: st107, open: null },
      { type: "dogma", seat: "alice", color: "blue" },
      (p) => (p.prompt === "F107.return_hand" ? ["B004"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r107.outcome.status).toBe("committed");
    const stAfter107 = r107.match.committed as KernelState;
    expect((stAfter107.store.decrees as Record<string, Seat | null>)["figures-expansion"]).toBe("alice");
    expect(ensurePile(stAfter107, Z.hand("alice")).cards).toContain("B001");

    // Elimination returns held Decrees to supply (null) in 3p game.
    const { state: stElim } = newPlaying(rs, ["alice", "bob", "carol"], 17);
    (stElim.store.decrees as Record<string, Seat | null>)["figures-war"] = "alice";
    place(stElim, "F095", Z.board("bob", "purple")); // drawing/moving <4 eliminates actor!
    place(stElim, "B001", Z.hand("alice"));
    const { res: rElim } = resolveAll(rs, { committed: stElim, open: null }, { type: "meld", seat: "alice", card: "B001" });
    expect(rElim.outcome.status).toBe("committed");
    expect(rElim.match.committed.store.eliminated as Seat[]).toContain("alice");
    expect((rElim.match.committed.store.decrees as Record<string, Seat | null>)["figures-war"]).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 3. Auspice, cross-board dogma, Fading, and Figure draw triggers
// ---------------------------------------------------------------------------

describe("Phase B5 — Auspice, cross-board dogma, Fading, and Figure draw triggers", () => {
  test("Auspice replace_with_person vs add_person, cross-board dogma (F020/F101), and Endorse+Auspice exclusivity", () => {
    // 1. Auspice replace_with_person: Alice has Writing B012 (bulb feat, 2 bulbs) + F001 (1 person); Bob has B023 Mathematics (3 bulbs, 0 persons).
    // Normal dogma -> Bob shares; Auspice dogma -> Alice has 1 person > Bob 0 persons -> Bob does NOT share!
    const rs = loadRuleset([basePlugin(), figuresPlugin()]);
    const { state } = newPlaying(rs, ["alice", "bob"], 20);
    place(state, "B012", Z.board("alice", "blue")); // Writing (bulb featured, 2 bulbs, draw 2)
    place(state, "F001", Z.board("alice", "red")); // has 1 person icon
    place(state, "B023", Z.board("bob", "blue")); // 2 bulbs
    place(state, "B025", Z.board("bob", "purple")); // Philosophy (3 bulbs -> 5 bulbs total, 0 persons)

    const legal = matchLegal(rs, { committed: state, open: null }, "alice") as Action[];
    expect(legal.some((a) => a.type === "dogma" && a.color === "blue" && a.auspice === true)).toBe(true);
    expect(validateAction(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue", auspice: true }).ok).toBe(true);

    const { res: rAusp } = resolveAll(
      rs,
      { committed: state, open: null },
      { type: "dogma", seat: "alice", color: "blue", auspice: true },
    );
    expect(rAusp.outcome.status).toBe("committed");
    expect(ensurePile(rAusp.match.committed as KernelState, Z.hand("bob")).cards).toHaveLength(0);
    expect(ensurePile(rAusp.match.committed as KernelState, Z.hand("alice")).cards).toHaveLength(1);

    // 2. add_person mode: Alice (2 bulbs + 1 person = 3) vs Bob (3 bulbs + 0 person = 3) -> Bob SHARES!
    const rsAdd = loadRuleset([basePlugin(), figuresPlugin()], {
      match: { config: { figures: { auspice: { mode: "add_person" } } } },
    });
    const { res: rAdd } = resolveAll(
      rsAdd,
      { committed: state, open: null },
      { type: "dogma", seat: "alice", color: "blue", auspice: true },
    );
    expect(rAdd.outcome.status).toBe("committed");
    expect(ensurePile(rAdd.match.committed as KernelState, Z.hand("bob")).cards.length).toBeGreaterThan(0);

    // 3. Cross-board dogma: F020 allows blue only; F101 allows any color (and splays up).
    const { state: stCross } = newPlaying(rs, ["alice", "bob"], 21);
    place(stCross, "F020", Z.board("alice", "green"));
    place(stCross, "B011", Z.board("bob", "blue"));
    place(stCross, "B001", Z.board("bob", "red"));
    expect(validateAction(rs, { committed: stCross, open: null }, { type: "dogma", seat: "alice", color: "blue", boardOwner: "bob" }).ok).toBe(true);
    expect(validateAction(rs, { committed: stCross, open: null }, { type: "dogma", seat: "alice", color: "red", boardOwner: "bob" }).ok).toBe(false);

    place(stCross, "F101", Z.board("alice", "green"));
    place(stCross, "B002", Z.board("alice", "red"));
    place(stCross, "B003", Z.board("alice", "red"));
    expect(validateAction(rs, { committed: stCross, open: null }, { type: "dogma", seat: "alice", color: "red", boardOwner: "bob" }).ok).toBe(true);

    // 4. Endorse + Auspice exclusivity: without figures loaded -> AUSPICE_NOT_AVAILABLE; with exclusive:true -> EXCLUSIVE_DOGMA_MODIFIERS; with exclusive:false -> allowed!
    const rsCitiesOnly = loadRuleset([basePlugin(), citiesPlugin()]);
    const { state: stC } = newPlaying(rsCitiesOnly, ["alice", "bob"], 22);
    const bulbCity = [...rsCitiesOnly.cards.values()].find(
      (c) => c.set === "cities" && c.color !== "blue" && Object.values(c.slots as Record<string, string | null>).includes("bulb"),
    ) as { id: string; color: string };
    place(stC, "B011", Z.board("alice", "blue"));
    place(stC, bulbCity.id, Z.board("alice", bulbCity.color));
    place(stC, "B001", Z.hand("alice"));
    const vNoFig = validateAction(rsCitiesOnly, { committed: stC, open: null }, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      endorseCityColor: bulbCity.color,
      endorseJunkCard: "B001",
      auspice: true,
    });
    expect(vNoFig.ok).toBe(false);
    if (!vNoFig.ok) expect(vNoFig.error.code).toBe("AUSPICE_NOT_AVAILABLE");

    const rsExcl = loadRuleset([basePlugin(), citiesPlugin(), figuresPlugin()], { preset: OFFICIAL_PRESET });
    const { state: stEx } = newPlaying(rsExcl, ["alice", "bob"], 23);
    place(stEx, "B011", Z.board("alice", "blue"));
    place(stEx, bulbCity.id, Z.board("alice", bulbCity.color));
    place(stEx, "F001", Z.board("alice", "purple")); // wrong color just for test? Use F003 (red) or pick non-conflicting figure!
    const figOtherColor = [...rsExcl.cards.values()].find(
      (c) => c.set === "figures" && (c.age as number) >= 1 && c.color !== "blue" && c.color !== bulbCity.color,
    ) as { id: string; color: string };
    place(stEx, figOtherColor.id, Z.board("alice", figOtherColor.color));
    place(stEx, "B001", Z.hand("alice"));
    const vExcl = validateAction(rsExcl, { committed: stEx, open: null }, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      endorseCityColor: bulbCity.color,
      endorseJunkCard: "B001",
      auspice: true,
    });
    expect(vExcl.ok).toBe(false);
    if (!vExcl.ok) expect(vExcl.error.code).toBe("EXCLUSIVE_DOGMA_MODIFIERS");

    // Partial endorseJunkCard-only input with auspice:true is also rejected by cities (never bypassed by figures)!
    const vPartial = validateAction(rsExcl, { committed: stEx, open: null }, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      endorseJunkCard: "B001",
      auspice: true,
    });
    expect(vPartial.ok).toBe(false);

    const rsNonExcl = loadRuleset([basePlugin(), citiesPlugin(), figuresPlugin()], {
      preset: OFFICIAL_PRESET,
      match: { config: { figures: { dogma: { modifiers: { exclusive: false } } } } },
    });
    const vAllowed = validateAction(rsNonExcl, { committed: stEx, open: null }, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      endorseCityColor: bulbCity.color,
      endorseJunkCard: "B001",
      auspice: true,
    });
    expect(vAllowed.ok).toBe(true);
    const nonExclLegal = matchLegal(rsNonExcl, { committed: stEx, open: null }, "alice") as Action[];
    expect(
      nonExclLegal.some(
        (a) => a.type === "dogma" && a.color === "blue" && a.endorseCityColor === bulbCity.color && a.auspice === true,
      ),
    ).toBe(true);
  });

  test("Fading runs after every action (incl. free showcase without expiring F074), and F085 prevents fading", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin(), figuresPlugin()], { preset: OFFICIAL_PRESET });
    const { state } = newPlaying(rs, ["alice", "bob"], 24);
    place(state, "F074", Z.board("alice", "purple"));
    place(state, "F001", Z.board("alice", "red")); // 2 top figures -> must fade after showcase!
    place(state, "A001", AZ.display("alice")); // pending free showcase!
    place(state, "B001", Z.hand("bob")); // Bob's hand visible via F074

    // Showcase (dogma: false) triggers Fading; Alice chooses F001 to fade, keeping F074!
    const { res, prompts } = resolveAll(
      rs,
      { committed: state, open: null },
      { type: "showcase", seat: "alice", dogma: false },
      (p) => (p.prompt === "figures.fade_pick" ? ["F001"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(res.outcome.status).toBe("committed");
    expect(prompts).toContain("figures.fade_pick");
    const after = res.match.committed as KernelState;
    expect(ensurePile(after, Z.score("alice")).cards).toContain("F001");
    expect(after.store.actionsCompletedThisTurn).toBe(0); // Free showcase did NOT consume Action 1!
    // F074 is STILL active so Alice still sees Bob's hand!
    const aliceView = matchView(rs, res.match, "alice");
    const bobHandInAliceView = aliceView.piles.find((p) => p.zone === "hand" && p.seat === "bob");
    expect(bobHandInAliceView?.cards).toEqual(["B001"]);

    // F085 prevents fading even with 2+ top figures.
    const { state: st85 } = newPlaying(rs, ["alice", "bob"], 25);
    place(st85, "F085", Z.board("alice", "purple"));
    place(st85, "F001", Z.board("alice", "red"));
    place(st85, "F008", Z.board("alice", "green"));
    const { res: r85, prompts: p85 } = resolveAll(rs, { committed: st85, open: null }, { type: "draw", seat: "alice" });
    expect(r85.outcome.status).toBe("committed");
    expect(p85).not.toContain("figures.fade_pick");
    expect(ensurePile(r85.match.committed as KernelState, Z.board("alice", "red")).cards).toEqual(["F001"]);
  });

  test("Share-bonus draws a Figure, and opponent standard achievement draw fires across pool, Safe, and board-color before advanceTurn", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), figuresPlugin()], { preset: OFFICIAL_PRESET });

    // 1. Share bonus draws a Figure!
    const { state: stShare } = newPlaying(rs, ["alice", "bob"], 26);
    place(stShare, "B012", Z.board("alice", "blue")); // Writing (bulb feat, draw 2)
    place(stShare, "B011", Z.board("bob", "blue")); // Tools (3 bulbs -> shares!)
    const { res: rShare } = resolveAll(rs, { committed: stShare, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(rShare.outcome.status).toBe("committed");
    const aliceHand = ensurePile(rShare.match.committed as KernelState, Z.hand("alice")).cards;
    // 1 drawn age-2 card + 1 share-bonus Figure!
    expect(aliceHand.some((id) => id.startsWith("F"))).toBe(true);

    // 2. Base pool achieve -> Bob draws a Figure!
    const { state: stPool } = newPlaying(rs, ["alice", "bob"], 27);
    place(stPool, "B001", Z.board("alice", "red"));
    place(stPool, "B050", Z.score("alice")); // 5 points
    const { res: rPool } = resolveAll(rs, { committed: stPool, open: null }, { type: "achieve", seat: "alice", age: 1 });
    expect(rPool.outcome.status).toBe("committed");
    expect(ensurePile(rPool.match.committed as KernelState, Z.hand("bob")).cards.some((id) => id.startsWith("F"))).toBe(true);

    // 3. Unseen Safe achieve -> Bob draws a Figure!
    const { state: stSafe } = newPlaying(rs, ["alice", "bob"], 28);
    place(stSafe, "B001", Z.board("alice", "red"));
    place(stSafe, "B050", Z.score("alice"));
    place(stSafe, "B002", UZ.safe("alice"));
    const { res: rSafe } = resolveAll(rs, { committed: stSafe, open: null }, { type: "achieve", seat: "alice", fromSafeIndex: 0 });
    expect(rSafe.outcome.status).toBe("committed");
    expect(ensurePile(rSafe.match.committed as KernelState, Z.hand("bob")).cards.some((id) => id.startsWith("F"))).toBe(true);

    // 4. Figures board-color achieve (F019) -> Bob draws a Figure!
    const { state: stBoard } = newPlaying(rs, ["alice", "bob"], 29);
    place(stBoard, "F019", Z.board("alice", "yellow"));
    place(stBoard, "B001", Z.board("alice", "red"));
    place(stBoard, "B050", Z.score("alice"));
    const { res: rBoard } = resolveAll(rs, { committed: stBoard, open: null }, { type: "achieve", seat: "alice", fromBoardColor: "red" });
    expect(rBoard.outcome.status).toBe("committed");
    expect(ensurePile(rBoard.match.committed as KernelState, Z.hand("bob")).cards.some((id) => id.startsWith("F"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. Karma engine invariants (non-recursion, bookkeeping, competing karmas)
// ---------------------------------------------------------------------------

describe("Phase B5 — Karma engine invariants", () => {
  const rs = loadRuleset([basePlugin(), figuresPlugin()]);

  test("karmaGuard prevents recursion (F006 + F047 + F073), and F069 / declined F048 / no-op F030 cause zero spurious share bonus", () => {
    // 1. Non-recursion: F006 (meld -> draw/tuck 2 -> return if no castle) + F047 (return -> score) + F073 (return <8 -> draw 8)
    const { state: stRec } = newPlaying(rs, ["alice", "bob"], 30);
    place(stRec, "F006", Z.board("alice", "yellow"));
    place(stRec, "F047", Z.board("alice", "red"));
    place(stRec, "F073", Z.board("bob", "blue"));
    place(stRec, "B001", Z.hand("alice"));
    const { res: rRec } = resolveAll(rs, { committed: stRec, open: null }, { type: "meld", seat: "alice", card: "B001" });
    expect(rRec.outcome.status).toBe("committed");
    // F073 on Bob did NOT fire on the nested return inside F006!
    expect(ensurePile(rRec.match.committed as KernelState, Z.hand("bob")).cards).toHaveLength(0);

    // 2. Zero spurious share bonus when F069 cancels score-pile take, or F048 declines, or F030 no-ops!
    // B011 (Writing) has Bob share -> Bob has F048 and a 5 in hand, declines F048, wait Writing draws a 2 (mutates anyway).
    // Use B022 (Philosophy, purple, bulb feat): "You may splay any one color of your cards left. You may score a card from your hand."
    // Bob shares B022, tries to splay left (F030 intercepts -> can't splay right on 1-card pile -> no-op!) and declines score -> Alice gets NO share bonus!
    const { state: stNoop } = newPlaying(rs, ["alice", "bob"], 31);
    place(stNoop, "B022", Z.board("alice", "purple")); // Philosophy (bulb feat)
    place(stNoop, "B012", Z.board("bob", "blue")); // 3 bulbs -> Bob shares!
    place(stNoop, "B001", Z.board("bob", "red"));
    place(stNoop, "B002", Z.board("bob", "red")); // 2 red cards, unsplayed (can splay left, F030 tries splay right -> wait that WOULD mutate!)
    // Instead test F069 pure-cancel: B045 (Anatomy? No, use B032 Translation or B028 Engineering? Even simpler: B002 Archery / B014 Mysticism / B031 Optics?):
    // B010 (Sailing? No) -> Use B005 (Domestication) or B022 where Bob has F069 + score card, and uses B026/B034/etc.
    // Let's test B019 (Fermenting? No) -> B044 (Reformation) -> Let's test B052 (Statistics, yellow, leaf): demand draw highest score card!
    // Even cleaner: B048 (Banking) or B020 (Mapmaking?): B034 (Compass) transfers, B040 (Reformation)...
    // Simplest sharer no-op with F030: Bob has F030 (green) + 2-card red pile ALREADY splayed right!
    // When Bob shares B022 (Philosophy) and picks red to splay left: F030 intercepts splay(left) -> splay(right) returns false (already right!) -> ZERO real mutation -> ZERO share bonus!
    place(stNoop, "F030", Z.board("bob", "green"));
    setSplay(stNoop, "bob", "red", "right");
    const { res: rNoop } = resolveAll(
      rs,
      { committed: stNoop, open: null },
      { type: "dogma", seat: "alice", color: "purple" },
      (p) => {
        if (p.seat === "bob" && p.prompt.includes("splay")) return ["red"];
        return []; // decline optional score / Alice declines all
      },
    );
    expect(rNoop.outcome.status).toBe("committed");
    // Alice MUST NOT receive a share-bonus draw because F030's splay(right) was a no-op and karmaGuard.writes was excluded!
    expect(ensurePile(rNoop.match.committed as KernelState, Z.hand("alice")).cards).toHaveLength(0);

    // Also verify F069 pure-cancel on score pile causes zero mutation!
    const { state: st69 } = newPlaying(rs, ["alice", "bob"], 32);
    place(st69, "F069", Z.board("bob", "yellow"));
    place(st69, "B001", Z.score("bob"));
    // B036 (Medicine? No, B052 Statistics is yellow crown): let's use B013 (Monotheism) or B046 (Anatomy) — B046 (Anatomy, yellow, leaf): demand return card from score pile!
    // Or non-demand sharing: B021 (Mathematics? No, B038 Education, purple, bulb: "You may return the highest card from your score pile. If you do, draw...")
    place(st69, "B038", Z.board("alice", "purple")); // Education (bulb featured)
    place(st69, "B012", Z.board("bob", "blue")); // 3 bulbs -> shares!
    const { res: r69 } = resolveAll(
      rs,
      { committed: st69, open: null },
      { type: "dogma", seat: "alice", color: "purple" },
      (p) => {
        if (p.seat === "bob" && p.options.some((o) => o.id === "yes")) return ["yes"];
        if (p.seat === "bob") return p.options.slice(0, p.min).map((o) => o.id);
        return p.options.some((o) => o.id === "no") ? ["no"] : [];
      },
    );
    expect(r69.outcome.status).toBe("committed");
    expect(ensurePile(r69.match.committed as KernelState, Z.score("bob")).cards).toEqual(["B001"]);
    expect(ensurePile(r69.match.committed as KernelState, Z.hand("alice")).cards).toHaveLength(0);
  });

  test("competing karmas prompt active player with key-shaped option IDs (figures.competing_would_karma)", () => {
    const { state } = newPlaying(rs, ["alice", "bob"], 33);
    // Both F006 (on Alice: meld -> draw/tuck 2) and F064 (on Bob: any meld -> bounce top) trigger on Alice melding!
    place(state, "F006", Z.board("alice", "yellow"));
    place(state, "F064", Z.board("bob", "purple"));
    place(state, "B001", Z.board("alice", "red"));
    place(state, "B002", Z.hand("alice"));
    let competingOptions: string[] = [];
    const { res, prompts } = resolveAll(
      rs,
      { committed: state, open: null },
      { type: "meld", seat: "alice", card: "B002" },
      (p) => {
        if (p.prompt === "figures.competing_would_karma") {
          competingOptions = p.options.map((o) => o.id);
          return [p.options[0]!.id];
        }
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(res.outcome.status).toBe("committed");
    expect(prompts).toContain("figures.competing_would_karma");
    expect(competingOptions).toContain("F006.1.alice");
    expect(competingOptions).toContain("F064.1.bob");
  });
});

// ---------------------------------------------------------------------------
// 5. Targeted behavioral tests for complex Figures & all 15 Age 0 cards
// ---------------------------------------------------------------------------

describe("Phase B5 — Targeted complex Figures & Age 0 cards", () => {
  test("F001 counter-demand, F004 meld selfExecute + 6th score, F009 sharing (+ Echo), F010 achieveMaxAge, F013 superExecute", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin(), figuresPlugin()], { preset: OFFICIAL_PRESET });

    // F001 counter-demand: Alice dogmas B001 (Archery, castle demand: draw 1, transfer highest hand card).
    // Bob has F001 + B105 in hand -> first Alice runs Archery's demand against Bob (transfers B100 to Bob),
    // then Bob runs Archery's demand against Alice (transfers B105 to Alice), leaving B100 in Bob's hand!
    const { state: st1 } = newPlaying(rs, ["alice", "bob"], 40);
    place(st1, "B001", Z.board("alice", "red")); // Archery (3 castles)
    place(st1, "B100", Z.hand("alice")); // age 10
    place(st1, "F001", Z.board("bob", "red")); // 0 castles -> demanded, triggers counter-demand!
    place(st1, "B105", Z.hand("bob")); // age 10 -> higher/distinct so Bob keeps B100 when returning B105!
    const { res: r1 } = resolveAll(
      rs,
      { committed: st1, open: null },
      { type: "dogma", seat: "alice", color: "red" },
      (p) => (p.options.some((o) => o.id === "B105") ? ["B105"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r1.outcome.status).toBe("committed");
    expect(ensurePile(r1.match.committed as KernelState, Z.hand("bob")).cards).toContain("B100");
    expect(ensurePile(r1.match.committed as KernelState, Z.hand("alice")).cards).toContain("B105");

    // F004: meld non-figure -> self-executes instead (stays in hand); 6th score draws & achieves 1!
    const { state: st4 } = newPlaying(rs, ["alice", "bob"], 41);
    place(st4, "F004", Z.board("alice", "yellow"));
    place(st4, "B012", Z.hand("alice")); // Writing: draw 2
    const { res: r4 } = resolveAll(rs, { committed: st4, open: null }, { type: "meld", seat: "alice", card: "B012" });
    expect(r4.outcome.status).toBe("committed");
    const after4 = r4.match.committed as KernelState;
    expect(ensurePile(after4, Z.board("alice", "blue")).cards).toHaveLength(0); // NOT melded!
    expect(ensurePile(after4, Z.hand("alice")).cards).toContain("B012"); // still in hand!
    expect(ensurePile(after4, Z.hand("alice")).cards).toHaveLength(2); // drew a 2 via self-execute!

    // F009: Bob ineligible to share (0 bulbs vs Alice 3 bulbs) -> forces sharing on BOTH dogma AND Echo effect, junks age 1 ach!
    const { state: st9 } = newPlaying(rs, ["alice", "bob"], 42);
    place(st9, "E002", Z.board("alice", "blue")); // Echo card with bulb featured (or B011 + covered echo)
    place(st9, "B012", Z.board("alice", "purple")); // Wait B012 is blue; place E004 or check an Echo card
    const echoBulb = [...rs.cards.values()].find(
      (c) => c.set === "echoes" && c.featuredIcon === "bulb" && (c.effects as Array<{ kind: string }>).some((e) => e.kind === "echo"),
    ) as { id: string; color: string };
    clearSeat(st9, "alice");
    place(st9, echoBulb.id, Z.board("alice", echoBulb.color));
    place(st9, "B012", Z.board("alice", echoBulb.color === "blue" ? "red" : "blue")); // lots of bulbs on Alice
    place(st9, "F009", Z.board("bob", "green")); // 0 bulbs -> normally ineligible!
    const pool1Before = ensurePile(st9, Z.pool(1)).cards.length;
    const { res: r9 } = resolveAll(rs, { committed: st9, open: null }, { type: "dogma", seat: "alice", color: echoBulb.color });
    expect(r9.outcome.status).toBe("committed");
    expect(ensurePile(r9.match.committed as KernelState, Z.pool(1)).cards.length).toBe(pool1Before - 1);

    // F010: unsplayed colors increase achieveMaxAge (age 1 top + 2 unsplayed colors -> can achieve age 3!).
    const { state: st10 } = newPlaying(rs, ["alice", "bob"], 43);
    place(st10, "F010", Z.board("alice", "blue")); // age 1 unsplayed
    place(st10, "B001", Z.board("alice", "red")); // age 1 unsplayed -> maxAge = 1 + 2 = 3!
    place(st10, "B100", Z.score("alice")); // 10
    place(st10, "B090", Z.score("alice")); // 9 -> 19 >= 15
    expect(validateAction(rs, { committed: st10, open: null }, { type: "achieve", seat: "alice", age: 3 }).ok).toBe(true);
    expect(validateAction(rs, { committed: st10, open: null }, { type: "achieve", seat: "alice", age: 4 }).ok).toBe(false);

    // F013: 2nd action dogma -> scores hand card and super-executes it.
    const { state: st13 } = newPlaying(rs, ["alice", "bob"], 44);
    place(st13, "F013", Z.board("alice", "purple"));
    place(st13, "B001", Z.board("alice", "red"));
    place(st13, "B012", Z.hand("alice")); // Writing: draw 2
    st13.store.actionsStartedThisTurn = 1;
    st13.store.actionsCompletedThisTurn = 1; // Action 1 done; next action is Action 2!
    const { res: r13 } = resolveAll(rs, { committed: st13, open: null }, { type: "dogma", seat: "alice", color: "red" });
    expect(r13.outcome.status).toBe("committed");
    const after13 = r13.match.committed as KernelState;
    expect(ensurePile(after13, Z.score("alice")).cards).toContain("B012");
    expect(ensurePile(after13, Z.hand("alice")).cards).toHaveLength(1); // drew a 2 via superExecute!
  });

  test("F022 & F043 valueDelta, F034 dual-eligible score achieve, F039 hand-as-score, F048 discount, F050 1st/5th hand, F054 5th visible meld, F056 4-op", () => {
    const rs = loadRuleset([basePlugin(), figuresPlugin()]);

    // F022 (+1 valueDelta per effect): The Wheel B009 (draw two 1s) draws two 2s!
    const { state: st22 } = newPlaying(rs, ["alice", "bob"], 45);
    place(st22, "F022", Z.board("alice", "blue"));
    place(st22, "B009", Z.board("alice", "green")); // The Wheel: draw two 1s -> with F022 draws two 2s!
    const { res: r22 } = resolveAll(rs, { committed: st22, open: null }, { type: "dogma", seat: "alice", color: "green" });
    expect(r22.outcome.status).toBe("committed");
    const drawn22 = ensurePile(r22.match.committed as KernelState, Z.hand("alice")).cards;
    expect(drawn22).toHaveLength(2);
    for (const id of drawn22) expect((rs.cards.get(id) as unknown as { age: number }).age).toBe(2);

    // F043 (+distinct top values > 3 across entire dogma): top values 4 (F043) and 5 (B050) -> +2 -> The Wheel draws two 3s!
    const { state: st43 } = newPlaying(rs, ["alice", "bob"], 46);
    place(st43, "F043", Z.board("alice", "blue")); // value 4
    place(st43, "B050", Z.board("alice", "red")); // value 5 -> 2 distinct >3!
    place(st43, "B009", Z.board("alice", "green")); // draws 1 + 2 = 3!
    const { res: r43 } = resolveAll(rs, { committed: st43, open: null }, { type: "dogma", seat: "alice", color: "green" });
    expect(r43.outcome.status).toBe("committed");
    const drawn43 = ensurePile(r43.match.committed as KernelState, Z.hand("alice")).cards;
    expect(drawn43).toHaveLength(2);
    for (const id of drawn43) expect((rs.cards.get(id) as unknown as { age: number }).age).toBe(3);

    // F034: dual-eligible score achieve
    const { state: st34 } = newPlaying(rs, ["alice", "bob"], 47);
    place(st34, "F034", Z.board("alice", "purple")); // age 3
    place(st34, "B016", Z.score("alice")); // age 2
    place(st34, "B100", Z.score("alice")); // age 10 -> without B016, score is 10 >= cost(1)=5 and >= cost(2)=10!
    const { res: r34 } = resolveAll(
      rs,
      { committed: st34, open: null },
      { type: "achieve", seat: "alice", age: 1 },
      (p) => (p.prompt === "F034.achieve_score" ? ["B016"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r34.outcome.status).toBe("committed");
    expect(ensurePile(r34.match.committed as KernelState, Z.achievements("alice", 2)).cards).toEqual(["B016"]);
    expect(ensurePile(r34.match.committed as KernelState, Z.achievements("alice", 1)).cards).toHaveLength(1);

    // F039 (hand counts as score) + F048 (-10 cost per matching-age card in hand)
    const { state: st39 } = newPlaying(rs, ["alice", "bob"], 48);
    place(st39, "F039", Z.board("alice", "yellow")); // age 4
    place(st39, "B050", Z.hand("alice")); // age 5 -> counts as 5 score!
    expect(validateAction(rs, { committed: st39, open: null }, { type: "achieve", seat: "alice", age: 1 }).ok).toBe(true);

    const { state: st48 } = newPlaying(rs, ["alice", "bob"], 49);
    place(st48, "F048", Z.board("alice", "yellow")); // age 5
    place(st48, "B016", Z.hand("alice")); // age 2 -> -10 discount on age 2 (cost 10 -> 0!)
    expect(validateAction(rs, { committed: st48, open: null }, { type: "achieve", seat: "alice", age: 2 }).ok).toBe(true);

    // F050 (1st card draw -> draw 6; 5th card draw -> free achievement)
    const { state: st50 } = newPlaying(rs, ["alice", "bob"], 50);
    place(st50, "F050", Z.board("alice", "green"));
    const { res: r50a } = resolveAll(rs, { committed: st50, open: null }, { type: "draw", seat: "alice" });
    expect(ensurePile(r50a.match.committed as KernelState, Z.hand("alice")).cards).toHaveLength(2); // drew 6 + normal draw!

    const { state: st50b } = newPlaying(rs, ["alice", "bob"], 51);
    place(st50b, "F050", Z.board("alice", "green"));
    place(st50b, "B001", Z.hand("alice"));
    place(st50b, "B002", Z.hand("alice"));
    place(st50b, "B003", Z.hand("alice"));
    place(st50b, "B004", Z.hand("alice")); // 4 cards -> 5th draw!
    const { res: r50b } = resolveAll(rs, { committed: st50b, open: null }, { type: "draw", seat: "alice" });
    let achCount50 = 0;
    for (let a = 1; a <= 5; a++) achCount50 += ensurePile(r50b.match.committed as KernelState, Z.achievements("alice", a)).cards.length;
    expect(achCount50).toBe(1);

    // F054: melding 5th visible card claims free achievement
    const { state: st54 } = newPlaying(rs, ["alice", "bob"], 52);
    place(st54, "F054", Z.board("alice", "purple"));
    for (const id of ["B001", "B002", "B003", "B016"]) place(st54, id, Z.board("alice", "red"));
    setSplay(st54, "alice", "red", "left");
    place(st54, "B017", Z.hand("alice")); // Road Building (red 5th visible card!)
    const { res: r54 } = resolveAll(rs, { committed: st54, open: null }, { type: "meld", seat: "alice", card: "B017" });
    expect(r54.outcome.status).toBe("committed");
    let ach54 = 0;
    for (let a = 1; a <= 11; a++) ach54 += ensurePile(r54.match.committed as KernelState, Z.achievements("alice", a)).cards.length;
    expect(ach54 + (r54.match.committed.store.specials as Record<string, string[]>).alice!.length).toBe(1);

    // F056: meld red -> tucks it and scores top 5 or 6
    const { state: st56 } = newPlaying(rs, ["alice", "bob"], 53);
    place(st56, "F056", Z.board("alice", "red"));
    const b050Color = (rs.cards.get("B050") as unknown as { color: string }).color;
    place(st56, "B050", Z.board("bob", b050Color)); // age 5 in its real color!
    place(st56, "B001", Z.hand("alice")); // red -> melded then tucked!
    const { res: r56 } = resolveAll(
      rs,
      { committed: st56, open: null },
      { type: "meld", seat: "alice", card: "B001" },
      (p) => (p.prompt === "F056.score_5_or_6" ? ["B050"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r56.outcome.status).toBe("committed");
    const after56 = r56.match.committed as KernelState;
    expect(ensurePile(after56, Z.board("alice", "red")).cards[0]).toBe("B001"); // tucked!
    expect(ensurePile(after56, Z.score("alice")).cards).toContain("B050");
  });

  test("F074 shared opponent hands (meld, implicit reveal, exchange, Endorse, 10-meld win) + STRICT expiration leak test", () => {
    const rs = loadRuleset([basePlugin(), citiesPlugin(), figuresPlugin()], { preset: OFFICIAL_PRESET });
    const { state } = newPlaying(rs, ["alice", "bob"], 60);
    place(state, "F074", Z.board("alice", "purple"));
    place(state, "B001", Z.hand("bob")); // Bob's secret card!

    // Before Action 1 completes: Alice CAN see Bob's hand, Spectator CANNOT!
    const viewBeforeAlice = matchView(rs, { committed: state, open: null }, "alice");
    const viewBeforeSpec = matchView(rs, { committed: state, open: null }, null);
    expect(viewBeforeAlice.piles.find((p) => p.zone === "hand" && p.seat === "bob")?.cards).toEqual(["B001"]);
    expect(viewBeforeSpec.piles.find((p) => p.zone === "hand" && p.seat === "bob")?.cards).toBeUndefined();

    // Alice can meld Bob's B001 directly as Action 1!
    const legal = matchLegal(rs, { committed: state, open: null }, "alice") as Action[];
    expect(legal.some((a) => a.type === "meld" && a.card === "B001")).toBe(true);
    expect(validateAction(rs, { committed: state, open: null }, { type: "meld", seat: "alice", card: "B001" }).ok).toBe(true);

    // Put another secret card B002 in Bob's hand to verify strict expiration right after Action 1!
    place(state, "B002", Z.hand("bob"));
    const { res: afterAct1 } = resolveAll(rs, { committed: state, open: null }, { type: "meld", seat: "alice", card: "B001" });
    expect(afterAct1.outcome.status).toBe("committed");
    expect(ensurePile(afterAct1.match.committed as KernelState, Z.board("alice", "red")).cards).toEqual(["B001"]);
    // STRICT EXPIRATION LEAK CHECK: after Action 1 completes (actionsCompletedThisTurn === 1), Alice MUST NOT see Bob's remaining B002!
    const viewAfterAct1 = matchView(rs, afterAct1.match, "alice");
    expect(viewAfterAct1.piles.find((p) => p.zone === "hand" && p.seat === "bob")?.cards).toBeUndefined();
    expect(validateAction(rs, afterAct1.match, { type: "meld", seat: "alice", card: "B002" }).ok).toBe(false);

    // F074 + Endorse payment using Bob's hand card!
    const { state: stEnd } = newPlaying(rs, ["alice", "bob"], 61);
    const bulbCity = [...rs.cards.values()].find(
      (c) => c.set === "cities" && c.color !== "blue" && c.color !== "purple" && Object.values(c.slots as Record<string, string | null>).includes("bulb"),
    ) as { id: string; color: string };
    place(stEnd, "F074", Z.board("alice", "purple"));
    place(stEnd, "B011", Z.board("alice", "blue"));
    place(stEnd, bulbCity.id, Z.board("alice", bulbCity.color));
    place(stEnd, "B001", Z.hand("bob")); // Bob's card paid to Endorse!
    const { res: rEnd } = resolveAll(rs, { committed: stEnd, open: null }, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      endorseCityColor: bulbCity.color,
      endorseJunkCard: "B001",
    });
    expect(rEnd.outcome.status).toBe("committed");
    expect(ensurePile(rEnd.match.committed as KernelState, Z.junk(1)).cards).toContain("B001");

    // F074 + opExchange effectiveHand: B018 Canal Building exchanges highest hand with highest score!
    const { state: stExch } = newPlaying(rs, ["alice", "bob"], 62);
    place(stExch, "F074", Z.board("alice", "purple"));
    place(stExch, "B018", Z.board("alice", "yellow")); // Canal Building (exchange highest hand with highest score)
    place(stExch, "B095", Z.hand("bob")); // age 10 in Bob's hand!
    place(stExch, "B001", Z.score("alice")); // age 1 in Alice's score!
    const { res: rExch } = resolveAll(
      rs,
      { committed: stExch, open: null },
      { type: "dogma", seat: "alice", color: "yellow" },
      (p) => (p.options.some((o) => o.id === "exchange") ? ["exchange"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(rExch.outcome.status).toBe("committed");
    expect(ensurePile(rExch.match.committed as KernelState, Z.score("alice")).cards).toContain("B095");
    expect(ensurePile(rExch.match.committed as KernelState, Z.hand("alice")).cards).toContain("B001");

    // F074 + implicit reveal (Z007/B023 Mathematics or Z005? Use B005 Domestication or B015 Mysticism?
    // B023 Mathematics: return a card from your hand -> draw & meld +1!
    // Even better: Z007 demand or B026? B009? Let's test B010 Pottery or B021 Mapmaking?
    // B025 Philosophy doesn't reveal; B004 Agriculture returns & draws; B014 Code of Laws tucks;
    // Z007 ordinal 0 reveals a hand card via implicit reveal! Test Z007 with F074!)
    const rsAge0 = loadRuleset([basePlugin(), figuresPlugin()], {
      match: { config: { figures: { includeAge0: true } } },
    });
    const { state: stRev } = newPlaying(rsAge0, ["alice", "bob"], 620);
    place(stRev, "F074", Z.board("alice", "purple"));
    place(stRev, "Z015", Z.board("alice", "blue")); // non-demand reveal score; let's use Z007 demand? Demand runs for opp (Bob) not Alice.
    // Use B027 Engineering / B015 Mysticism? No, B014 Code of Laws? Check B031 Optics? B012 Writing?
    // B031 Optics draws & melds; B046? Actually Z005 calls `c.reveal(c.me, drawn, "hand")`; B004 Agriculture doesn't reveal.
    // Let's verify F074 implicit reveal via B002 (Metalworking) or B023 (Mathematics) — let's test B023 returning Bob's hand card!
    clearSeat(stRev, "alice");
    place(stRev, "F074", Z.board("alice", "purple"));
    place(stRev, "B023", Z.board("alice", "blue")); // Mathematics: return hand card -> draw & meld +1!
    place(stRev, "B001", Z.hand("bob")); // Bob's age-1 card -> Alice returns Bob's B001 and draws & melds a 2!
    const { res: rMath } = resolveAll(
      rsAge0,
      { committed: stRev, open: null },
      { type: "dogma", seat: "alice", color: "blue" },
      (p) => (p.options.some((o) => o.id === "B001") ? ["B001"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(rMath.outcome.status).toBe("committed");
    expect(ensurePile(rMath.match.committed as KernelState, Z.hand("bob")).cards).toHaveLength(0);

    // F074 10-meld win with 5 unique top values!
    const { state: stWin } = newPlaying(rs, ["alice", "bob"], 63);
    place(stWin, "F074", Z.board("alice", "purple")); // 7
    place(stWin, "B001", Z.board("alice", "red")); // 1
    place(stWin, "B016", Z.board("alice", "blue")); // 2
    place(stWin, "B026", Z.board("alice", "green")); // 3
    place(stWin, "B036", Z.board("alice", "yellow")); // 4 -> 5 unique values!
    place(stWin, "B100", Z.hand("alice")); // age 10!
    const { res: rWin } = resolveAll(rs, { committed: stWin, open: null }, { type: "meld", seat: "alice", card: "B100" });
    expect(rWin.match.committed.status.finished).toBe(true);
    expect(rWin.match.committed.status.winners).toEqual(["alice"]);
  });

  test("F090 specialAchievementDelta, F093 junk-as-score, F095 <4 elim, F096 steal win, F098 name+shuffle, F100 sole majority, F102, F106 extraRepeats, F109, F113, F115", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), artifactsPlugin(), figuresPlugin()], {
      preset: OFFICIAL_PRESET,
    });

    // F090: claims World with 11 clocks (instead of 12)!
    const { state: st90 } = newPlaying(rs, ["alice", "bob"], 70);
    place(st90, "F090", Z.board("alice", "green"));
    // Put cards with clocks totalling 11 across Alice's board (F064 doubles bulbs -> clocks, or just stack clock cards).
    place(st90, "B091", Z.board("alice", "blue"));
    place(st90, "B092", Z.board("alice", "blue"));
    place(st90, "B093", Z.board("alice", "blue"));
    place(st90, "B094", Z.board("alice", "blue"));
    setSplay(st90, "alice", "blue", "aslant");
    // Ensure Monument requires 3 demand/compel tops instead of 4 with F090!
    clearSeat(st90, "alice");
    place(st90, "F090", Z.board("alice", "green"));
    place(st90, "B002", Z.board("alice", "red")); // demand
    place(st90, "B013", Z.board("alice", "purple")); // demand
    place(st90, "B005", Z.board("alice", "yellow")); // wait B005 no demand; use B014? No, B015 City States (purple) / B003 Oars (red) / B031?
    // Find 3 different-color demand cards from rs.cards!
    const demandByColor = new Map<string, CardId>();
    for (const c of rs.cards.values()) {
      const col = c.color as string;
      if (col === "green" || demandByColor.has(col)) continue;
      if ((c.effects as Array<{ kind: string }>).some((e) => e.kind === "demand")) {
        demandByColor.set(col, c.id as CardId);
      }
    }
    let placed = 0;
    for (const [col, id] of demandByColor) {
      if (placed >= 3) break;
      place(st90, id, Z.board("alice", col));
      placed++;
    }
    const { res: r90 } = resolveAll(rs, { committed: st90, open: null }, { type: "draw", seat: "alice" });
    expect((r90.match.committed.store.specials as Record<string, string[]>).alice).toContain("monument");

    // F093: junk valued cards count as score!
    const { state: st93 } = newPlaying(rs, ["alice", "bob"], 71);
    place(st93, "F093", Z.board("alice", "blue")); // age 9
    place(st93, "B100", Z.junk(10)); // 10 points in junk!
    expect(validateAction(rs, { committed: st93, open: null }, { type: "achieve", seat: "alice", age: 2 }).ok).toBe(true);

    // F096: steals opponent's win if F096 owner has strictly highest score after scoring all other top figures!
    const { state: st96 } = newPlaying(rs, ["alice", "bob"], 72);
    place(st96, "F096", Z.board("bob", "red"));
    place(st96, "F110", Z.board("alice", "green")); // age 11 figure -> Bob scores it for 11 points!
    place(st96, "B001", Z.board("alice", "red"));
    place(st96, "B050", Z.score("alice")); // 5 points
    // Give Alice target-1 achievements (target = 6 + 4 = 10 -> give 9) and achieve age 1 for 10th!
    const achIds = ["B002", "B003", "B004", "B005", "B006", "B007", "B008", "B009", "B010"];
    for (let i = 0; i < achIds.length; i++) place(st96, achIds[i]!, Z.achievements("alice", i + 2));
    place(st96, "B014", Z.pool(1));
    const { res: r96 } = resolveAll(rs, { committed: st96, open: null }, { type: "achieve", seat: "alice", age: 1 });
    expect(r96.outcome.status).toBe("committed");
    expect(r96.match.committed.status.finished).toBe(true);
    expect(r96.match.committed.status.winners).toEqual(["bob"]); // F096 stole Alice's win!

    // F041: dogma age 1 with World unavailable and B024 top -> wins!
    const { state: st41 } = newPlaying(rs, ["alice", "bob"], 720);
    st41.store.specialPool = (st41.store.specialPool as string[]).filter((s) => s !== "world");
    place(st41, "F041", Z.board("alice", "green"));
    place(st41, "B024", Z.board("alice", "purple")); // Monotheism
    place(st41, "B001", Z.board("alice", "red")); // age 1
    const { res: r41 } = resolveAll(rs, { committed: st41, open: null }, { type: "dogma", seat: "alice", color: "red" });
    expect(r41.match.committed.status.finished).toBe(true);
    expect(r41.match.committed.status.winners).toEqual(["alice"]);

    // F098: names ANY of all 115 figure IDs (text-free, zero deck leak), transfers if present, shuffles deck!
    const { state: st98 } = newPlaying(rs, ["alice", "bob"], 73);
    place(st98, "F098", Z.board("alice", "yellow"));
    let f098OptionsCount = 0;
    const { res: r98 } = resolveAll(
      rs,
      { committed: st98, open: null },
      { type: "draw", seat: "alice" },
      (p) => {
        if (p.prompt === "F098.name_figure") {
          f098OptionsCount = p.options.length;
          return ["F001"];
        }
        if (p.prompt === "F098.pick_deck_age") return ["1"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(r98.outcome.status).toBe("committed");
    expect(f098OptionsCount).toBe(115);
    expect(ensurePile(r98.match.committed as KernelState, Z.hand("alice")).cards).toContain("F001");

    // F100: sole majority in every icon during dogma!
    const { state: st100 } = newPlaying(rs, ["alice", "bob"], 74);
    place(st100, "B012", Z.board("alice", "blue")); // Writing (bulb feat, 2 bulbs)
    place(st100, "B009", Z.board("alice", "green")); // bottom green
    place(st100, "F100", Z.board("alice", "green")); // top green
    place(st100, "B011", Z.board("bob", "blue")); // 3 bulbs -> normally Bob shares!
    const { res: r100 } = resolveAll(
      rs,
      { committed: st100, open: null },
      { type: "dogma", seat: "alice", color: "blue" },
      (p) => (p.prompt === "F100.return_bottom_green" ? ["yes"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r100.outcome.status).toBe("committed");
    // Because Alice got sole majority via F100, Bob did NOT share Writing!
    expect(ensurePile(r100.match.committed as KernelState, Z.hand("bob")).cards).toHaveLength(0);

    // F102: opp no-share self-executes dogma card!
    const { state: st102 } = newPlaying(rs, ["alice", "bob"], 75);
    place(st102, "B012", Z.board("alice", "blue")); // Writing (bulb feat, draw 2)
    place(st102, "F102", Z.board("bob", "blue")); // 0 bulbs -> doesn't share -> afterDogma self-executes Writing!
    const { res: r102 } = resolveAll(rs, { committed: st102, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(r102.outcome.status).toBe("committed");
    expect(ensurePile(r102.match.committed as KernelState, Z.hand("bob")).cards).toHaveLength(1);

    // F106: extra repeats spliced on queue (+ draw 11) — return 2 cards -> Writing executes 1 + 2 = 3 times!
    const { state: st106 } = newPlaying(rs, ["alice", "bob"], 76);
    place(st106, "F106", Z.board("alice", "red"));
    place(st106, "B012", Z.board("alice", "blue")); // Writing: draw 2
    place(st106, "B001", Z.hand("alice"));
    place(st106, "B002", Z.hand("alice"));
    const { res: r106 } = resolveAll(
      rs,
      { committed: st106, open: null },
      { type: "dogma", seat: "alice", color: "blue" },
      (p) => (p.prompt === "F106.return_hand" ? ["B001", "B002"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r106.outcome.status).toBe("committed");
    // Hand has 1 age-11 card (from F106) + 3 age-2 cards (1 + 2 repeats of Writing) = 4 cards!
    expect(ensurePile(r106.match.committed as KernelState, Z.hand("alice")).cards).toHaveLength(4);

    // F109: opp dogma replaced by draw/reveal/return + superExecute top of revealed color!
    const { state: st109 } = newPlaying(rs, ["alice", "bob"], 77);
    place(st109, "F109", Z.board("bob", "yellow"));
    place(st109, "B011", Z.board("alice", "blue"));
    const { res: r109, prompts: p109 } = resolveAll(
      rs,
      { committed: st109, open: null },
      { type: "dogma", seat: "alice", color: "blue" },
      (p) => (p.prompt === "F109.pick_value" ? ["1"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r109.outcome.status).toBe("committed");
    expect(p109).toContain("F109.pick_value");

    // F113: 2nd action dogma super-executes all 5 top colors in order!
    const { state: st113 } = newPlaying(rs, ["alice", "bob"], 78);
    place(st113, "F113", Z.board("alice", "blue"));
    place(st113, "B009", Z.board("alice", "green")); // The Wheel: draw two 1s
    place(st113, "B001", Z.board("alice", "red"));
    st113.store.actionsStartedThisTurn = 1;
    st113.store.actionsCompletedThisTurn = 1;
    const { res: r113 } = resolveAll(rs, { committed: st113, open: null }, { type: "dogma", seat: "alice", color: "red" });
    expect(r113.outcome.status).toBe("committed");
    expect(ensurePile(r113.match.committed as KernelState, Z.hand("alice")).cards.length).toBeGreaterThanOrEqual(2);

    // F115: Draw action reveals top of 5 decks -> 5 distinct colors wins!
    const { state: st115 } = newPlaying(rs, ["alice", "bob"], 79);
    place(st115, "F115", Z.board("alice", "purple"));
    // Stack 5 distinct colors on top of base decks 1..5!
    place(st115, "B001", Z.deck(1), "top"); // red
    place(st115, "B012", Z.deck(2), "top"); // blue
    place(st115, "B007", Z.deck(3), "top"); // green
    place(st115, "B004", Z.deck(4), "top"); // yellow
    place(st115, "B013", Z.deck(5), "top"); // purple
    let step115 = 0;
    const picks115 = ["base:1:deck", "base:2:deck", "base:3:deck", "base:4:deck", "base:5:deck"];
    const { res: r115 } = resolveAll(
      rs,
      { committed: st115, open: null },
      { type: "draw", seat: "alice" },
      (p) => (p.prompt === "F115.pick_deck" ? [picks115[step115++]!] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r115.outcome.status).toBe("committed");
    expect(r115.match.committed.status.finished).toBe(true);
    expect(r115.match.committed.status.winners).toEqual(["alice"]);
  });

  test("All 15 Age 0 cards (Z001–Z015) execute cleanly via dogma", () => {
    const rs = loadRuleset([basePlugin(), figuresPlugin()], {
      match: { config: { figures: { includeAge0: true } } },
    });
    const zCards = FIGURES_CARD_DATA.cards.filter((c) => c.id.startsWith("Z"));
    expect(zCards).toHaveLength(15);
    for (const card of zCards) {
      const { state } = newPlaying(rs, ["alice", "bob"], 100 + card.order);
      // Give both players cards on board, hand, and score so effects exercise real paths
      place(state, "B001", Z.board("alice", "red"));
      place(state, "B002", Z.board("alice", "red"));
      place(state, "Z003", Z.board("alice", "yellow"));
      place(state, "B007", Z.hand("alice"));
      place(state, "B008", Z.hand("alice"));
      place(state, "B009", Z.score("alice"));
      place(state, "B010", Z.score("alice"));
      place(state, "B011", Z.board("bob", "blue"));
      place(state, "B012", Z.hand("bob"));
      place(state, "B013", Z.score("bob"));
      place(state, "B014", Z.score("bob"));
      place(state, card.id, Z.board("alice", card.color));

      const { res } = resolveAll(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: card.color });
      expect(res.outcome.status).toBe("committed");
    }
  });

  test("All-130 smoke test: every Figure (F001–F115) melds and exercises actions without unhandled errors", () => {
    const rs = loadRuleset([basePlugin(), figuresPlugin()]);
    const figures = FIGURES_CARD_DATA.cards.filter((c) => c.id.startsWith("F"));
    expect(figures).toHaveLength(115);

    for (let i = 0; i < figures.length; i++) {
      const fig = figures[i]!;
      const { state } = newPlaying(rs, ["alice", "bob"], 200 + i);
      place(state, fig.id, Z.board("alice", fig.color));
      // Give Alice a dogma card of another color, hand cards, and score cards
      const dogmaColor = fig.color === "blue" ? "green" : "blue";
      const dogmaCard = dogmaColor === "blue" ? "B011" : "B007";
      place(state, dogmaCard, Z.board("alice", dogmaColor));
      place(state, "B001", Z.hand("alice"));
      place(state, "B002", Z.score("alice"));
      place(state, "B003", Z.board("bob", "red"));
      place(state, "B004", Z.hand("bob"));
      place(state, "B005", Z.score("bob"));

      // Exercise draw, meld, and dogma with this Figure on board!
      const { res: rDraw } = resolveAll(rs, { committed: state, open: null }, { type: "draw", seat: "alice" });
      expect(rDraw.outcome.status).toBe("committed");

      const { res: rDogma } = resolveAll(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: dogmaColor });
      expect(rDogma.outcome.status).toBe("committed");

      // Also verify karma-only Figure cannot be directly dogmad!
      const vSelfDogma = validateAction(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: fig.color });
      expect(vSelfDogma.ok).toBe(false);
      if (!vSelfDogma.ok) expect(vSelfDogma.error.code).toBe("NO_DOGMA_EFFECTS");
    }
  });

  test("F074 implicit reveal (B051), F004 6th score, F100 Compel consistency, and F106 with abortDogma & selfExecute/resumeAfter", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin(), artifactsPlugin(), figuresPlugin()], {
      preset: OFFICIAL_PRESET,
    });

    // 1. F074 implicit reveal via B051 (Measurement calls c.reveal(c.me, pick) without `from`)
    const { state: stRev } = newPlaying(rs, ["alice", "bob"], 300);
    place(stRev, "F074", Z.board("alice", "purple"));
    place(stRev, "B051", Z.board("alice", "green")); // Measurement
    place(stRev, "B001", Z.hand("bob")); // Bob's card revealed & returned by Alice!
    const { res: rRev } = resolveAll(
      rs,
      { committed: stRev, open: null },
      { type: "dogma", seat: "alice", color: "green" },
      (p) => (p.options.some((o) => o.id === "B001") ? ["B001"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(rRev.outcome.status).toBe("committed");
    expect(rRev.outcome.status === "committed" && rRev.outcome.newEvents.some((e) => e.type === "reveal" && e.card === "B001")).toBe(true);
    expect(ensurePile(rRev.match.committed as KernelState, Z.hand("bob")).cards).toHaveLength(0);

    // 2. F004 6th score this turn draws and achieves a 1!
    const { state: st4b } = newPlaying(rs, ["alice", "bob"], 301);
    place(st4b, "F004", Z.board("alice", "yellow"));
    place(st4b, "B025", Z.board("alice", "purple")); // Philosophy: optionally score hand card
    place(st4b, "B001", Z.hand("alice"));
    st4b.store.scoredThisTurn = { alice: 5, bob: 0 };
    const { res: r4b } = resolveAll(
      rs,
      { committed: st4b, open: null },
      { type: "dogma", seat: "alice", color: "purple" },
      (p) => (p.options.some((o) => o.id === "B001") ? ["B001"] : []),
    );
    expect(r4b.outcome.status).toBe("committed");
    expect(ensurePile(r4b.match.committed as KernelState, Z.achievements("alice", 1)).cards).toHaveLength(1);

    // 3. F106 + abortDogma (B087 red 10): returning 1 card queues a repeat, but abortDogma drops the repeat copy cleanly!
    const rsBaseFig = loadRuleset([basePlugin(), figuresPlugin()]);
    const { state: st106Ab } = newPlaying(rsBaseFig, ["alice", "bob"], 302);
    place(st106Ab, "B087", Z.board("alice", "red")); // Fission (demand: draw 10; if red -> junk all + abortDogma)
    place(st106Ab, "F106", Z.board("bob", "red")); // Bob has F106, 0 clocks -> demanded!
    place(st106Ab, "B001", Z.hand("bob"));
    // Put a red 10 on top of base 10 deck!
    const red10 = [...rsBaseFig.cards.values()].find((c) => c.set === "base" && c.age === 10 && c.color === "red") as { id: CardId };
    place(st106Ab, red10.id, Z.deck(10), "top");
    const { res: r106Ab } = resolveAll(
      rsBaseFig,
      { committed: st106Ab, open: null },
      { type: "dogma", seat: "alice", color: "red" },
      (p) => (p.prompt === "F106.return_hand" ? ["B001"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r106Ab.outcome.status).toBe("committed");
    // All boards junked and repeat copy dropped (not re-executed after abortDogma)!
    expect(ensurePile(r106Ab.match.committed as KernelState, Z.board("alice", "red")).cards).toHaveLength(0);

    // 4. F106 + selfExecute/resumeAfter: A089 (self-executes top blue with resumeAfter: true) runs cleanly with F106 extraRepeats!
    const { state: st106Res } = newPlaying(rs, ["alice", "bob"], 303);
    place(st106Res, "F106", Z.board("alice", "red"));
    place(st106Res, "A089", Z.board("alice", "purple")); // or check A089's real color
    const a089Col = (rs.cards.get("A089") as unknown as { color: string }).color;
    clearSeat(st106Res, "alice");
    place(st106Res, "F106", Z.board("alice", "red"));
    place(st106Res, "A089", Z.board("alice", a089Col));
    place(st106Res, "B012", Z.board("alice", "blue")); // Writing: draw 2
    place(st106Res, "B001", Z.hand("alice"));
    let f106Triggers = 0;
    const { res: r106Res } = resolveAll(
      rs,
      { committed: st106Res, open: null },
      { type: "dogma", seat: "alice", color: a089Col },
      (p) => {
        if (p.prompt === "F106.return_hand") {
          f106Triggers++;
          return f106Triggers === 1 ? ["B001"] : [];
        }
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(r106Res.outcome.status).toBe("committed");
    expect(f106Triggers).toBeGreaterThanOrEqual(1);

    // 5. F100 soleMajoritySeat consistency with Compel (Artifacts): Alice has A001 (leaf compel: opp.icons >= mine).
    // Bob has 3 leaves (normally compelled!), Alice returns bottom green via F100 -> Alice has sole majority -> Bob NOT compelled!
    const { state: st100C } = newPlaying(rs, ["alice", "bob"], 304);
    place(st100C, "A001", Z.board("alice", "red")); // Compel leaf
    place(st100C, "B009", Z.board("alice", "green")); // bottom green
    place(st100C, "F100", Z.board("alice", "green")); // top green
    place(st100C, "B004", Z.board("bob", "yellow")); // 3 leaves
    place(st100C, "B001", Z.board("bob", "red")); // castle card that would be compelled!
    const { res: r100C } = resolveAll(
      rs,
      { committed: st100C, open: null },
      { type: "dogma", seat: "alice", color: "red" },
      (p) => (p.prompt === "F100.return_bottom_green" ? ["yes"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r100C.outcome.status).toBe("committed");
    // Bob's B001 stayed on Bob's board because F100 gave Alice sole majority (so opp.icons < mine -> no compel)!
    expect(ensurePile(r100C.match.committed as KernelState, Z.board("bob", "red")).cards).toEqual(["B001"]);
  });

  test("Code review F12/F13/F14 regressions: action-turn ownership, free showcase after Action 1, per-seat F004 counters, and F022 valueDelta on F106 repeats", () => {
    const rsArt = loadRuleset([basePlugin(), artifactsPlugin(), figuresPlugin()], { preset: OFFICIAL_PRESET });

    // F12a: F005/F008 on Bob MUST NOT fire when Bob draws during Alice's first action (sharing B009 The Wheel)!
    const { state: st12a } = newPlaying(rsArt, ["alice", "bob"], 401);
    place(st12a, "B009", Z.board("alice", "green")); // The Wheel (castle feat: draw two 1s)
    place(st12a, "B001", Z.board("bob", "red")); // 3 castles -> Bob shares!
    place(st12a, "F008", Z.board("bob", "green")); // F008: draw during YOUR first action -> draw/score 2
    place(st12a, "F005", Z.board("bob", "yellow")); // F005: draw 1 during YOUR first action -> draw/score
    place(st12a, "F085", Z.board("bob", "purple")); // prevent fading so score pile stays empty unless F005/F008 fires
    const { res: r12a } = resolveAll(rsArt, { committed: st12a, open: null }, { type: "dogma", seat: "alice", color: "green" });
    expect(r12a.outcome.status).toBe("committed");
    // Bob drew 2 cards from sharing B009, but ZERO cards scored from F008/F005 (not Bob's turn!).
    expect(ensurePile(r12a.match.committed as KernelState, Z.score("bob")).cards).toHaveLength(0);

    // F12b: F008/F025 on Alice MUST NOT fire during a free Artifacts showcase after Action 1 completes!
    const { state: st12b } = newPlaying(rsArt, ["alice", "bob"], 402);
    place(st12b, "F008", Z.board("alice", "green"));
    place(st12b, "F025", Z.board("alice", "purple"));
    place(st12b, "A006", AZ.display("alice")); // Display artifact to showcase (dogma: true draws/acts)
    // Simulate Action 1 already completed (actionsStarted=1, actionsCompleted=1), showcase pending (not done yet)
    st12b.store.actionsStartedThisTurn = 1;
    st12b.store.actionsCompletedThisTurn = 1;
    st12b.store.actionsTakenThisTurn = 0; // showcase gate open for test
    const pool2Before = ensurePile(st12b, Z.pool(2)).cards.length;
    const { res: r12b } = resolveAll(
      rsArt,
      { committed: st12b, open: null },
      { type: "showcase", seat: "alice", dogma: true },
      (p) => (p.prompt === "figures.fade_pick" ? ["F008"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(r12b.outcome.status).toBe("committed");
    // F025 did NOT fire during free showcase after Action 1 -> age-2 achievement pool untouched!
    expect(ensurePile(r12b.match.committed as KernelState, Z.pool(2)).cards.length).toBe(pool2Before);
    // F008 did NOT draw/score a 2 during free showcase (only F008 itself faded to score pile)!
    const aliceScore12b = ensurePile(r12b.match.committed as KernelState, Z.score("alice")).cards;
    expect(aliceScore12b.every((id) => (rsArt.cards.get(id) as unknown as { age: number }).age !== 2)).toBe(true);

    // F13: F004[1] tracks tuckedThisTurn / scoredThisTurn per seat (5 opponent scores + 1 owner score must NOT trigger!).
    const { state: st13 } = newPlaying(rsArt, ["alice", "bob"], 403);
    place(st13, "F004", Z.board("alice", "yellow"));
    place(st13, "B025", Z.board("alice", "purple")); // Philosophy: optionally score hand card
    place(st13, "B001", Z.hand("alice"));
    st13.store.scoredThisTurn = { alice: 0, bob: 5 };
    const { res: r13 } = resolveAll(
      rsArt,
      { committed: st13, open: null },
      { type: "dogma", seat: "alice", color: "purple" },
      (p) => (p.options.some((o) => o.id === "B001") ? ["B001"] : []),
    );
    expect(r13.outcome.status).toBe("committed");
    // Alice scored her 1st card (not 6th!) -> zero achievements gained from F004[1], and alice's scoredThisTurn is 1.
    expect(ensurePile(r13.match.committed as KernelState, Z.achievements("alice", 1)).cards).toHaveLength(0);
    expect((r13.match.committed.store.scoredThisTurn as Record<Seat, number>).alice).toBe(1);
    expect((r13.match.committed.store.scoredThisTurn as Record<Seat, number>).bob).toBe(5);

    // F14: F022 (+1 valueDelta) applies on BOTH the original execution AND F106 repeat copies!
    const rsBaseFig = loadRuleset([basePlugin(), figuresPlugin()]);
    const { state: st14 } = newPlaying(rsBaseFig, ["alice", "bob"], 404);
    place(st14, "F022", Z.board("alice", "blue")); // +1 valueDelta per effect
    place(st14, "F106", Z.board("alice", "red")); // return hand cards -> extra repeats + draw 11
    place(st14, "F085", Z.board("alice", "purple")); // prevent fade
    place(st14, "B009", Z.board("alice", "green")); // The Wheel: draw two 1s (-> two 2s with F022!)
    place(st14, "B001", Z.hand("alice")); // returned for 1 extra repeat!
    const { res: r14 } = resolveAll(
      rsBaseFig,
      { committed: st14, open: null },
      { type: "dogma", seat: "alice", color: "green" },
      (p) => {
        if (p.prompt === "figures.competing_would_karma") return [p.options[0]!.id];
        if (p.prompt === "F106.return_hand") return ["B001"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(r14.outcome.status).toBe("committed");
    const hand14 = ensurePile(r14.match.committed as KernelState, Z.hand("alice")).cards;
    // 1 age-11 card (from F106) + 2 age-2 cards (original) + 2 age-2 cards (repeat copy with F022!) = 5 cards, ZERO age-1 cards!
    const ages14 = hand14.map((id) => (rsBaseFig.cards.get(id) as unknown as { age: number }).age).sort((a, b) => a - b);
    expect(ages14).toEqual([2, 2, 2, 2, 11]);

    // F16: cities.legal enumerates cross-board Endorse actions when F020 allows opponent blue dogma!
    const rsCitFig = loadRuleset([basePlugin(), citiesPlugin(), figuresPlugin()], { preset: OFFICIAL_PRESET });
    const { state: st16 } = newPlaying(rsCitFig, ["alice", "bob"], 405);
    const bulbCity16 = [...rsCitFig.cards.values()].find(
      (c) => c.set === "cities" && c.color !== "green" && Object.values(c.slots as Record<string, string | null>).includes("bulb"),
    ) as { id: CardId; color: string };
    place(st16, "F020", Z.board("alice", "green")); // allows activating opponents' top blue cards
    place(st16, bulbCity16.id, Z.board("alice", bulbCity16.color));
    place(st16, "B001", Z.hand("alice"));
    place(st16, "B012", Z.board("bob", "blue")); // Writing (bulb featured) on Bob's board
    const legal16 = matchLegal(rsCitFig, { committed: st16, open: null }, "alice") as Action[];
    const crossEndorse = legal16.find(
      (a) =>
        a.type === "dogma" &&
        a.color === "blue" &&
        a.boardOwner === "bob" &&
        a.endorseCityColor === bulbCity16.color &&
        a.endorseJunkCard === "B001",
    );
    expect(crossEndorse).toBeDefined();
    expect(validateAction(rsCitFig, { committed: st16, open: null }, crossEndorse!).ok).toBe(true);
  });

  test("Phase B cleanup regressions: F106 post-repeat draw(11) timing, dogmaContext stack, unloaded-cities endorse reject, F085:1 same-color meld win, and A077 board-top achieve value/age", () => {
    // 1. F106 executes extra repeats BEFORE drawing an 11 (B004 prompts on hand cards during original + repeat #1).
    const rsBaseFig = loadRuleset([basePlugin(), figuresPlugin()]);
    const { state: stF106 } = newPlaying(rsBaseFig, ["alice", "bob"], 410);
    place(stF106, "F106", Z.board("alice", "red"));
    place(stF106, "B004", Z.board("alice", "yellow")); // optionally return a card from hand -> draw & score +1
    place(stF106, "B002", Z.hand("alice")); // returned to F106 for 1 extra repeat
    place(stF106, "B003", Z.hand("alice")); // kept in hand to observe B004 choices during original & repeat #1
    const b004SeenHandOptions: string[][] = [];
    const { res: rF106 } = resolveAll(
      rsBaseFig,
      { committed: stF106, open: null },
      { type: "dogma", seat: "alice", color: "yellow" },
      (p) => {
        if (p.prompt === "F106.return_hand") return ["B002"];
        if (p.prompt.startsWith("B004.")) {
          b004SeenHandOptions.push(p.options.map((o) => o.id));
          return []; // decline returning so hand stays untouched until F106 draws 11
        }
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(rF106.outcome.status).toBe("committed");
    // B004 ran twice (original + 1 repeat), and BOTH times saw ONLY ["B003"] (NOT the age-11 draw yet!).
    expect(b004SeenHandOptions).toEqual([["B003"], ["B003"]]);
    const finalHandF106 = ensurePile(rF106.match.committed as KernelState, Z.hand("alice")).cards;
    expect(finalHandF106).toContain("B003");
    expect(finalHandF106.length).toBe(2);
    const drawnCard = finalHandF106.find((id) => id !== "B003")!;
    expect((rsBaseFig.cards.get(drawnCard) as unknown as { age: number }).age).toBe(11);

    // 2. dogmaContext stack preserves outer dogma context across nested runDogma:
    //    nestedProbe triggers an inner base.runDogma (B012 Writing) while outer B009 (The Wheel) is executing;
    //    when inner runDogma pops dogmaContext, outer B009 remains on top so F102 self-executes B009 on share-bonus draw!
    const nestedProbe = {
      manifest: {
        id: "nestedProbe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "figures"],
        store: [{ id: "ranInner", scope: "shared" as const, visibility: "all" as const, initial: false }],
        ops: [{ id: "markRanInner", handler: "opMarkRanInner" }],
        hooks: [{ id: "nestedProbe.hook", point: "beforeExecuteEffect", handler: "onBeforeExec" }],
      },
      cards: [],
      handlers: {
        opMarkRanInner(ctx: { setStore: (id: string, v: unknown) => void }) {
          ctx.setStore("ranInner", true);
        },
        onBeforeExec(
          ctx: {
            store: <T>(id: string) => T;
            op: (name: string, args?: unknown) => unknown;
            invoke: (p: string, h: string, args?: unknown) => unknown;
          },
          payload: { input: { card: CardId; actor: Seat }; value: Record<string, unknown> },
        ) {
          if (payload.input.card === "B009" && payload.input.actor === "alice" && !ctx.store<boolean>("ranInner")) {
            ctx.op("markRanInner", {});
            ctx.invoke("base", "runDogma", {
              seat: "alice",
              color: "blue",
              card: "B012",
              boardOwner: "alice",
              foreseen: false,
            });
          }
          return payload.value;
        },
      },
    };
    const rsNested = loadRuleset([basePlugin(), figuresPlugin(), nestedProbe]);
    const { state: stNest } = newPlaying(rsNested, ["alice", "bob"], 411);
    place(stNest, "F102", Z.board("alice", "purple")); // reads dogmaContext.card on share-bonus draw -> self-executes outer B009!
    place(stNest, "B009", Z.board("alice", "green")); // The Wheel (castle featured, age 1)
    place(stNest, "B012", Z.board("alice", "blue")); // Writing (bulb featured, age 1 -> draws a 2)
    place(stNest, "B002", Z.board("bob", "red")); // castle so Bob shares B009!
    const { res: rNest } = resolveAll(rsNested, { committed: stNest, open: null }, {
      type: "dogma",
      seat: "alice",
      color: "green",
    });
    expect(rNest.outcome.status).toBe("committed");
    expect(rNest.match.committed.store.ranInner).toBe(true);
    // Inner B012 drew 1 age-2 card; outer B009 drew 2 age-1 cards; F102 still saw outer dogmaContext B009
    // after inner B012 popped, self-executing B009 (+2 age-1 cards), plus 1 share-bonus draw (Figure) = 6 cards!
    expect(ensurePile(rNest.match.committed as KernelState, Z.hand("alice")).cards.length).toBe(6);

    // 3. valAuspiceDogma / intAuspiceDogma reject endorse* fields when @innovation/cities is NOT loaded.
    const { state: stNoCit } = newPlaying(rsBaseFig, ["alice", "bob"], 412);
    place(stNoCit, "F001", Z.board("alice", "red")); // gives person icon for Auspice
    place(stNoCit, "B009", Z.board("alice", "green"));
    place(stNoCit, "B001", Z.hand("alice"));
    const badEndorseActions: Action[] = [
      { type: "dogma", seat: "alice", color: "green", endorseCityColor: "red", endorseJunkCard: "B001" },
      { type: "dogma", seat: "alice", color: "green", auspice: true, endorseCityColor: "red", endorseJunkCard: "B001" },
    ];
    for (const badAction of badEndorseActions) {
      const val = validateAction(rsBaseFig, { committed: stNoCit, open: null }, badAction);
      expect(val.ok).toBe(false);
      if (!val.ok) expect(val.error.code).toBe("ENDORSE_NOT_ENABLED");
      const sub = submit(rsBaseFig, { committed: stNoCit, open: null }, badAction);
      expect(sub.outcome.status).toBe("rejected");
      if (sub.outcome.status === "rejected") expect(sub.outcome.error.code).toBe("ENDORSE_NOT_ENABLED");
    }

    // 4. F085:1 wins when melding a Figure onto an existing top Figure color while already having 4 top Figures (matches printed text).
    const { state: stF85 } = newPlaying(rsBaseFig, ["alice", "bob"], 413);
    place(stF85, "F085", Z.board("alice", "purple"));
    place(stF85, "F001", Z.board("alice", "red"));
    place(stF85, "F002", Z.board("alice", "yellow"));
    place(stF85, "F003", Z.board("alice", "green")); // 4 top Figures (purple, red, yellow, green)
    place(stF85, "F005", Z.hand("alice")); // red Figure (covers existing top red Figure F001!)
    const { res: rF85 } = resolveAll(
      rsBaseFig,
      { committed: stF85, open: null },
      { type: "meld", seat: "alice", card: "F005" },
    );
    expect(rF85.outcome.status).toBe("committed");
    expect(rF85.match.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });

    // 5. A077 (age 8 / face-up value 11) achieved from board via F019 requires value 11 eligibility/cost (55) and files face-down in achievements:8.
    const rsArtFig = loadRuleset([basePlugin(), artifactsPlugin(), figuresPlugin()], { preset: OFFICIAL_PRESET });
    const { state: stA77 } = newPlaying(rsArtFig, ["alice", "bob"], 414);
    place(stA77, "F019", Z.board("alice", "yellow")); // allows achieving unsplayed top cards
    place(stA77, "A077", Z.board("alice", "red")); // top red = A077 (value 11 face-up, age 8 face-down)
    // Give Alice 40 points (enough for age 8 = 40, NOT enough for value 11 = 55): must reject SCORE_TOO_LOW!
    for (const id of ["B101", "B102", "B103", "B104"]) place(stA77, id, Z.score("alice")); // 40 points
    const lowVal = validateAction(rsArtFig, { committed: stA77, open: null }, {
      type: "achieve",
      seat: "alice",
      age: 11,
      fromBoardColor: "red",
    });
    expect(lowVal.ok).toBe(false);
    if (!lowVal.ok) expect(lowVal.error.code).toBe("SCORE_TOO_LOW");
    // Add 15 more points -> 55 points (eligible for value 11!): achieves A077 and files it face-down into achievements:8!
    place(stA77, "B105", Z.score("alice")); // +10 -> 50
    place(stA77, "B050", Z.score("alice")); // +5 -> 55
    const okVal = validateAction(rsArtFig, { committed: stA77, open: null }, {
      type: "achieve",
      seat: "alice",
      age: 11,
      fromBoardColor: "red",
    });
    expect(okVal.ok).toBe(true);
    const { res: rA77 } = resolveAll(
      rsArtFig,
      { committed: stA77, open: null },
      { type: "achieve", seat: "alice", age: 11, fromBoardColor: "red" },
    );
    expect(rA77.outcome.status).toBe("committed");
    expect(ensurePile(rA77.match.committed as KernelState, Z.achievements("alice", 8)).cards).toContain("A077");

    // 6. Malformed achieve action carrying BOTH fromSafeIndex and fromBoardColor rejects with CONFLICTING_ACHIEVE_SOURCE
    //    regardless of whether unseen or figures is loaded first!
    for (const plugins of [
      [basePlugin(), unseenPlugin(), figuresPlugin()],
      [basePlugin(), figuresPlugin(), unseenPlugin()],
    ]) {
      const rsBoth = loadRuleset(plugins);
      const { state: stBoth } = newPlaying(rsBoth, ["alice", "bob"], 415);
      place(stBoth, "F019", Z.board("alice", "yellow"));
      place(stBoth, "B001", Z.board("alice", "red"));
      place(stBoth, "B002", { zone: "safe", seat: "alice" });
      place(stBoth, "B050", Z.score("alice")); // 5 points
      const badAchieve = {
        type: "achieve",
        seat: "alice",
        age: 1,
        fromSafeIndex: 0,
        fromBoardColor: "red",
      };
      const vBoth = validateAction(rsBoth, { committed: stBoth, open: null }, badAchieve);
      expect(vBoth.ok).toBe(false);
      if (!vBoth.ok) expect(vBoth.error.code).toBe("CONFLICTING_ACHIEVE_SOURCE");
      const sBoth = submit(rsBoth, { committed: stBoth, open: null }, badAchieve);
      expect(sBoth.outcome.status).toBe("rejected");
      if (sBoth.outcome.status === "rejected") expect(sBoth.outcome.error.code).toBe("CONFLICTING_ACHIEVE_SOURCE");
    }
  });

  test("F074 effectiveHand enables distant Parley dogma and payment using opponent hand cards when own hand is empty", () => {
    const rs = loadRuleset([basePlugin(), figuresPlugin()]);
    const seats = ["alice", "bob", "carol", "dave"];
    const { state } = newPlaying(rs, seats, 416);
    for (const s of seats) ensurePile(state, Z.hand(s)).cards = [];
    // Alice has F074 on purple before her first action (actionsCompletedThisTurn === 0), empty physical hand.
    // Bob has 2 cards in hand -> Alice's effectiveHand has ["B001", "B002"].
    // Distant Carol has B012 (Writing: draw a 2) on blue.
    place(state, "F074", Z.board("alice", "purple"));
    place(state, "B001", Z.hand("bob"));
    place(state, "B002", Z.hand("bob"));
    place(state, "B012", Z.board("carol", "blue"));

    const m0 = { committed: state, open: null };
    const legal = matchLegal(rs, m0, "alice") as Array<Record<string, unknown>>;
    expect(legal.some((a) => a.type === "dogma" && a.boardOwner === "carol" && a.color === "blue" && a.parley === true)).toBe(true);
    expect(validateAction(rs, m0, { type: "dogma", seat: "alice", color: "blue", boardOwner: "carol" }).ok).toBe(true);

    const rStart = submit(rs, m0, { type: "dogma", seat: "alice", color: "blue", boardOwner: "carol" });
    expect(rStart.outcome.status).toBe("pending");
    expect(rStart.match.open!.pending.seat).toBe("alice");
    expect(rStart.match.open!.pending.prompt).toBe("base.parley_dogma:B012");
    expect(rStart.match.open!.pending.options.map((o) => o.id)).toEqual(["B001", "B002"]);

    // Alice returns B001 from Bob's hand to pay Parley!
    const rDone = answer(rs, rStart.match, "alice", ["B001"]);
    expect(rDone.outcome.status).toBe("committed");
    const finalSt = rDone.match.committed as KernelState;
    expect(ensurePile(finalSt, Z.deck(1)).cards[0]).toBe("B001");
    expect(ensurePile(finalSt, Z.hand("bob")).cards).not.toContain("B001");
    expect(ensurePile(finalSt, Z.hand("alice")).cards.length).toBeGreaterThanOrEqual(1);
  });

  test("Auspice + Parley on a distant opponent top card prompts base.parley_dogma:<cardId>", () => {
    const rs = loadRuleset([basePlugin(), figuresPlugin()]);
    const seats = ["alice", "bob", "carol", "dave"];
    const { state } = newPlaying(rs, seats, 417);
    for (const s of seats) ensurePile(state, Z.hand(s)).cards = [];
    // Alice has a top Figure (F001, age 1, person icon) + 2 hand cards; distant Carol has B012 (Writing) on blue.
    place(state, "F001", Z.board("alice", "red"));
    place(state, "B001", Z.hand("alice"));
    place(state, "B002", Z.hand("alice"));
    place(state, "B012", Z.board("carol", "blue"));

    const m0 = { committed: state, open: null };
    const rStart = submit(rs, m0, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      boardOwner: "carol",
      auspice: true,
    });
    expect(rStart.outcome.status).toBe("pending");
    expect(rStart.match.open!.pending.seat).toBe("alice");
    expect(rStart.match.open!.pending.prompt).toBe("base.parley_dogma:B012");
  });
});
