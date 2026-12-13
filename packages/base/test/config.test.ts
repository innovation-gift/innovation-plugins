/**
 * Base plugin config and rule slots: the schema accepts every documented value
 * and rejects anything else at match creation; each non-default value changes
 * play as intended; base declares the §A3 rule slots, which other plugins can
 * contend for.
 */
import { describe, expect, test } from "bun:test";
import {
  KernelError,
  loadRuleset,
  nextInt,
  pileKey,
  startMatch,
  submit,
  type Json,
  type MatchRecord,
  type PluginBundle,
  type RngState,
  type Ruleset,
  type RulesetLayers,
} from "@innovation/engine";
import { basePlugin, Z, type TurnState } from "../src/index.ts";
import { emptyHand, freshMatch, pileCards, place, setTurn } from "./fixtures.ts";

function thrown(fn: () => unknown): KernelError {
  try {
    fn();
  } catch (err) {
    if (err instanceof KernelError) return err;
    throw err;
  }
  throw new Error("expected a KernelError");
}

const SLOTS = [
  "setup.deal",
  "setup.achievements",
  "turn.actionBudget",
  "draw.selectDeck",
  "draw.onEmptyDeck",
  "achieve.eligibility",
  "achieve.cost",
  "dogma.eligibility",
  "dogma.shareBonus",
  "victory.achievementTarget",
  "victory.deckExhaustion",
];

describe("base rule slots (§A3)", () => {
  const fan = (id: string): PluginBundle => ({
    manifest: {
      id,
      version: "0.1.0",
      engineApi: "^0.1",
      requires: ["base"],
      overrides: [{ slot: "draw.selectDeck", handler: "selectDeck" }],
    },
    handlers: { selectDeck: () => 1 },
  });

  test("base defines the eleven slots with named handlers", () => {
    const ruleset = loadRuleset([basePlugin()]);
    expect([...ruleset.slots.keys()]).toEqual(SLOTS);
    for (const slot of SLOTS) {
      const res = ruleset.slots.get(slot);
      expect(res?.definer).toBe("base");
      expect(res?.winner.plugin).toBe("base");
      expect(typeof res?.winner.handler).toBe("string");
      expect(res?.contenders).toEqual([]);
    }
  });

  test("two plugins overriding a base slot conflict until config names the winner", () => {
    const err = thrown(() => loadRuleset([basePlugin(), fan("fanA"), fan("fanB")]));
    expect({ code: err.code, params: err.params }).toEqual({
      code: "RULE_CONFLICT",
      params: { slot: "draw.selectDeck", contenders: ["fanA", "fanB"] },
    });
    const resolved = loadRuleset([basePlugin(), fan("fanA"), fan("fanB")], {
      preset: { conflicts: { rules: { "draw.selectDeck": "fanB" } } },
    });
    expect(resolved.slots.get("draw.selectDeck")!.winner).toEqual({ plugin: "fanB", handler: "selectDeck" });
    expect(resolved.hash).not.toBe(loadRuleset([basePlugin(), fan("fanA"), fan("fanB")], {
      preset: { conflicts: { rules: { "draw.selectDeck": "fanA" } } },
    }).hash);
  });
});

/** A base ruleset with one config layer for the base namespace. */
function baseWith(overrides: Json, layer: keyof RulesetLayers = "match"): Ruleset {
  return loadRuleset([basePlugin()], { [layer]: { config: { base: overrides } } });
}

function turnOf(match: MatchRecord): TurnState {
  return match.committed.store.turn as unknown as TurnState;
}

function committed(ruleset: Ruleset, match: MatchRecord, action: { type: string; seat: string; [k: string]: Json }) {
  const step = submit(ruleset, match, action);
  if (step.outcome.status !== "committed") throw new Error(`expected committed: ${JSON.stringify(step.outcome)}`);
  return step.match;
}

