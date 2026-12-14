import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { basePlugin } from "@innovation/base";
import {
  CARD_SDK_CODE_HASH,
  effectHandler,
  Z,
  type CardEffect,
  type Splay,
  type TurnState,
} from "@innovation/card-sdk";
import { computePluginCodeHash } from "@innovation/card-sdk/tooling";
import {
  answer,
  hashData,
  loadRuleset,
  matchLegal,
  matchView,
  pileKey,
  redactEvent,
  startMatch,
  submit,
  type CardId,
  type CardRecord,
  type Ctx,
  type KernelState,
  type MatchRecord,
  type MatchView,
  type NativePluginBundle,
  type PileRef,
  type Ruleset,
  type Seat,
  type Visibility,
} from "@innovation/engine";
import { DEFERRED_ECHOES_CARDS, mergeEchoesAges } from "../src/card-index.ts";
import { ECHOES_AGE_FILES, ECHOES_CARDS } from "../src/cards.ts";
import { ECHOES_CARD_DATA, echoesPlugin, EZ } from "../src/index.ts";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function cloneState(m: MatchRecord): KernelState {
  return structuredClone(m.committed) as KernelState;
}

function removeEverywhere(state: KernelState, card: CardId): void {
  for (const pile of Object.values(state.piles)) {
    const idx = pile.cards.indexOf(card);
    if (idx !== -1) pile.cards.splice(idx, 1);
  }
}

function ensurePile(state: KernelState, ref: PileRef): { ref: PileRef; cards: CardId[]; attrs: Record<string, unknown> } {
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

function outcomeEvents(outcome: { status: string; events?: readonly AnyKEvent[] }): readonly AnyKEvent[] {
  return outcome.events ?? [];
}

function playingMatch(
  rs: Ruleset,
  seats: Seat[] = ["alice", "bob"],
  seed = 7,
): { state: KernelState; wrap: (s: KernelState) => MatchRecord } {
  const { match } = startMatch(rs, { matchId: `echoes-test-${seed}`, seats, seed });
  const state = cloneState(match);
  setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
  return { state, wrap: (s) => ({ committed: s, open: null }) };
}

function collectTsFiles(dir: string, prefix: string): Array<[string, string]> {
  const files: Array<[string, string]> = [];
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const rel = prefix + entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectTsFiles(full, rel + "/"));
    else if (entry.isFile() && entry.name.endsWith(".ts")) files.push([rel, readFileSync(full, "utf8")]);
  }
  return files;
}

function syntheticCard(overrides: Partial<CardRecord> & { id: string }): CardRecord {
  return {
    set: "testext",
    age: 1,
    value: 1,
    color: "red",
    featuredIcon: "castle",
    slots: { topLeft: "hex", bottomLeft: "castle", bottomCenter: "castle", bottomRight: "castle" },
    effects: [{ ordinal: 0, kind: "non_demand" }],
    order: 0,
    alphaRank: 9999,
    ...overrides,
  };
}

function makeTestPlugin(spec: {
  cards?: CardRecord[];
  effects?: Record<string, CardEffect[]>;
  store?: Array<{ id: string; scope: "shared" | "seat"; visibility: Visibility; initial: unknown }>;
  ops?: Record<string, (ctx: any, args: any) => any>;
  queries?: Record<string, (ctx: any, input: any) => any>;
}): NativePluginBundle {
  const handlers: Record<string, any> = {};
  for (const [cardId, fns] of Object.entries(spec.effects ?? {})) {
    fns.forEach((fn, ord) => {
      handlers[`card.${cardId}.${ord}`] = effectHandler(fn);
    });
  }
  for (const [id, fn] of Object.entries(spec.ops ?? {})) handlers[`op_${id}`] = fn;
  for (const [id, fn] of Object.entries(spec.queries ?? {})) handlers[`q_${id}`] = fn;
  return {
    manifest: {
      id: "testext",
      version: "0.1.0",
      engineApi: "^0.1",
      requires: ["base", "echoes"],
      store: (spec.store ?? []) as any,
      ops: Object.keys(spec.ops ?? {}).map((id) => ({ id, handler: `op_${id}` })),
      queries: Object.keys(spec.queries ?? {}).map((id) => ({ id, handler: `q_${id}` })),
    },
    cards: spec.cards ?? [],
    handlers,
  };
}

// ---------------------------------------------------------------------------
// Independent Ground-Truth Leak Oracle for [base, echoes]
// ---------------------------------------------------------------------------

type AnyKEvent = Parameters<typeof redactEvent>[0];

function staticCanSee(vis: Visibility, viewer: Seat | null, owner?: Seat): boolean {
  if (vis === "all") return true;
  if (vis === "none") return false;
  return viewer !== null && owner !== undefined && viewer === owner;
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      collectStrings(v, out);
    }
  }
  return out;
}

class ForecastLeakOracle {
  readonly viewers: ReadonlyArray<Seat | null>;
  readonly allCardIds: ReadonlySet<string>;
  readonly everKnown = new Map<Seat | null, Set<CardId>>();

  constructor(
    readonly ruleset: Ruleset,
    seats: readonly Seat[],
  ) {
    this.viewers = [...seats, null];
    this.allCardIds = new Set(ruleset.cards.keys());
    for (const v of this.viewers) this.everKnown.set(v, new Set());
  }

  observeState(state: KernelState): void {
    for (const pile of Object.values(state.piles)) {
      const zone = this.ruleset.zones.get(pile.ref.zone);
      if (!zone) continue;
      for (const viewer of this.viewers) {
        if (staticCanSee(zone.cards, viewer, pile.ref.seat)) {
          const known = this.everKnown.get(viewer)!;
          for (const card of pile.cards) known.add(card);
        }
      }
    }
  }

  observeEvents(events: readonly AnyKEvent[]): void {
    for (const ev of events) {
      if (ev.type === "reveal" || ev.type === "move") {
        for (const viewer of this.viewers) {
          if (ev.visibleTo === "all" || (Array.isArray(ev.visibleTo) && viewer !== null && ev.visibleTo.includes(viewer))) {
            this.everKnown.get(viewer)!.add(ev.card);
          }
        }
      }
    }
  }