describe("base config schema: every documented value is accepted, anything else is refused", () => {
  const cases: Array<{ path: string; set: (v: Json) => Json; good: Json[]; bad: Array<[Json, string]> }> = [
    {
      path: "setup.firstPlayerRule",
      set: (v) => ({ setup: { firstPlayerRule: v } }),
      good: ["alphabetical", "random", "host_first"],
      bad: [
        ["coin_flip", "enum"],
        [1, "enum"],
      ],
    },
    {
      path: "turn.firstTurnActionRule",
      set: (v) => ({ turn: { firstTurnActionRule: v } }),
      good: ["official", "always_one", "two_actions"],
      bad: [
        ["three_actions", "enum"],
        [null, "enum"],
      ],
    },
    {
      path: "dogma.shareBonusDraw",
      set: (v) => ({ dogma: { shareBonusDraw: v } }),
      good: [true, false],
      bad: [
        ["no", "type"],
        [0, "type"],
      ],
    },
    {
      path: "victory.byAchievements",
      set: (v) => ({ victory: { byAchievements: v } }),
      good: [true, false],
      bad: [
        [1, "type"],
        ["false", "type"],
      ],
    },
    {
      path: "victory.deckExhaustion",
      set: (v) => ({ victory: { deckExhaustion: v } }),
      good: ["highest_score", "most_achievements"],
      bad: [
        ["lowest_score", "enum"],
        [true, "enum"],
      ],
    },
    {
      path: "victory.cardEffectWins",
      set: (v) => ({ victory: { cardEffectWins: v } }),
      good: [true, false],
      bad: [
        ["yes", "type"],
        [1, "type"],
      ],
    },
    {
      path: "dogma.selfExecuteMaxDepth",
      set: (v) => ({ dogma: { selfExecuteMaxDepth: v } }),
      good: [1, 16, 64],
      bad: [
        [0, "minimum"],
        [65, "maximum"],
        [2.5, "type"],
      ],
    },
  ];

  for (const { path, set, good, bad } of cases) {
    test(`${path}: accepts ${good.join(", ")}`, () => {
      for (const value of good) {
        const config = baseWith(set(value)).plugins.get("base")!.config as Record<string, Record<string, Json>>;
        const [group, key] = path.split(".") as [string, string];
        expect(config[group]![key]).toEqual(value);
      }
    });
    test(`${path}: refuses other values at match creation, naming layer, path and reason`, () => {
      for (const [value, reason] of bad) {
        for (const layer of ["preset", "match"] as const) {
          const err = thrown(() => baseWith(set(value), layer));
          expect({ code: err.code, params: err.params }).toEqual({
            code: "INVALID_CONFIG",
            params: { layer, plugin: "base", path, reason },
          });
        }
      }
    });
  }

  test("keys the tracked config.json does not have are unknown, even ones the plan's sketch lists", () => {
    for (const [overrides, path] of [
      [{ victory: { scoreTarget: 20 } }, "victory.scoreTarget"],
      [{ dogma: { shareBonus: true } }, "dogma.shareBonus"],
      [{ turns: {} }, "turns"],
    ] as Array<[Json, string]>) {
      expect(thrown(() => baseWith(overrides)).params).toEqual({ layer: "match", plugin: "base", path, reason: "unknown_key" });
    }
  });

  test("records keyed by player count and lists of special achievements are checked item by item", () => {
    expect(thrown(() => baseWith({ achievements: { targetByPlayerCount: { "6": 3 } } })).params).toMatchObject({
      path: "achievements.targetByPlayerCount.6",
      reason: "unknown_key",
    });
    expect(thrown(() => baseWith({ achievements: { special: ["world", "world"] } })).params).toMatchObject({
      path: "achievements.special.1",
      reason: "duplicate_item",
    });
    expect(baseWith({ achievements: { targetByPlayerCount: { "2": 4 } } }).plugins.get("base")!.config).toMatchObject({
      achievements: { targetByPlayerCount: { "2": 4, "3": 5, "4": 4, "5": 3 } },
    });
  });
});

describe("setup.firstPlayerRule changes who starts", () => {
  /**
   * Alice melds B002 (alphaRank 66), Bob B004 (alphaRank 1):
   * alphabetical order picks Bob. Returns the match after both melds and the
   * rng state the reveal started from.
   */
  function meldBoth(ruleset: Ruleset, seed: string): { match: MatchRecord; rngBefore: RngState } {
    const match = freshMatch(ruleset, seed);
    const state = structuredClone(match.committed);
    emptyHand(state, "alice");
    emptyHand(state, "bob");
    place(state, "B002", Z.hand("alice"));
    place(state, "B004", Z.hand("bob"));
    let m: MatchRecord = { committed: state, open: null };
    m = committed(ruleset, m, { type: "initial_meld", seat: "alice", card: "B002" });
    const rngBefore = structuredClone(m.committed.rng);
    m = committed(ruleset, m, { type: "initial_meld", seat: "bob", card: "B004" });
    return { match: m, rngBefore };
  }

  test("alphabetical (default): the lowest-ranked initial meld starts", () => {
    const { match, rngBefore } = meldBoth(loadRuleset([basePlugin()]), "fp");
    expect(turnOf(match)).toMatchObject({ phase: "playing", active: 1 });
    expect(match.committed.rng).toEqual(rngBefore);
  });

  test("host_first: the first seat starts whatever was melded", () => {
    const { match, rngBefore } = meldBoth(baseWith({ setup: { firstPlayerRule: "host_first" } }), "fp");
    expect(turnOf(match)).toMatchObject({ phase: "playing", active: 0 });
    expect(match.committed.rng).toEqual(rngBefore);
  });

  test("random: the seeded RNG picks the first seat and advances", () => {
    const ruleset = baseWith({ setup: { firstPlayerRule: "random" } });
    const picks = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const { match, rngBefore } = meldBoth(ruleset, `fp-${i}`);
      const expected = nextInt(rngBefore, 2);
      expect(turnOf(match).active).toBe(expected.value);
      expect(match.committed.rng).toEqual(expected.nextState);
      picks.add(expected.value);
    }
    expect([...picks].sort()).toEqual([0, 1]);
  });
});