  assertClean(state: KernelState, match: MatchRecord, events: readonly AnyKEvent[], context: string): void {
    this.observeState(state);
    this.observeEvents(events);
    for (const viewer of this.viewers) {
      const view = matchView(this.ruleset, match, viewer);
      const known = this.everKnown.get(viewer)!;
      // Verify pile cards & backs match ground truth.
      for (const pv of view.piles) {
        const zone = this.ruleset.zones.get(pv.zone);
        if (!zone) continue;
        const canSeeCards = staticCanSee(zone.cards, viewer, pv.seat);
        if (!canSeeCards && pv.cards !== undefined) {
          throw new Error(`LEAK (${context}): pile ${pv.zone} exposed cards to viewer=${String(viewer)}`);
        }
        if (pv.zone === "forecast" && !canSeeCards && pv.count && pv.count > 0) {
          expect(pv.backs).toBeDefined();
          expect(pv.backs!.length).toBe(pv.count);
          for (const back of pv.backs!) {
            expect(Object.keys(back).sort()).toEqual(["age", "set"]);
          }
        }
      }
      // Check entire view (including pending.options) for unknown card IDs.
      for (const s of collectStrings(view)) {
        if (this.allCardIds.has(s) && !known.has(s)) {
          throw new Error(`LEAK (${context}): view exposed unknown card ${s} to viewer=${String(viewer)}`);
        }
      }
      // Check redacted events.
      for (const ev of events) {
        const red = redactEvent(ev, viewer);
        if (!red) continue;
        for (const s of collectStrings(red)) {
          if (this.allCardIds.has(s) && !known.has(s)) {
            throw new Error(`LEAK (${context}): event exposed unknown card ${s} to viewer=${String(viewer)}`);
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Package integrity: codeHash & card-index guards
// ---------------------------------------------------------------------------

describe("Phase B2a — @innovation/echoes codeHash and card-index guards", () => {
  test("echoesPlugin().codeHash binds CARD_SDK_CODE_HASH and packages/echoes/src and changes ruleset.hash", () => {
    const echoesSrcDir = join(import.meta.dir, "../src");
    const expected = computePluginCodeHash(echoesSrcDir, "echoes", CARD_SDK_CODE_HASH);
    const echoes = echoesPlugin();
    expect(echoes.codeHash).toBe(expected);

    // Mutating SDK digest must rotate the plugin digest.
    expect(computePluginCodeHash(echoesSrcDir, "echoes", "0".repeat(64))).not.toBe(expected);

    const rs1 = loadRuleset([basePlugin(), echoes]);
    const rs2 = loadRuleset([basePlugin(), { ...echoes, codeHash: hashData("other") }]);
    expect(rs1.hash).not.toBe(rs2.hash);
  });

  test("card-index scripts all 115 Echoes cards, defers 0, and rejects invalid scripts", () => {
    expect(Object.keys(ECHOES_CARDS)).toHaveLength(115);
    expect(DEFERRED_ECHOES_CARDS.size).toBe(0);
    expect(Object.keys(ECHOES_CARDS).length + DEFERRED_ECHOES_CARDS.size).toBe(115);
    for (const id of ["E001", "E015", "E055", "E056", "E066", "E076", "E086", "E096", "E106", "E114", "E115"]) {
      expect(ECHOES_CARDS[id]).toBeDefined();
    }

    const noop: CardEffect = () => {};
    // Unknown card
    expect(() => mergeEchoesAges([{ E999: [noop] }], ECHOES_CARD_DATA.cards)).toThrow(/not an echoes card/);
    // Wrong age file (E030 is age 3, placed in age 1)
    expect(() =>
      mergeEchoesAges([{ E030: [noop, noop] }], ECHOES_CARD_DATA.cards, new Set(ECHOES_CARD_DATA.cards.map((c) => c.id).filter((id) => id !== "E030"))),
    ).toThrow(/age 3, scripted in age1\.ts/);
    // Wrong effect count (E001 has 3 effects)
    expect(() =>
      mergeEchoesAges([{ E001: [noop] }], ECHOES_CARD_DATA.cards, new Set(ECHOES_CARD_DATA.cards.map((c) => c.id).filter((id) => id !== "E001"))),
    ).toThrow(/has 3 effect\(s\) but 1 function\(s\)/);
    // Scripted and deferred overlap
    expect(() => mergeEchoesAges(ECHOES_AGE_FILES, ECHOES_CARD_DATA.cards, new Set(["E001"]))).toThrow(
      /both scripted and listed in deferred/,
    );
    // Missing script (not deferred): omit E056 from cloned age6 map
    const clonedAges = ECHOES_AGE_FILES.map((ageMap, idx) => {
      if (idx !== 5) return ageMap;
      const { E056: _omit, ...rest } = ageMap;
      return rest;
    });
    expect(() => mergeEchoesAges(clonedAges, ECHOES_CARD_DATA.cards, new Set())).toThrow(/without a script: E056/);
  });
});

// ---------------------------------------------------------------------------
// 2. Supply setup, setup.deal, draw.selectDeck, deck routing, target, forecast
// ---------------------------------------------------------------------------

describe("Phase B2a — supply, setup.deal, draw.selectDeck, deck routing, and forecast capacity", () => {
  test("supply spawns only implemented Echoes cards, registers 5 specials, +1 target, deals 2 Base cards by default, and supports configurable dealEchoesAge1 with Base depletion fallback", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin()]);
    const { match } = startMatch(rs, { matchId: "setup-4p", seats: ["alice", "bob", "cara", "dave"], seed: 11 });
    const s = match.committed;

    // Achievement target is base 4p (4) + 1 = 5.
    expect(s.store.target).toBe(5);
    // All 5 Echoes special achievements registered alongside base specials.
    const specials = s.store.specialPool as string[];
    for (const id of ["echoes-supremacy", "echoes-destiny", "echoes-wealth", "echoes-heritage", "echoes-history"]) {
      expect(specials).toContain(id);
    }

    // Collect every spawned Echoes card across all piles (all 115 Echoes cards spawned).
    const allEchoesSpawned: string[] = [];
    for (const pile of Object.values(s.piles)) {
      for (const c of pile.cards) if (c.startsWith("E")) allEchoesSpawned.push(c);
    }
    expect(allEchoesSpawned).toHaveLength(115);
    expect(allEchoesSpawned.sort()).toEqual(Object.keys(ECHOES_CARDS).sort());

    // Default 4th-ed. setup: all 4 seats receive 2 Base Age-1 cards only (all 15 Age-1 Echoes cards remain in echoesDeck(1)).
    for (const seat of ["alice", "bob", "cara", "dave"]) {
      const hand = s.piles[pileKey(Z.hand(seat))]!.cards;
      expect(hand).toHaveLength(2);
      expect(hand.filter((id) => id.startsWith("E"))).toHaveLength(0);
      expect(hand.filter((id) => id.startsWith("B"))).toHaveLength(2);
    }
    expect(s.piles[pileKey(EZ.deck(1))]!.cards).toHaveLength(15);

    // Explicit dealEchoesAge1=1 variant deals 1 Echoes + 1 Base to each seat.
    const rsOneEchoes = loadRuleset([basePlugin(), echoesPlugin()], {
      match: { config: { echoes: { setup: { dealEchoesAge1: 1 } } } },
    });
    const { match: oneMatch } = startMatch(rsOneEchoes, {
      matchId: "setup-4p-one",
      seats: ["alice", "bob", "cara", "dave"],
      seed: 11,
    });
    for (const seat of ["alice", "bob", "cara", "dave"]) {
      const hand = oneMatch.committed.piles[pileKey(Z.hand(seat))]!.cards;
      expect(hand).toHaveLength(2);
      expect(hand.filter((id) => id.startsWith("E"))).toHaveLength(1);
      expect(hand.filter((id) => id.startsWith("B"))).toHaveLength(1);
    }
    expect(oneMatch.committed.piles[pileKey(EZ.deck(1))]!.cards).toHaveLength(11);

    // Explicit depletion fallback: 4 seats × 4 Echoes requested = 16 > 15 Age-1 Echoes cards -> last seat gets 3 Echoes + 1 Base.
    const rsDeplete = loadRuleset([basePlugin(), echoesPlugin()], {
      match: {
        config: {
          base: { setup: { startingHandSize: 4 } },
          echoes: { setup: { dealEchoesAge1: 4 } },
        },
      },
    });
    const { match: depMatch } = startMatch(rsDeplete, {
      matchId: "setup-4p-deplete",
      seats: ["alice", "bob", "cara", "dave"],
      seed: 12,
    });
    const ds = depMatch.committed;
    expect(ds.piles[pileKey(EZ.deck(1))]!.cards).toHaveLength(0);
    for (const seat of ["alice", "bob", "cara"]) {
      const hand = ds.piles[pileKey(Z.hand(seat))]!.cards;
      expect(hand).toHaveLength(4);
      expect(hand.filter((id) => id.startsWith("E"))).toHaveLength(4);
    }
    const daveHand = ds.piles[pileKey(Z.hand("dave"))]!.cards;
    expect(daveHand).toHaveLength(4);
    expect(daveHand.filter((id) => id.startsWith("E"))).toHaveLength(3);
    expect(daveHand.filter((id) => id.startsWith("B"))).toHaveLength(1);
  });

  test("draw.selectDeck honors explicit set, echoes_first vs base_first, and return/placeOnTopOfDeck/junkDeck route via base.deckForCard/base.decksForAge", () => {
    const testPlugin = makeTestPlugin({
      cards: [
        syntheticCard({ id: "T001", age: 3, value: 3, color: "red" }),
        syntheticCard({ id: "T002", age: 3, value: 3, color: "blue" }),
      ],
      effects: {
        T001: [
          (c) => {
            const d1 = c.draw(c.me, 3);
            const d2 = c.draw(c.me, 3, { set: "base" });
            if (d1) c.returnCard(c.me, d1, "hand");
            if (d2) c.placeOnTopOfDeck(c.me, d2, "hand");
          },
        ],
        T002: [
          (c) => {
            c.junkDeck(3, "echoes");
          },
        ],
      },
    });

    // echoes_first (default): un-scoped draw(3) draws from echoesDeck(3), explicit set:"base" draws from deck(3).
    const rsEchoesFirst = loadRuleset([basePlugin(), echoesPlugin(), testPlugin]);
    const g1 = playingMatch(rsEchoesFirst);
    place(g1.state, "T001", Z.board("alice", "red"));
    const echoes3Before = [...g1.state.piles[pileKey(EZ.deck(3))]!.cards];
    const base3Before = [...g1.state.piles[pileKey(Z.deck(3))]!.cards];
    const topEchoes3 = echoes3Before[echoes3Before.length - 1]!;
    const topBase3 = base3Before[base3Before.length - 1]!;
    const res1 = submit(rsEchoesFirst, g1.wrap(g1.state), { type: "dogma", seat: "alice", color: "red" });
    expect(res1.outcome.status).toBe("committed");
    // topEchoes3 was drawn and returned to BOTTOM of echoesDeck(3); topBase3 was drawn and placed back on TOP of deck(3).
    expect(res1.match.committed.piles[pileKey(EZ.deck(3))]!.cards[0]).toBe(topEchoes3);
    const base3After = res1.match.committed.piles[pileKey(Z.deck(3))]!.cards;
    expect(base3After[base3After.length - 1]).toBe(topBase3);

    // junkDeck(3, "echoes") junks ONLY echoesDeck(3), leaving base deck(3) intact.
    const sJunk = cloneState(res1.match);
    setTurn(sJunk, { active: 0, actionsRemaining: 2 });
    place(sJunk, "T002", Z.board("alice", "blue"));
    const base3CountBefore = sJunk.piles[pileKey(Z.deck(3))]!.cards.length;
    const resJunk = submit(rsEchoesFirst, { committed: sJunk, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(resJunk.outcome.status).toBe("committed");
    expect(resJunk.match.committed.piles[pileKey(EZ.deck(3))]!.cards).toHaveLength(0);
    expect(resJunk.match.committed.piles[pileKey(Z.deck(3))]!.cards).toHaveLength(base3CountBefore);

    // base_first config draws from base deck(3) first when set is omitted.
    const rsBaseFirst = loadRuleset([basePlugin(), echoesPlugin()], {
      match: { config: { echoes: { draw: { deckOrder: "base_first" } } } },
    });
    const g2 = playingMatch(rsBaseFirst);
    place(g2.state, "E030", Z.board("alice", "green")); // highestTop = 3
    const base3Top = g2.state.piles[pileKey(Z.deck(3))]!.cards.at(-1)!;
    const drawRes = submit(rsBaseFirst, g2.wrap(g2.state), { type: "draw", seat: "alice" });
    expect(drawRes.outcome.status).toBe("committed");
    expect(drawRes.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain(base3Top);
  });

  test("default unique_highest draw rule: draws Echoes only when highest top card is unique; draws Base on ties or empty board", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin()]);

    // 1. Empty board -> draws Base (Age 1), NOT Echoes.
    const gEmpty = playingMatch(rs, ["alice", "bob"], 21);
    const base1Top = gEmpty.state.piles[pileKey(Z.deck(1))]!.cards.at(-1)!;
    const rEmpty = submit(rs, gEmpty.wrap(gEmpty.state), { type: "draw", seat: "alice" });
    expect(rEmpty.outcome.status).toBe("committed");
    expect(rEmpty.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain(base1Top);

    // 2. Single top card [1] -> unique highest -> draws Echoes (Age 1).
    const gSingle = playingMatch(rs, ["alice", "bob"], 22);
    place(gSingle.state, "B001", Z.board("alice", "red"));
    const echoes1Top = gSingle.state.piles[pileKey(EZ.deck(1))]!.cards.at(-1)!;
    const rSingle = submit(rs, gSingle.wrap(gSingle.state), { type: "draw", seat: "alice" });
    expect(rSingle.outcome.status).toBe("committed");
    expect(rSingle.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain(echoes1Top);

    // 3. Two top 1s [1, 1] -> tied highest -> draws Base (Age 1), NOT Echoes.
    const gTie1 = playingMatch(rs, ["alice", "bob"], 23);
    place(gTie1.state, "B001", Z.board("alice", "red"));
    place(gTie1.state, "B004", Z.board("alice", "yellow"));
    const base1TieTop = gTie1.state.piles[pileKey(Z.deck(1))]!.cards.at(-1)!;
    const rTie1 = submit(rs, gTie1.wrap(gTie1.state), { type: "draw", seat: "alice" });
    expect(rTie1.outcome.status).toBe("committed");
    expect(rTie1.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain(base1TieTop);

    // 4. Two top 3s + a top 1 [3, 3, 1] -> tied highest -> draws Base (Age 3); if Base 3 is empty, moves to Base 4 (NEVER Echoes 3).
    const gTie3 = playingMatch(rs, ["alice", "bob"], 24);
    place(gTie3.state, "B026", Z.board("alice", "red")); // 3
    place(gTie3.state, "B030", Z.board("alice", "green")); // 3
    place(gTie3.state, "B004", Z.board("alice", "yellow")); // 1
    ensurePile(gTie3.state, Z.deck(3)).cards = [];
    const base4Top = gTie3.state.piles[pileKey(Z.deck(4))]!.cards.at(-1)!;
    expect(gTie3.state.piles[pileKey(EZ.deck(3))]!.cards.length).toBeGreaterThan(0);
    const rTie3 = submit(rs, gTie3.wrap(gTie3.state), { type: "draw", seat: "alice" });
    expect(rTie3.outcome.status).toBe("committed");
    expect(rTie3.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain(base4Top);

    // 5. Unique highest [3, 1, 1] -> draws Echoes (Age 3); if Echoes 3 is empty, falls back to Base 3.
    const gUnique3 = playingMatch(rs, ["alice", "bob"], 25);
    place(gUnique3.state, "B026", Z.board("alice", "red")); // 3
    place(gUnique3.state, "B004", Z.board("alice", "yellow")); // 1
    place(gUnique3.state, "B009", Z.board("alice", "green")); // 1
    const echoes3Top = gUnique3.state.piles[pileKey(EZ.deck(3))]!.cards.at(-1)!;
    const rUnique3 = submit(rs, gUnique3.wrap(gUnique3.state), { type: "draw", seat: "alice" });
    expect(rUnique3.outcome.status).toBe("committed");
    expect(rUnique3.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain(echoes3Top);

    const gFallback = playingMatch(rs, ["alice", "bob"], 26);
    place(gFallback.state, "B026", Z.board("alice", "red")); // unique 3
    ensurePile(gFallback.state, EZ.deck(3)).cards = [];
    const base3FbTop = gFallback.state.piles[pileKey(Z.deck(3))]!.cards.at(-1)!;
    const rFallback = submit(rs, gFallback.wrap(gFallback.state), { type: "draw", seat: "alice" });
    expect(rFallback.outcome.status).toBe("committed");
    expect(rFallback.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain(base3FbTop);
  });

  test("forecast capacity respects all 5 splays, preserves excess on tighter splay, and clears on elimination", () => {
    const probe = makeTestPlugin({
      cards: [
        syntheticCard({ id: "T010", color: "red" }),
        syntheticCard({ id: "T011", color: "blue" }),
      ],
      store: [{ id: "probeResult", scope: "shared", visibility: "all", initial: null }],
      ops: {
        recordProbe(ctx: any, args: { val: unknown }) {
          ctx.setStore("probeResult", args.val);
        },
      },
      effects: {
        T010: [
          (c) => {
            const limit = c.query<number>("echoes.forecastLimit", { seat: c.me });
            const drew = c.op<CardId | null>("drawAndForeshadow", { seat: c.me, age: 1 });
            const moved = c.hand(c.me)[0]
              ? c.op<boolean>("foreshadow", { seat: c.me, card: c.hand(c.me)[0]!, from: "hand" })
              : false;
            c.op("recordProbe", { val: { limit, drew: drew !== null, moved } });
          },
        ],
        T011: [
          (c) => {
            c.eliminate("bob");
          },
        ],
      },
    });

    const rs = loadRuleset([basePlugin(), echoesPlugin(), probe]);
    const expectedCaps: Array<[Splay, number]> = [
      ["none", 5],
      ["left", 4],
      ["right", 3],
      ["up", 2],
      ["aslant", 1],
    ];

    for (const [splay, cap] of expectedCaps) {
      const { state, wrap } = playingMatch(rs);
      place(state, "B001", Z.board("alice", "red"));
      place(state, "T010", Z.board("alice", "red"));
      setSplay(state, "alice", "red", splay);
      place(state, "B004", Z.hand("alice"));
      // Fill forecast to cap: neither drawAndForeshadow nor foreshadow can add another card.
      const fillers = ["B002", "B003", "B005", "B006", "B007"];
      for (let i = 0; i < cap; i++) place(state, fillers[i]!, EZ.forecast("alice"));

      const res = submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "red" });
      expect(res.outcome.status).toBe("committed");
      expect(res.match.committed.store.probeResult).toEqual({ limit: cap, drew: false, moved: false });
      expect(res.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toHaveLength(cap);
    }

    // Tighter splay preserves already-foreshadowed excess cards (e.g. 4 cards stay when splayed aslant (cap 1)).
    const { state: sTight, wrap: wrapTight } = playingMatch(rs);
    place(sTight, "B001", Z.board("alice", "red"));
    place(sTight, "T010", Z.board("alice", "red"));
    setSplay(sTight, "alice", "red", "aslant");
    for (const cId of ["B002", "B003", "B005", "B006"]) place(sTight, cId, EZ.forecast("alice"));
    const tightRes = submit(rs, wrapTight(sTight), { type: "dogma", seat: "alice", color: "red" });
    expect(tightRes.outcome.status).toBe("committed");
    expect(tightRes.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toHaveLength(4);
    expect(tightRes.match.committed.store.probeResult).toEqual({ limit: 1, drew: false, moved: false });

    // Elimination junks all cards in the eliminated seat's forecast.
    const { state: sElim, wrap: wrapElim } = playingMatch(rs, ["alice", "bob", "cara"]);
    place(sElim, "T011", Z.board("alice", "blue"));
    place(sElim, "B002", EZ.forecast("bob"));
    place(sElim, "E030", EZ.forecast("bob"));
    const elimRes = submit(rs, wrapElim(sElim), { type: "dogma", seat: "alice", color: "blue" });
    expect(elimRes.outcome.status).toBe("committed");
    expect(elimRes.match.committed.piles[pileKey(EZ.forecast("bob"))]!.cards).toHaveLength(0);
    expect(elimRes.match.committed.piles[pileKey(Z.junk(1))]!.cards).toContain("B002");
    expect(elimRes.match.committed.piles[pileKey(Z.junk(3))]!.cards).toContain("E030");
  });
});

// ---------------------------------------------------------------------------
// 3. Bonus score modifier
// ---------------------------------------------------------------------------

describe("Phase B2a — base.scoreTotal bonus modifier", () => {
  test("computes 0, 1, and multiple bonuses across top and splayed covered slots, excluding unsplayed covered bonuses", () => {
    const probe = makeTestPlugin({
      cards: [syntheticCard({ id: "T020", color: "purple" })],
      store: [{ id: "scores", scope: "shared", visibility: "all", initial: null }],
      ops: {
        saveScores(ctx: any, args: { val: unknown }) {
          ctx.setStore("scores", args.val);
        },
      },
      effects: {
        T020: [
          (c) => {
            c.op("saveScores", {
              val: {
                bonuses: c.visibleBonuses(c.me),
                bonusPts: c.visibleBonusPoints(c.me),
                total: c.scoreTotal(c.me),
                qBonuses: c.query("echoes.visibleBonuses", { seat: c.me }),
                qBonusPts: c.query("echoes.visibleBonusPoints", { seat: c.me }),
              },
            });
          },
        ],
      },
    });
    const rs = loadRuleset([basePlugin(), echoesPlugin(), probe]);

    // Case 0: no bonus icons, score pile = [B001 (1)] -> total = 1.
    const g0 = playingMatch(rs);
    place(g0.state, "T020", Z.board("alice", "purple"));
    place(g0.state, "B001", Z.score("alice"));
    const r0 = submit(rs, g0.wrap(g0.state), { type: "dogma", seat: "alice", color: "purple" });
    expect(r0.match.committed.store.scores).toEqual({ bonuses: [], bonusPts: 0, total: 1, qBonuses: [], qBonusPts: 0 });

    // Case 1: 1 bonus icon on top (E030 green, bonus 3) + score pile [B001 (1)] -> bonusPts = 3, total = 4.
    const g1 = playingMatch(rs);
    place(g1.state, "T020", Z.board("alice", "purple"));
    place(g1.state, "E030", Z.board("alice", "green"));
    place(g1.state, "B001", Z.score("alice"));
    const r1 = submit(rs, g1.wrap(g1.state), { type: "dogma", seat: "alice", color: "purple" });
    expect(r1.match.committed.store.scores).toEqual({ bonuses: [3], bonusPts: 3, total: 4, qBonuses: [3], qBonusPts: 3 });

    // Case 2: multiple bonuses:
    // - E010 (blue, bonus 1 in bottomLeft) covered by E043 (blue, bonus 4 in bottomLeft) splayed RIGHT -> both visible (1, 4)!
    // - E001 (red, bonus 1 in bottomRight) covered by B001 (red, no bonus) UNSPLAYED -> E001's bonus NOT visible!
    // - E030 (green, bonus 3 on top) -> visible (3)!
    // Visible bonuses = [1, 4, 3] -> max(4) + 3 - 1 = 6; plus score pile B001(1) => total 7!
    const g2 = playingMatch(rs);
    place(g2.state, "T020", Z.board("alice", "purple"));
    place(g2.state, "E010", Z.board("alice", "blue"));
    place(g2.state, "E043", Z.board("alice", "blue"));
    setSplay(g2.state, "alice", "blue", "right");
    place(g2.state, "E001", Z.board("alice", "red"));
    place(g2.state, "B001", Z.board("alice", "red")); // unsplayed -> E001 covered bonus hidden
    place(g2.state, "E030", Z.board("alice", "green"));
    place(g2.state, "B002", Z.score("alice"));
    const r2 = submit(rs, g2.wrap(g2.state), { type: "dogma", seat: "alice", color: "purple" });
    const sc2 = r2.match.committed.store.scores as { bonuses: number[]; bonusPts: number; total: number };
    expect(sc2.bonuses.sort((a, b) => a - b)).toEqual([1, 3, 4]);
    expect(sc2.bonusPts).toBe(6);
    expect(sc2.total).toBe(7);
  });
});

// ---------------------------------------------------------------------------
// 4. dogmaBuildFrames: echo ordering, sharing, featured===null, self/superExecute
// ---------------------------------------------------------------------------

describe("Phase B2a — dogmaBuildFrames echo ordering, sharing, selfExecute, and superExecute", () => {
  test("echoes run bottom-to-top before top dogma, share on featured!==null (triggering share bonus), and do not share when featured===null", () => {
    const ext = makeTestPlugin({
      cards: [
        syntheticCard({
          id: "T030",
          color: "blue",
          featuredIcon: "leaf",
          slots: { topLeft: "hex", bottomLeft: "leaf", bottomCenter: "leaf", bottomRight: "echo" },
          effects: [{ ordinal: 0, kind: "echo" }, { ordinal: 1, kind: "non_demand" }],
        }),
        syntheticCard({
          id: "T031",
          color: "blue",
          featuredIcon: "leaf",
          slots: { topLeft: "hex", bottomLeft: "leaf", bottomCenter: "leaf", bottomRight: "echo" },
          effects: [{ ordinal: 0, kind: "echo" }, { ordinal: 1, kind: "non_demand" }],
        }),
        syntheticCard({
          id: "T032",
          color: "blue",
          featuredIcon: null,
          slots: { topLeft: "hex", bottomLeft: "leaf", bottomCenter: "leaf", bottomRight: "echo" },
          effects: [{ ordinal: 0, kind: "echo" }, { ordinal: 1, kind: "non_demand" }],
        }),
      ],
      store: [{ id: "trace", scope: "shared", visibility: "all", initial: [] }],
      ops: {
        logTrace(ctx: any, args: { entry: string }) {
          ctx.setStore("trace", [...(ctx.store("trace") as string[]), args.entry]);
        },
      },
      effects: {
        T030: [
          (c) => {
            c.op("logTrace", { entry: `T030.echo:${c.me}` });
          },
          (c) => {
            c.op("logTrace", { entry: `T030.dogma:${c.me}` });
          },
        ],
        T031: [
          (c) => {
            c.op("logTrace", { entry: `T031.echo:${c.me}` });
          },
          (c) => {
            if (c.me === c.activator) c.op("logTrace", { entry: `T031.dogma:${c.me}` });
          },
        ],
        T032: [
          (c) => {
            c.op("logTrace", { entry: `T032.echo:${c.me}` });
          },
          (c) => {
            c.op("logTrace", { entry: `T032.dogma:${c.me}` });
          },
        ],
      },
    });
    const rs = loadRuleset([basePlugin(), echoesPlugin(), ext]);

    // Splayed left blue pile: T030 (bottom, echo in bottomRight -> visible!) under T031 (top).
    // Bob has B010 (3 leaves) >= Alice's 3 leaves -> Bob shares both echoes!
    // Notice T031's non_demand mutates ONLY for activator, so share bonus MUST come from Bob mutating in echo!
    const g1 = playingMatch(rs);
    place(g1.state, "T030", Z.board("alice", "blue"));
    place(g1.state, "T031", Z.board("alice", "blue"));
    setSplay(g1.state, "alice", "blue", "left");
    place(g1.state, "B010", Z.board("bob", "blue")); // 3 leaves
    const aliceHandBefore = g1.state.piles[pileKey(Z.hand("alice"))]!.cards.length;

    const r1 = submit(rs, g1.wrap(g1.state), { type: "dogma", seat: "alice", color: "blue" });
    expect(r1.outcome.status).toBe("committed");
    expect(r1.match.committed.store.trace).toEqual([
      "T030.echo:bob",
      "T030.echo:alice",
      "T031.echo:bob",
      "T031.echo:alice",
      "T031.dogma:alice",
    ]);
    // Share-bonus draw was triggered by Bob's mutation during echo!
    expect(r1.match.committed.piles[pileKey(Z.hand("alice"))]!.cards.length).toBe(aliceHandBefore + 1);

    // featured === null guard: T032 on top of T030 splayed left -> NO sharing frames for Bob!
    const g2 = playingMatch(rs);
    place(g2.state, "T030", Z.board("alice", "blue"));
    place(g2.state, "T032", Z.board("alice", "blue"));
    setSplay(g2.state, "alice", "blue", "left");
    place(g2.state, "B010", Z.board("bob", "blue"));
    const aliceHandBefore2 = g2.state.piles[pileKey(Z.hand("alice"))]!.cards.length;

    const r2 = submit(rs, g2.wrap(g2.state), { type: "dogma", seat: "alice", color: "blue" });
    expect(r2.outcome.status).toBe("committed");
    expect(r2.match.committed.store.trace).toEqual([
      "T030.echo:alice",
      "T032.echo:alice",
      "T032.dogma:alice",
    ]);
    expect(r2.match.committed.piles[pileKey(Z.hand("alice"))]!.cards.length).toBe(aliceHandBefore2);
  });

  test("selfExecute and superExecute apply top-of-board stack vs off-board isolation and superExecute supports resumeAfter", () => {
    const ext = makeTestPlugin({
      cards: [
        syntheticCard({
          id: "T040",
          color: "red",
          featuredIcon: "castle",
          slots: { topLeft: "hex", bottomLeft: "castle", bottomCenter: "castle", bottomRight: "echo" },
          effects: [{ ordinal: 0, kind: "echo" }, { ordinal: 1, kind: "non_demand" }],
        }),
        syntheticCard({
          id: "T041",
          color: "red",
          featuredIcon: "castle",
          slots: { topLeft: "hex", bottomLeft: "castle", bottomCenter: "castle", bottomRight: "echo" },
          effects: [{ ordinal: 0, kind: "echo" }, { ordinal: 1, kind: "non_demand" }],
        }),
        syntheticCard({
          id: "T042",
          color: "green",
          featuredIcon: "crown",
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
        syntheticCard({
          id: "T043",
          color: "yellow",
          featuredIcon: "leaf",
          slots: { topLeft: "hex", bottomLeft: "leaf", bottomCenter: "leaf", bottomRight: "leaf" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
      ],
      store: [{ id: "trace", scope: "shared", visibility: "all", initial: [] }],
      ops: {
        logTrace(ctx: any, args: { entry: string }) {
          ctx.setStore("trace", [...(ctx.store("trace") as string[]), args.entry]);
        },
      },
      effects: {
        T040: [
          (c) => c.op("logTrace", { entry: `T040.echo:${c.me}` }),
          (c) => c.op("logTrace", { entry: `T040.dogma:${c.me}` }),
        ],
        T041: [
          (c) => c.op("logTrace", { entry: `T041.echo:${c.me}` }),
          (c) => c.op("logTrace", { entry: `T041.dogma:${c.me}` }),
        ],
        T042: [
          (c) => {
            // Self-execute T041 (off-board in hand -> only T041's echo runs; top-of-board -> stack echoes run).
            if (c.me === c.activator) c.selfExecute(c.me, "T041");
          },
        ],
        T043: [
          (c) => {
            if (c.me !== c.activator) return;
            if (c.scopeData<boolean>("resumed")) {
              c.op("logTrace", { entry: "T043.afterSuper" });
              return;
            }
            c.setScopeData("resumed", true);
            c.op("logTrace", { entry: "T043.beforeSuper" });
            c.superExecute(c.me, "T041", { resumeAfter: true });
          },
        ],
      },
    });
    const rs = loadRuleset([basePlugin(), echoesPlugin(), ext]);

    // 1. selfExecute on off-board T041 while T040 is on red board: ONLY T041's echo runs (activator only).
    const g1 = playingMatch(rs);
    place(g1.state, "T040", Z.board("alice", "red"));
    place(g1.state, "T041", Z.hand("alice"));
    place(g1.state, "T042", Z.board("alice", "green"));
    place(g1.state, "B002", Z.board("bob", "red")); // 3 castles
    const r1 = submit(rs, g1.wrap(g1.state), { type: "dogma", seat: "alice", color: "green" });
    expect(r1.outcome.status).toBe("committed");
    expect(r1.match.committed.store.trace).toEqual(["T041.echo:alice", "T041.dogma:alice"]);

    // 2. selfExecute on top-of-board T041 over splayed-left T040: stack echoes run bottom-to-top (activator only).
    const g2 = playingMatch(rs);
    place(g2.state, "T040", Z.board("alice", "red"));
    place(g2.state, "T041", Z.board("alice", "red"));
    setSplay(g2.state, "alice", "red", "left");
    place(g2.state, "T042", Z.board("alice", "green"));
    place(g2.state, "B002", Z.board("bob", "red"));
    const r2 = submit(rs, g2.wrap(g2.state), { type: "dogma", seat: "alice", color: "green" });
    expect(r2.outcome.status).toBe("committed");
    expect(r2.match.committed.store.trace).toEqual(["T040.echo:alice", "T041.echo:alice", "T041.dogma:alice"]);

    // 3. superExecute with resumeAfter: true on top-of-board T041 over splayed-left T040: shares echoes + resumes!
    const g3 = playingMatch(rs);
    place(g3.state, "T040", Z.board("alice", "red"));
    place(g3.state, "T041", Z.board("alice", "red"));
    setSplay(g3.state, "alice", "red", "left");
    place(g3.state, "T043", Z.board("alice", "yellow"));
    place(g3.state, "B002", Z.board("bob", "red")); // 3 castles >= Alice's 2 -> Bob shares!
    const r3 = submit(rs, g3.wrap(g3.state), { type: "dogma", seat: "alice", color: "yellow" });
    expect(r3.outcome.status).toBe("committed");
    expect(r3.match.committed.store.trace).toEqual([
      "T043.beforeSuper",
      "T040.echo:bob",
      "T040.echo:alice",
      "T041.echo:bob",
      "T041.echo:alice",
      "T041.dogma:bob",
      "T041.dogma:alice",
      "T043.afterSuper",
    ]);

    // 4. superExecute off-board T041 (in hand) while T040 is on red board: ONLY T041's own echo runs, not T040!
    const g4 = playingMatch(rs);
    place(g4.state, "T040", Z.board("alice", "red"));
    place(g4.state, "T041", Z.hand("alice"));
    place(g4.state, "T043", Z.board("alice", "yellow"));
    place(g4.state, "B002", Z.board("bob", "red"));
    const r4 = submit(rs, g4.wrap(g4.state), { type: "dogma", seat: "alice", color: "yellow" });
    expect(r4.outcome.status).toBe("committed");
    expect(r4.match.committed.store.trace).toEqual([
      "T043.beforeSuper",
      "T041.echo:bob",
      "T041.echo:alice",
      "T041.dogma:bob",
      "T041.dogma:alice",
      "T043.afterSuper",
    ]);
  });
});

// ---------------------------------------------------------------------------
// 5. meldTriggers echoes.promote & foreseenDogma scope isolation
// ---------------------------------------------------------------------------

describe("Phase B2a — echoes.promote and foreseenDogma", () => {
  test("triggers only on Meld action (not dogma meld or recursively), respects config flags, isolates isForeseen to root scope, and skips 0-effect cards", () => {
    const ext = makeTestPlugin({
      cards: [
        syntheticCard({ id: "T050", age: 2, value: 2, color: "green", effects: [{ ordinal: 0, kind: "non_demand" }] }),
        syntheticCard({ id: "T051", age: 1, value: 1, color: "blue", effects: [{ ordinal: 0, kind: "non_demand" }] }),
        syntheticCard({ id: "T052", age: 2, value: 2, color: "yellow", effects: [{ ordinal: 0, kind: "non_demand" }] }),
        syntheticCard({ id: "T053", age: 1, value: 1, color: "purple", effects: [] }), // 0-effect card
      ],
      store: [{ id: "foreseenLog", scope: "shared", visibility: "all", initial: [] }],
      ops: {
        logForeseen(ctx: any, args: { entry: string }) {
          ctx.setStore("foreseenLog", [...(ctx.store("foreseenLog") as string[]), args.entry]);
        },
      },
      effects: {
        T050: [
          (c) => {
            // Records root isForeseen, melds a hand card (must NOT recursively promote!), and calls selfExecute + superExecute on T051!
            c.op("logForeseen", { entry: `T050:${c.isForeseen}` });
            const handCard = c.hand(c.me)[0];
            if (handCard) c.meld(c.me, handCard, "hand");
            c.selfExecute(c.me, "T051");
            c.superExecute(c.me, "T051");
          },
        ],
        T051: [
          (c) => {
            c.op("logForeseen", { entry: `T051:${c.me}:${c.isForeseen}` });
          },
        ],
        T052: [
          (c) => {
            // Dogma meld of B016 (age 2) must NOT fire echoes.promote!
            c.meld(c.me, "B016", "hand");
          },
        ],
      },
    });

    // 1. Default config (promoteMandatory: true, foreseenDogmaOptional: true):
    // Melding age-2 B016 with forecast=[T050(2), B001(1)] -> prompts promote (min:1), then optional foreseen_dogma.
    const rsDefault = loadRuleset([basePlugin(), echoesPlugin(), ext]);
    const g1 = playingMatch(rsDefault);
    place(g1.state, "B016", Z.hand("alice")); // value 2
    place(g1.state, "B004", Z.hand("alice")); // will be melded inside T050 dogma -> must NOT recursively promote B001!
    place(g1.state, "T050", EZ.forecast("alice")); // value 2
    place(g1.state, "B001", EZ.forecast("alice")); // value 1 (remains in forecast!)
    place(g1.state, "T051", Z.board("alice", "blue"));

    const p1 = submit(rsDefault, g1.wrap(g1.state), { type: "meld", seat: "alice", card: "B016" });
    expect(p1.outcome.status).toBe("pending");
    expect(p1.match.open!.pending.prompt).toBe("echoes.promote");
    expect(p1.match.open!.pending.min).toBe(1);

    const p2 = answer(rsDefault, p1.match, "alice", ["T050"]);
    expect(p2.outcome.status).toBe("pending");
    expect(p2.match.open!.pending.prompt).toBe("echoes.foreseen_dogma:T050");

    const done1 = answer(rsDefault, p2.match, "alice", ["yes"]);
    expect(done1.outcome.status).toBe("committed");
    // B001 stays in forecast (no recursive promotion from T050 melding B004 or from promoting T050!).
    expect(done1.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toEqual(["B001"]);
    // T050 ran with isForeseen=true, while child selfExecute & superExecute of T051 ran with isForeseen=false!
    expect(done1.match.committed.store.foreseenLog).toContain("T050:true");
    expect(done1.match.committed.store.foreseenLog).toContain("T051:alice:false");
    expect((done1.match.committed.store.foreseenLog as string[]).some((e) => e.startsWith("T051:") && e.endsWith(":true"))).toBe(false);

    // 2. Dogma meld (fromAction: false) must NEVER trigger echoes.promote!
    const g2 = playingMatch(rsDefault);
    place(g2.state, "T052", Z.board("alice", "yellow"));
    place(g2.state, "B016", Z.hand("alice"));
    place(g2.state, "T050", EZ.forecast("alice"));
    const done2 = submit(rsDefault, g2.wrap(g2.state), { type: "dogma", seat: "alice", color: "yellow" });
    expect(done2.outcome.status).toBe("committed");
    expect(done2.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toEqual(["T050"]);

    // 3. 0-effect promoted card (T053) melds and skips foreseenDogma cleanly without prompting or rejecting.
    const g3 = playingMatch(rsDefault);
    place(g3.state, "B016", Z.hand("alice"));
    place(g3.state, "T053", EZ.forecast("alice"));
    const done3 = submit(rsDefault, g3.wrap(g3.state), { type: "meld", seat: "alice", card: "B016" });
    expect(done3.outcome.status).toBe("committed");
    expect(done3.match.committed.piles[pileKey(Z.board("alice", "purple"))]!.cards).toContain("T053");
    expect(done3.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toEqual([]);

    // 4. Config toggles: promoteMandatory: false allows skipping; foreseenDogmaOptional: false auto-runs dogma!
    const rsOptPromote = loadRuleset([basePlugin(), echoesPlugin(), ext], {
      match: { config: { echoes: { forecast: { promoteMandatory: false, foreseenDogmaOptional: false } } } },
    });
    const g4 = playingMatch(rsOptPromote);
    place(g4.state, "B016", Z.hand("alice"));
    place(g4.state, "T050", EZ.forecast("alice"));
    const optP = submit(rsOptPromote, g4.wrap(g4.state), { type: "meld", seat: "alice", card: "B016" });
    expect(optP.outcome.status).toBe("pending");
    expect(optP.match.open!.pending.min).toBe(0);
    // Decline promotion:
    const declined = answer(rsOptPromote, optP.match, "alice", []);
    expect(declined.outcome.status).toBe("committed");
    expect(declined.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toEqual(["T050"]);
    // Accept promotion -> auto-runs foreseenDogma without asking foreseen_dogma!
    const accepted = answer(rsOptPromote, optP.match, "alice", ["T050"]);
    expect(accepted.outcome.status).toBe("committed");
    expect(accepted.match.committed.store.foreseenLog).toContain("T050:true");
  });
});

// ---------------------------------------------------------------------------
// 6. All 5 Echoes special achievements
// ---------------------------------------------------------------------------

describe("Phase B2a — all 5 Echoes special achievements", () => {
  test("claims echoes-supremacy, echoes-destiny, echoes-wealth, echoes-heritage, and echoes-history when conditions hold", () => {
    const ext = makeTestPlugin({
      cards: [
        // 4 hex slots each -> 2 cards splayed up (bottomLeft/Center/Right) + top = 7 hex; 3 cards splayed up -> 10 hex (>=8)!
        syntheticCard({ id: "TH01", color: "purple", slots: { topLeft: "hex", bottomLeft: "hex", bottomCenter: "hex", bottomRight: "hex" } }),
        syntheticCard({ id: "TH02", color: "purple", slots: { topLeft: "hex", bottomLeft: "hex", bottomCenter: "hex", bottomRight: "hex" } }),
        syntheticCard({ id: "TH03", color: "purple", slots: { topLeft: "hex", bottomLeft: "hex", bottomCenter: "hex", bottomRight: "hex" } }),
        // 4 echo slots in green splayed up -> >= 4 visible echoes
        syntheticCard({ id: "TE01", color: "green", slots: { topLeft: "hex", bottomLeft: "echo", bottomCenter: "echo", bottomRight: "echo" } }),
        syntheticCard({ id: "TE02", color: "green", slots: { topLeft: "hex", bottomLeft: "echo", bottomCenter: "echo", bottomRight: "echo" } }),
        // 8 visible bonus icons across red + blue splayed up
        syntheticCard({ id: "TB01", color: "red", bonusValue: 2, slots: { topLeft: "bonus", bottomLeft: "bonus", bottomCenter: "bonus", bottomRight: "bonus" } }),
        syntheticCard({ id: "TB02", color: "red", bonusValue: 2, slots: { topLeft: "bonus", bottomLeft: "bonus", bottomCenter: "bonus", bottomRight: "bonus" } }),
        syntheticCard({ id: "TB03", color: "red", bonusValue: 2, slots: { topLeft: "bonus", bottomLeft: "bonus", bottomCenter: "bonus", bottomRight: "bonus" } }),
      ],
      effects: {
        TH01: [() => {}],
        TH02: [() => {}],
        TH03: [() => {}],
        TE01: [() => {}],
        TE02: [() => {}],
        TB01: [() => {}],
        TB02: [() => {}],
        TB03: [() => {}],
      },
    });
    const rs = loadRuleset([basePlugin(), echoesPlugin(), ext]);

    // 1. echoes-supremacy: >=3 castles in 4 colors (B002 red, B006 yellow, B009 green, B015 purple).
    {
      const { state, wrap } = playingMatch(rs);
      place(state, "B002", Z.board("alice", "red"));
      place(state, "B006", Z.board("alice", "yellow"));
      place(state, "B009", Z.board("alice", "green"));
      place(state, "B015", Z.board("alice", "purple"));
      const r = submit(rs, wrap(state), { type: "draw", seat: "alice" });
      expect((r.match.committed.store.specials as Record<Seat, string[]>).alice).toContain("echoes-supremacy");
    }

    // 2. echoes-destiny: >=5 cards in Forecast.
    {
      const { state, wrap } = playingMatch(rs);
      for (const id of ["B001", "B002", "B003", "B004", "B005"]) place(state, id, EZ.forecast("alice"));
      const r = submit(rs, wrap(state), { type: "draw", seat: "alice" });
      expect((r.match.committed.store.specials as Record<Seat, string[]>).alice).toContain("echoes-destiny");
    }

    // 3. echoes-wealth: >=8 visible bonus icons.
    {
      const { state, wrap } = playingMatch(rs);
      place(state, "TB01", Z.board("alice", "red"));
      place(state, "TB02", Z.board("alice", "red"));
      place(state, "TB03", Z.board("alice", "red"));
      setSplay(state, "alice", "red", "up"); // 3 + 3 + 4 = 10 visible bonuses
      const r = submit(rs, wrap(state), { type: "draw", seat: "alice" });
      expect((r.match.committed.store.specials as Record<Seat, string[]>).alice).toContain("echoes-wealth");
    }

    // 4. echoes-heritage: >=8 visible hex slots in one color.
    {
      const { state, wrap } = playingMatch(rs);
      place(state, "TH01", Z.board("alice", "purple"));
      place(state, "TH02", Z.board("alice", "purple"));
      place(state, "TH03", Z.board("alice", "purple"));
      setSplay(state, "alice", "purple", "up"); // 3 + 3 + 4 = 10 visible hex slots
      const r = submit(rs, wrap(state), { type: "draw", seat: "alice" });
      expect((r.match.committed.store.specials as Record<Seat, string[]>).alice).toContain("echoes-heritage");
    }

    // 5. echoes-history: >=4 visible echo icons in one color.
    {
      const { state, wrap } = playingMatch(rs);
      place(state, "TE01", Z.board("alice", "green"));
      place(state, "TE02", Z.board("alice", "green"));
      setSplay(state, "alice", "green", "up"); // 3 + 3 = 6 visible echo icons
      const r = submit(rs, wrap(state), { type: "draw", seat: "alice" });
      expect((r.match.committed.store.specials as Record<Seat, string[]>).alice).toContain("echoes-history");
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Behavioral tests for all 7 boundary cards + forecast leak oracle
// ---------------------------------------------------------------------------

describe("Phase B2a — 7 boundary cards (E001, E010, E030, E032, E038, E043, E114) and leak check", () => {
  test("E001: echo tucks a 1, chooses tuck-2 from forecast leaving empty forecast -> draws and foreshadows a 3", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin()]);
    const { state, wrap } = playingMatch(rs);
    place(state, "E001", Z.board("alice", "red"));
    // Clear starting hand so B001 is the sole value-1 card in hand.
    state.piles[pileKey(Z.hand("alice"))]!.cards = [];
    place(state, "B001", Z.hand("alice")); // value 1 -> tucked by echo
    place(state, "B016", EZ.forecast("alice")); // value 2 -> tucked from forecast -> forecast becomes empty -> drawAndForeshadow(3)!

    const step1 = submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "red" });
    expect(step1.outcome.status).toBe("pending");
    expect(step1.match.open!.pending.prompt).toBe("E001.choose_mode");
    const done = answer(rs, step1.match, "alice", ["tuck_forecast"]);
    expect(done.outcome.status).toBe("committed");

    const redPile = done.match.committed.piles[pileKey(Z.board("alice", "red"))]!.cards;
    expect(redPile).toContain("B001");
    expect(redPile).toContain("B016");
    // Empty forecast triggered drawAndForeshadow(3):
    const fc = done.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards;
    expect(fc).toHaveLength(1);
    expect(rs.cards.get(fc[0]!)!.age).toBe(3);
  });

  test("E010: draws/reveals Echoes 1, melds equal to bonus, and when foreseen transfers drawn 4 to opponent with more bonus points", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin()]);
    const { state, wrap } = playingMatch(rs);
    place(state, "E001", EZ.deck(1), "top"); // Echoes 1 with bonus 1
    place(state, "B016", Z.hand("alice")); // value 2 -> meld action promotes E010 (value 1) as foreseen!
    place(state, "E010", EZ.forecast("alice"));
    place(state, "E032", Z.board("bob", "blue")); // bob has 4 bonus pts > alice's 1 bonus pt!
    const bobHandBefore = state.piles[pileKey(Z.hand("bob"))]!.cards.length;

    const p1 = submit(rs, wrap(state), { type: "meld", seat: "alice", card: "B016" });
    expect(p1.outcome.status).toBe("pending");
    expect(p1.match.open!.pending.prompt).toBe("echoes.foreseen_dogma:E010");
    const done = answer(rs, p1.match, "alice", ["yes"]);
    expect(done.outcome.status).toBe("committed");
    // E001 was drawn & revealed into Alice's hand, then its bonus(1) caused drawAndMeld(1).
    expect(done.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain("E001");
    // Foreseen branch drew a 4 and transferred it to Bob!
    const bobHandAfter = done.match.committed.piles[pileKey(Z.hand("bob"))]!.cards;
    expect(bobHandAfter.length).toBe(bobHandBefore + 1);
    expect(rs.cards.get(bobHandAfter[bobHandAfter.length - 1]!)!.age).toBe(4);
  });

  test("E030: echo -> dogma scopeData handoff per actor (including sharing opponent) + achieve on 3 / return on 4", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin()]);
    const { state, wrap } = playingMatch(rs);
    // Give both Alice and Bob equal crowns so Bob shares E030!
    place(state, "E030", Z.board("alice", "green")); // 1 crown, bonus 3
    place(state, "B003", Z.board("bob", "red")); // 1 crown
    place(state, "B009", Z.board("bob", "green")); // Bob's top green (age 1)
    // Give Alice enough score to achieve top green (age 3 -> cost 15): score cards totaling 15.
    place(state, "B056", Z.score("alice")); // age 6
    place(state, "B066", Z.score("alice")); // age 7
    place(state, "B016", Z.score("alice")); // age 2 -> 6+7+2 = 15 (+ bonus 3 = 18 >= 15)
    // Alice has unique highest top 3 (E030) -> draws from echoesDeck(3); Bob has tied top 1s (B003 & B009) -> draws from base deck(4)!
    place(state, "B026", EZ.deck(3), "top"); // red age 3
    place(state, "B036", Z.deck(4), "top"); // red age 4

    // Step 1: Bob echo chooses "4" (draws B036)
    let res = submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "green" });
    expect(res.outcome.status).toBe("pending");
    expect(res.match.open!.pending.seat).toBe("bob");
    expect(res.match.open!.pending.prompt).toBe("E030.echo_draw_age");

    // Step 2: Alice echo chooses "3" (draws B026)
    res = answer(rs, res.match, "bob", ["4"]);
    expect(res.outcome.status).toBe("pending");
    expect(res.match.open!.pending.seat).toBe("alice");
    expect(res.match.open!.pending.prompt).toBe("E030.echo_draw_age");

    // Step 3: Bob dogma chooses to meld B036 (value 4) -> returns Bob's top green B009!
    res = answer(rs, res.match, "alice", ["3"]);
    expect(res.outcome.status).toBe("pending");
    expect(res.match.open!.pending.seat).toBe("bob");
    expect(res.match.open!.pending.prompt).toBe("E030.meld_echo_card");
    expect(res.match.open!.pending.options.map((o) => o.id)).toEqual(["B036"]);

    // Step 4: Alice dogma chooses to meld B026 (value 3) -> achieves Alice's top green E030!
    res = answer(rs, res.match, "bob", ["B036"]);
    expect(res.outcome.status).toBe("pending");
    expect(res.match.open!.pending.seat).toBe("alice");
    expect(res.match.open!.pending.prompt).toBe("E030.meld_echo_card");
    expect(res.match.open!.pending.options.map((o) => o.id)).toEqual(["B026"]);

    res = answer(rs, res.match, "alice", ["B026"]);
    expect(res.outcome.status).toBe("committed");

    // Verify Bob returned B009 to deck(1) and Alice achieved E030 into achievements(alice, 3)!
    expect(res.match.committed.piles[pileKey(Z.board("bob", "green"))]!.cards).toEqual([]);
    expect(res.match.committed.piles[pileKey(Z.deck(1))]!.cards[0]).toBe("B009");
    expect(res.match.committed.piles[pileKey(Z.achievements("alice", 3))]!.cards).toContain("E030");
  });

  test("E032: echo drawAndForeshadow, return bonus forecast -> score bonus+1, foreseen cross-seat foreshadow (full & capacity-clamped) with zero leak", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin()]);
    const { state, wrap } = playingMatch(rs, ["alice", "bob", "cara"]);
    const oracle = new ForecastLeakOracle(rs, ["alice", "bob", "cara"]);

    // Alice splays red UP -> forecastLimit = 2.
    place(state, "B001", Z.board("alice", "red"));
    place(state, "B002", Z.board("alice", "red"));
    setSplay(state, "alice", "red", "up");
    // Alice has E032 (age 3, bonus 4) in forecast, plus E010 (age 1, bonus 1) in forecast.
    // Alice will meld age-4 B036 from hand -> promotes E032 (leaving E010 in forecast, size 1).
    place(state, "B036", Z.hand("alice"));
    place(state, "E032", EZ.forecast("alice"));
    place(state, "E010", EZ.forecast("alice"));
    // Put E043 on top of echoesDeck(4) so E032's echo draws & foreshadows E043 (forecast size -> 2 = full).
    place(state, "E043", EZ.deck(4), "top");
    // Bob has 3 cards in forecast -> exceeds Alice's remaining capacity (1 after returning E043)!
    place(state, "B003", EZ.forecast("bob"));
    place(state, "B016", EZ.forecast("bob"));
    place(state, "E030", EZ.forecast("bob"));

    oracle.observeState(state);

    // 1. Meld B036 -> promote E032 -> yes to foreseenDogma
    let res = submit(rs, wrap(state), { type: "meld", seat: "alice", card: "B036" });
    expect(res.outcome.status).toBe("pending");
    expect(res.match.open!.pending.prompt).toBe("echoes.promote");
    oracle.assertClean(res.match.open!.previewState as KernelState, res.match, outcomeEvents(res.outcome), "e032-promote");

    res = answer(rs, res.match, "alice", ["E032"]);
    expect(res.outcome.status).toBe("pending");
    expect(res.match.open!.pending.prompt).toBe("echoes.foreseen_dogma:E032");
    oracle.assertClean(res.match.open!.previewState as KernelState, res.match, outcomeEvents(res.outcome), "e032-foreseen");

    // 2. E032 echo drew E043 into Alice's forecast (now [E010, E043]); ordinal 1 prompts to return bonus card from forecast.
    res = answer(rs, res.match, "alice", ["yes"]);
    expect(res.outcome.status).toBe("pending");
    expect(res.match.open!.pending.prompt).toBe("E032.return_bonus_forecast");
    oracle.assertClean(res.match.open!.previewState as KernelState, res.match, outcomeEvents(res.outcome), "e032-return-bonus");

    // 3. Return E043 (bonus 4) -> draws & scores a 5; now Alice's forecast has [E010] (remaining capacity = 1 vs Bob's 3!).
    // Ordinal 2 (foreseen) prompts Alice with index+back-info options ONLY (zero Bob card IDs!).
    res = answer(rs, res.match, "alice", ["E043"]);
    expect(res.outcome.status).toBe("pending");
    expect(res.match.open!.pending.prompt).toBe("E032.foreshadow_opponent_cards");
    const opts = res.match.open!.pending.options.map((o) => o.id);
    expect(opts).toEqual(["0_base_1", "1_base_2", "2_echoes_3"]);
    expect(res.match.open!.pending.min).toBe(1);
    expect(res.match.open!.pending.max).toBe(1);
    oracle.assertClean(res.match.open!.previewState as KernelState, res.match, outcomeEvents(res.outcome), "e032-cross-seat-prompt");

    // 4. Alice picks option "2_echoes_3" (E030) -> moves directly from Bob's forecast to Alice's forecast!
    res = answer(rs, res.match, "alice", ["2_echoes_3"]);
    expect(res.outcome.status).toBe("committed");
    oracle.assertClean(res.match.committed, res.match, outcomeEvents(res.outcome), "e032-committed");

    expect(res.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toEqual(["E010", "E030"]);
    expect(res.match.committed.piles[pileKey(EZ.forecast("bob"))]!.cards).toEqual(["B003", "B016"]);
    // Returning E043 (bonus 4) drew & scored a 5:
    const aliceScore = res.match.committed.piles[pileKey(Z.score("alice"))]!.cards;
    expect(aliceScore.some((id) => rs.cards.get(id)!.age === 5)).toBe(true);
    // Cara (third seat) and spectator never learned Bob's untouched forecast cards OR Alice's forecast cards!
    expect(oracle.everKnown.get("cara")!.has("B003")).toBe(false);
    expect(oracle.everKnown.get("cara")!.has("E030")).toBe(false);
    expect(oracle.everKnown.get(null)!.has("E030")).toBe(false);

    // Full-transfer branch: when Bob's forecast fits within Alice's remaining capacity (none splay -> cap 5),
    // all of Bob's forecast cards transfer directly without prompting for index options!
    const gFull = playingMatch(rs, ["alice", "bob", "cara"]);
    const oracleFull = new ForecastLeakOracle(rs, ["alice", "bob", "cara"]);
    place(gFull.state, "B036", Z.hand("alice"));
    place(gFull.state, "E032", EZ.forecast("alice"));
    place(gFull.state, "E043", EZ.deck(4), "top");
    place(gFull.state, "B003", EZ.forecast("bob"));
    place(gFull.state, "B016", EZ.forecast("bob"));
    oracleFull.observeState(gFull.state);

    let rFull = submit(rs, gFull.wrap(gFull.state), { type: "meld", seat: "alice", card: "B036" });
    expect(rFull.outcome.status).toBe("pending");
    expect(rFull.match.open!.pending.prompt).toBe("echoes.foreseen_dogma:E032");
    rFull = answer(rs, rFull.match, "alice", ["yes"]);
    expect(rFull.outcome.status).toBe("pending");
    expect(rFull.match.open!.pending.prompt).toBe("E032.return_bonus_forecast");
    // Decline returning bonus card -> Alice has [E043] (remaining cap 4 >= Bob's 2) -> auto-transfers both without prompt!
    rFull = answer(rs, rFull.match, "alice", []);
    expect(rFull.outcome.status).toBe("committed");
    oracleFull.assertClean(rFull.match.committed, rFull.match, outcomeEvents(rFull.outcome), "e032-full-transfer");
    expect(rFull.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toEqual(["E043", "B003", "B016"]);
    expect(rFull.match.committed.piles[pileKey(EZ.forecast("bob"))]!.cards).toEqual([]);
    expect(oracleFull.everKnown.get("cara")!.has("B003")).toBe(false);
    expect(oracleFull.everKnown.get(null)!.has("B016")).toBe(false);

    // Full-forecast guard in 3-seat game: when Alice's forecast is already at capacity (aslant cap 1) and both
    // opponents have cards in forecast, declining E032's bonus return skips choose_opponent cleanly (no pointless prompt).
    const gCap = playingMatch(rs, ["alice", "bob", "cara"]);
    place(gCap.state, "B001", Z.board("alice", "red"));
    place(gCap.state, "B002", Z.board("alice", "red"));
    setSplay(gCap.state, "alice", "red", "aslant"); // cap = 1
    place(gCap.state, "B036", Z.hand("alice"));
    place(gCap.state, "E032", EZ.forecast("alice"));
    place(gCap.state, "E010", EZ.forecast("alice")); // remains after promoting E032 -> forecast full (1/1)!
    place(gCap.state, "B003", EZ.forecast("bob"));
    place(gCap.state, "B016", EZ.forecast("cara"));
    let rCap = submit(rs, gCap.wrap(gCap.state), { type: "meld", seat: "alice", card: "B036" });
    expect(rCap.outcome.status).toBe("pending");
    rCap = answer(rs, rCap.match, "alice", ["E032"]);
    expect(rCap.outcome.status).toBe("pending");
    rCap = answer(rs, rCap.match, "alice", ["yes"]);
    expect(rCap.outcome.status).toBe("pending");
    expect(rCap.match.open!.pending.prompt).toBe("E032.return_bonus_forecast");
    rCap = answer(rs, rCap.match, "alice", []); // decline -> forecast stays full -> commits without choose_opponent!
    expect(rCap.outcome.status).toBe("committed");
    expect(rCap.match.committed.piles[pileKey(EZ.forecast("bob"))]!.cards).toEqual(["B003"]);
    expect(rCap.match.committed.piles[pileKey(EZ.forecast("cara"))]!.cards).toEqual(["B016"]);
  });

  test("E038: echo transfers 5 from forecast to hand, draws+foreshadows board bonus+2, returns all forecast claiming echoes-destiny on blue", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin()]);
    const { state, wrap } = playingMatch(rs);
    place(state, "E038", Z.board("alice", "yellow"));
    place(state, "B046", EZ.forecast("alice")); // value 5 -> transferred to hand by echo
    place(state, "B010", EZ.forecast("alice")); // blue card in forecast
    place(state, "E030", Z.board("bob", "green")); // bonus 3 on Bob's board -> drawAndForeshadow(5)

    const p1 = submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "yellow" });
    expect(p1.outcome.status).toBe("pending");
    expect(p1.match.open!.pending.prompt).toBe("E038.return_all_forecast");
    const p2 = answer(rs, p1.match, "alice", ["yes"]);
    expect(p2.outcome.status).toBe("pending");
    expect(p2.match.open!.pending.prompt).toBe("E038.return_forecast_order");
    const fcCards = p2.match.open!.pending.options.map((o) => o.id);
    expect(fcCards).toContain("B010");
    expect(fcCards).toHaveLength(2); // B010 + newly foreshadowed 5
    const done = answer(rs, p2.match, "alice", fcCards);
    expect(done.outcome.status).toBe("committed");

    expect(done.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain("B046");
    expect(done.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toEqual([]);
    expect((done.match.committed.store.specials as Record<Seat, string[]>).alice).toContain("echoes-destiny");
  });

  test("E043: echo drawAndForeshadow(5), places forecast card on top of deck, exchanges remaining forecast with standard achievements, and junks 5 deck", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin()]);
    const { state, wrap } = playingMatch(rs);
    const oracle = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(state, "E043", Z.board("alice", "blue"));
    place(state, "B001", EZ.forecast("alice")); // age 1
    place(state, "B016", EZ.forecast("alice")); // age 2
    place(state, "E046", EZ.deck(5), "top"); // populated Echoes 5 deck
    const pool1Before = state.piles[pileKey(Z.pool(1))]!.cards[0]!;
    const pool2Before = state.piles[pileKey(Z.pool(2))]!.cards[0]!;
    oracle.observeState(state);

    // E043 echo draws & foreshadows an Echoes 5 (E046 from populated echoesDeck(5)).
    const p1 = submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "blue" });
    expect(p1.outcome.status).toBe("pending");
    expect(p1.match.open!.pending.prompt).toBe("E043.place_on_deck");
    // Place E046 on top of echoesDeck(5), leaving [B001, B016] in forecast.
    const p2 = answer(rs, p1.match, "alice", ["E046"]);
    expect(p2.outcome.status).toBe("pending");
    expect(p2.match.open!.pending.prompt).toBe("E043.choose_achievements_exchange");
    // Pool options must be age_idx only (zero hidden achievement card IDs!).
    expect(p2.match.open!.pending.options.every((o) => /^\d+_\d+$/.test(o.id))).toBe(true);
    oracle.assertClean(p2.match.open!.previewState as KernelState, p2.match, outcomeEvents(p2.outcome), "e043-pool-choice");

    const done = answer(rs, p2.match, "alice", ["1_0", "2_0"]);
    expect(done.outcome.status).toBe("committed");
    oracle.assertClean(done.match.committed, done.match, outcomeEvents(done.outcome), "e043-done");

    // E046 placed on top of echoesDeck(5) then junked with deck(5) & echoesDeck(5); B001 & B016 moved to pool(1) & pool(2); pool1Before & pool2Before moved to forecast!
    expect(done.match.committed.piles[pileKey(Z.pool(1))]!.cards).toEqual(["B001"]);
    expect(done.match.committed.piles[pileKey(Z.pool(2))]!.cards).toEqual(["B016"]);
    expect(done.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toEqual([pool1Before, pool2Before]);
    expect(done.match.committed.piles[pileKey(Z.deck(5))]!.cards).toEqual([]);
    expect(done.match.committed.piles[pileKey(EZ.deck(5))]!.cards).toEqual([]);
    expect(done.match.committed.piles[pileKey(Z.junk(5))]!.cards).toContain("E046");
  });

  test("E114: own-turn top-card borrow + superExecute with echo stack + resumeAfter restore (both still-top and moved-during-superExecute)", () => {
    const ext = makeTestPlugin({
      cards: [
        syntheticCard({
          id: "T090",
          color: "red",
          featuredIcon: "castle",
          slots: { topLeft: "hex", bottomLeft: "castle", bottomCenter: "castle", bottomRight: "echo" },
          effects: [{ ordinal: 0, kind: "echo" }, { ordinal: 1, kind: "non_demand" }],
        }),
        syntheticCard({
          id: "T091",
          color: "red",
          featuredIcon: "castle",
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
        syntheticCard({
          id: "T092",
          color: "red",
          featuredIcon: "castle",
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
      ],
      store: [{ id: "log", scope: "shared", visibility: "all", initial: [] }],
      ops: {
        appendLog(ctx: any, args: { entry: string }) {
          ctx.setStore("log", [...(ctx.store("log") as string[]), args.entry]);
        },
      },
      effects: {
        T090: [
          (c) => c.op("appendLog", { entry: `T090.echo:${c.me}` }),
          (c) => c.op("appendLog", { entry: `T090.dogma:${c.me}` }),
        ],
        T091: [
          // Leaves itself on top of board -> E114 restores T091 back to Bob!
          (c) => c.op("appendLog", { entry: `T091.dogma:${c.me}` }),
        ],
        T092: [
          // Scores itself from board_top -> no longer top card -> E114 does NOT restore T092 to Bob!
          (c) => {
            c.op("appendLog", { entry: `T092.dogma:${c.me}` });
            if (c.me === c.activator) c.score(c.me, "T092", "board_top");
          },
        ],
      },
    });
    const rs = loadRuleset([basePlugin(), echoesPlugin(), ext]);

    // Case A: Still top after superExecute -> Alice borrows Bob's T091 onto Alice's splayed-left red pile (with T090 under it!),
    // super-executes T091 (firing T090's echo first!), then restores T091 back to Bob's red pile!
    const gA = playingMatch(rs);
    place(gA.state, "E114", Z.board("alice", "purple"));
    place(gA.state, "T090", Z.board("alice", "red"));
    place(gA.state, "B001", Z.board("alice", "red"));
    setSplay(gA.state, "alice", "red", "left");
    place(gA.state, "T091", Z.board("bob", "red"));

    let resA = submit(rs, gA.wrap(gA.state), { type: "dogma", seat: "alice", color: "purple" });
    expect(resA.outcome.status).toBe("pending");
    expect(resA.match.open!.pending.prompt).toBe("E114.transfer_top");
    resA = answer(rs, resA.match, "alice", ["T091"]); // auto-picks T091 as sole non-E114 top card on Alice's board!
    expect(resA.outcome.status).toBe("committed");
    // T090's echo ran before T091's dogma, and T091 was restored back to Bob's board!
    expect(resA.match.committed.store.log).toEqual(["T090.echo:alice", "T091.dogma:alice"]);
    expect(resA.match.committed.piles[pileKey(Z.board("bob", "red"))]!.cards).toEqual(["T091"]);
    expect(resA.match.committed.piles[pileKey(Z.board("alice", "red"))]!.cards).toEqual(["T090", "B001"]);

    // Case B: Moved during superExecute -> T092 scores itself, so E114 does NOT restore T092 to Bob!
    const gB = playingMatch(rs);
    place(gB.state, "E114", Z.board("alice", "purple"));
    place(gB.state, "T092", Z.board("bob", "red"));
    let resB = submit(rs, gB.wrap(gB.state), { type: "dogma", seat: "alice", color: "purple" });
    expect(resB.outcome.status).toBe("pending");
    resB = answer(rs, resB.match, "alice", ["T092"]);
    expect(resB.outcome.status).toBe("committed");
    expect(resB.match.committed.piles[pileKey(Z.score("alice"))]!.cards).toContain("T092");
    expect(resB.match.committed.piles[pileKey(Z.board("bob", "red"))]!.cards).toEqual([]);

    // Case C: Off-turn sharing of E114 does nothing (isMyTurn guard).
    const gC = playingMatch(rs);
    place(gC.state, "E114", Z.board("alice", "purple")); // 2 person icons
    place(gC.state, "B001", Z.board("bob", "red"));
    // Give Bob an E114-like sharing opportunity by putting a 2-person card on Bob's board? E114 is unique, so
    // verify directly that Bob (when it is Alice's turn) cannot borrow when sharing via a synthetic 2-person card.
    const extPerson = makeTestPlugin({
      cards: [
        syntheticCard({
          id: "TP01",
          color: "blue",
          slots: { topLeft: "hex", bottomLeft: "person", bottomCenter: "person", bottomRight: "person" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
      ],
      effects: { TP01: [() => {}] },
    });
    const rsC = loadRuleset([basePlugin(), echoesPlugin(), extPerson]);
    const gC2 = playingMatch(rsC);
    place(gC2.state, "E114", Z.board("alice", "purple"));
    place(gC2.state, "TP01", Z.board("bob", "blue")); // 3 person icons >= Alice's 2 -> Bob shares E114!
    // Bob's turn check fails -> Bob gets NO transfer prompt; Alice (active turn) gets E114.transfer_top!
    const resC = submit(rsC, gC2.wrap(gC2.state), { type: "dogma", seat: "alice", color: "purple" });
    expect(resC.outcome.status).toBe("pending");
    expect(resC.match.open!.pending.seat).toBe("alice");
    expect(resC.match.open!.pending.prompt).toBe("E114.transfer_top");
  });

  test("B2c cleanup regressions: E114 filters out 0-effect top cards and base.runDogma rejects color/card mismatch with INVALID_COLOR", () => {
    const ext = makeTestPlugin({
      cards: [
        syntheticCard({
          id: "T095",
          color: "blue",
          effects: [],
        }),
        syntheticCard({
          id: "T096",
          color: "red",
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
        syntheticCard({
          id: "T097",
          color: "green",
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
      ],
      ops: {
        badRunDogma(ctx: Ctx, args: { seat: Seat; color: string; card: CardId }) {
          ctx.invoke("base", "runDogma", args);
        },
      },
      effects: {
        T096: [
          (c) => {
            c.draw(c.me, 1);
          },
        ],
        T097: [
          (c) => {
            // B001 is red, pass color "blue" -> must reject with INVALID_COLOR!
            c.op("badRunDogma", { seat: c.me, color: "blue", card: "B001" });
          },
        ],
      },
    });
    const rs = loadRuleset([basePlugin(), echoesPlugin(), ext]);

    // 1. E114 excludes 0-effect T095 from eligibleSuper: Alice has E114 (purple), T095 (blue, 0-effect), and T096 (red, 1-effect).
    // After borrowing T095 (already on Alice's board), T096 is the SOLE eligibleSuper -> auto-super-executed with no super_execute_top prompt!
    const g1 = playingMatch(rs);
    place(g1.state, "E114", Z.board("alice", "purple"));
    place(g1.state, "T095", Z.board("alice", "blue"));
    place(g1.state, "T096", Z.board("alice", "red"));
    const handBefore = g1.state.piles[pileKey(Z.hand("alice"))]!.cards.length;
    let res1 = submit(rs, g1.wrap(g1.state), { type: "dogma", seat: "alice", color: "purple" });
    expect(res1.outcome.status).toBe("pending");
    expect(res1.match.open!.pending.prompt).toBe("E114.transfer_top");
    res1 = answer(rs, res1.match, "alice", ["T095"]);
    expect(res1.outcome.status).toBe("committed");
    expect(res1.match.committed.piles[pileKey(Z.hand("alice"))]!.cards.length).toBe(handBefore + 1);

    // 2. base.runDogma rejects color !== card.color with INVALID_COLOR.
    const g2 = playingMatch(rs);
    place(g2.state, "T097", Z.board("alice", "green"));
    const res2 = submit(rs, g2.wrap(g2.state), { type: "dogma", seat: "alice", color: "green" });
    expect(res2.outcome.status).toBe("rejected");
    if (res2.outcome.status === "rejected") {
      expect(res2.outcome.error.code).toBe("INVALID_COLOR");
    }
  });
});