describe("turn.firstTurnActionRule changes the opening action budgets", () => {
  /** Actions granted to each of the first `turns` turns of a match with `seats` seats. */
  function openingBudgets(rule: string, seats: number, turns: number): number[] {
    const ruleset = baseWith({ turn: { firstTurnActionRule: rule } });
    const names = ["alice", "bob", "carol", "dave"].slice(0, seats);
    let match = startMatch(ruleset, { matchId: "opening", seats: names, seed: "opening" }).match;
    for (const seat of names) {
      const card = (match.committed.piles[pileKey(Z.hand(seat))]!.cards)[0]!;
      match = committed(ruleset, match, { type: "initial_meld", seat, card });
    }
    const budgets: number[] = [];
    while (budgets.length < turns) {
      const turn = turnOf(match);
      budgets.push(turn.actionsRemaining);
      const active = names[turn.active]!;
      for (let i = turn.actionsRemaining; i > 0; i--) match = committed(ruleset, match, { type: "draw", seat: active });
    }
    return budgets;
  }

  test("official: one action for the first seat with 2-3 players, for the first two seats with 4+", () => {
    expect(openingBudgets("official", 2, 3)).toEqual([1, 2, 2]);
    expect(openingBudgets("official", 4, 4)).toEqual([1, 1, 2, 2]);
  });

  test("always_one: one action for the first seat only, whatever the player count", () => {
    expect(openingBudgets("always_one", 2, 3)).toEqual([1, 2, 2]);
    expect(openingBudgets("always_one", 4, 4)).toEqual([1, 2, 2, 2]);
  });

  test("two_actions: every turn has two actions from the start", () => {
    expect(openingBudgets("two_actions", 2, 3)).toEqual([2, 2, 2]);
    expect(openingBudgets("two_actions", 4, 4)).toEqual([2, 2, 2, 2]);
  });
});

/** A two-seat match in play, Alice to act with two actions, both hands empty. */
function inPlay(ruleset: Ruleset, edit: (state: MatchRecord["committed"]) => void): MatchRecord {
  const match = freshMatch(ruleset, "config-branches");
  const state = structuredClone(match.committed);
  emptyHand(state, "alice");
  emptyHand(state, "bob");
  setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
  edit(state);
  return { committed: state, open: null };
}

describe("dogma.shareBonusDraw switches the activator's extra draw", () => {
  /** Alice dogmas Writing (B012, draw a 2); Bob has as many bulbs, shares, and draws: a state change. */
  function handsAfterWriting(shareBonusDraw: boolean): { alice: number; bob: number } {
    const ruleset = baseWith({ dogma: { shareBonusDraw } });
    const match = inPlay(ruleset, (state) => {
      place(state, "B012", Z.board("alice", "blue"));
      place(state, "B011", Z.board("bob", "blue"));
    });
    const after = committed(ruleset, match, { type: "dogma", seat: "alice", color: "blue" }).committed;
    return { alice: pileCards(after, Z.hand("alice")).length, bob: pileCards(after, Z.hand("bob")).length };
  }

  test("true (default): Alice draws once more after Bob shared", () => {
    expect(handsAfterWriting(true)).toEqual({ alice: 2, bob: 1 });
  });

  test("false: no extra draw", () => {
    expect(handsAfterWriting(false)).toEqual({ alice: 1, bob: 1 });
  });
});

describe("dogma.selfExecuteMaxDepth caps nested self-execution", () => {
  /**
   * Alice dogmas Self Service (B101, depth 0) which self-executes Software
   * (B103, depth 1). Software melds Composites (B086) then Genetics (B093) and
   * attempts to self-execute Genetics (depth 2, which also triggers the chain
   * Age 11 achievement).
   */
  function runChain(selfExecuteMaxDepth: number): { chainAchievements: number; deck11Drawn: number } {
    const ruleset = baseWith({ dogma: { selfExecuteMaxDepth } });
    const match = inPlay(ruleset, (state) => {
      place(state, "B101", Z.board("alice", "green"));
      place(state, "B103", Z.board("alice", "blue"));
      place(state, "B040", Z.achievements("bob", 4)); // prevents B101's win branch
      // Top of deck 9: B086 drawn first, B093 drawn second (and self-executed).
      place(state, "B093", Z.deck(9), "top");
      place(state, "B086", Z.deck(9), "top");
    });
    const deck11Before = pileCards(match.committed, Z.deck(11)).length;
    const after = committed(ruleset, match, { type: "dogma", seat: "alice", color: "green" }).committed;
    return {
      chainAchievements: pileCards(after, Z.achievements("alice", 11)).length,
      deck11Drawn: deck11Before - pileCards(after, Z.deck(11)).length,
    };
  }

  test("depth 1 stops the second self-execution and its chain achievement", () => {
    expect(runChain(1)).toEqual({ chainAchievements: 0, deck11Drawn: 0 });
  });

  test("depth 2 allows the second self-execution, chain achievement and Genetics' 11 draw", () => {
    expect(runChain(2)).toEqual({ chainAchievements: 1, deck11Drawn: 2 });
  });
});

describe("victory options", () => {
  test("cardEffectWins: a card-effect win ends the game only when true", () => {
    /** Alice holds 2 achievements against Bob's 0 and dogmas Self Service (B101). */
    const play = (cardEffectWins: boolean): MatchRecord => {
      const ruleset = baseWith({ victory: { cardEffectWins } });
      const match = inPlay(ruleset, (state) => {
        place(state, "B101", Z.board("alice", "green"));
        place(state, "B010", Z.achievements("alice", 1));
        place(state, "B020", Z.achievements("alice", 2));
      });
      return committed(ruleset, match, { type: "dogma", seat: "alice", color: "green" });
    };
    expect(play(true).committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });
    const open = play(false).committed;
    expect(open.status.finished).toBe(false);
    expect(turnOf({ committed: open, open: null })).toMatchObject({ active: 0, actionsRemaining: 1 });
  });

  test("byAchievements: reaching the target ends the game only when true", () => {
    /** Alice already holds six standard achievements (the 2-player target), then draws. */
    const play = (byAchievements: boolean): MatchRecord => {
      const ruleset = baseWith({ victory: { byAchievements } });
      const match = inPlay(ruleset, (state) => {
        for (let age = 1; age <= 6; age++) {
          const pool = pileCards(state, Z.pool(age));
          place(state, pool[pool.length - 1]!, Z.achievements("alice", age));
        }
      });
      expect(match.committed.store.target).toBe(6);
      return committed(ruleset, match, { type: "draw", seat: "alice" });
    };
    expect(play(true).committed.status).toEqual({ finished: true, winners: ["alice"], reason: "achievements" });
    const open = play(false).committed;
    expect(open.status.finished).toBe(false);
    expect(turnOf({ committed: open, open: null })).toMatchObject({ active: 0, actionsRemaining: 1 });
  });

  test("deckExhaustion: highest_score and most_achievements pick different winners", () => {
    /** Every deck is empty; Alice has 10 points and no achievement, Bob 0 points and one achievement. */
    const exhaust = (deckExhaustion: string): MatchRecord["committed"]["status"] => {
      const ruleset = baseWith({ victory: { deckExhaustion } });
      const match = inPlay(ruleset, (state) => {
        place(state, "B050", Z.score("alice"));
        place(state, "B051", Z.score("alice"));
        place(state, "B040", Z.achievements("bob", 4));
        for (let age = 1; age <= 11; age++) {
          const deck = state.piles[pileKey(Z.deck(age))];
          if (deck) deck.cards = [];
        }
      });
      return committed(ruleset, match, { type: "draw", seat: "alice" }).committed.status;
    };
    expect(exhaust("highest_score")).toEqual({ finished: true, winners: ["alice"], reason: "deck_exhaustion" });
    expect(exhaust("most_achievements")).toEqual({ finished: true, winners: ["bob"], reason: "deck_exhaustion" });
  });
});
