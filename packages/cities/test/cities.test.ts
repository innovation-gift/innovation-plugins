import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { basePlugin } from "@innovation/base";
import { CARD_SDK_CODE_HASH, effectHandler, Z, type Splay, type TurnState } from "@innovation/card-sdk";
import { computePluginCodeHash } from "@innovation/card-sdk/tooling";
import {
  answer,
  hashData,
  loadRuleset,
  matchLegal,
  pileKey,
  startMatch,
  submit,
  validateAction,
  type Action,
  type CardId,
  type ConfigLayer,
  type Ctx,
  type KernelState,
  type MatchRecord,
  type NativePluginBundle,
  type OpCtx,
  type PileRef,
  type Ruleset,
  type Seat,
} from "@innovation/engine";
import { CITIES_CARD_DATA, citiesPlugin, CZ } from "../src/index.ts";

// ---------------------------------------------------------------------------
// Test harness & state rig helpers
// ---------------------------------------------------------------------------

interface RigSpec {
  hands?: Partial<Record<Seat, CardId[]>>;
  boards?: Partial<Record<Seat, Partial<Record<string, { cards: CardId[]; splay?: Splay }>>>>;
  scores?: Partial<Record<Seat, CardId[]>>;
  deckTop?: Record<number, CardId[]>;
  deckExact?: Record<number, CardId[]>;
  citiesDeckExact?: Record<number, CardId[]>;
  emptyCitiesDecks?: number[];
  emptyBaseDecks?: number[];
  clearPool?: number[];
}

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

function applyRig(rs: Ruleset, match: MatchRecord, spec: RigSpec): MatchRecord {
  const state = cloneState(match);
  const deckOf = (id: CardId): PileRef => {
    const rec = rs.cards.get(id) as unknown as { set: string; age: number };
    return rec.set === "cities" ? CZ.deck(rec.age) : Z.deck(rec.age);
  };

  for (const [seat, cards] of Object.entries(spec.hands ?? {})) {
    const ref = Z.hand(seat);
    for (const existing of [...ensurePile(state, ref).cards]) place(state, existing, deckOf(existing), "bottom");
    for (const id of cards ?? []) place(state, id, ref, "top");
  }
  for (const [seat, cards] of Object.entries(spec.scores ?? {})) {
    const ref = Z.score(seat);
    for (const existing of [...ensurePile(state, ref).cards]) place(state, existing, deckOf(existing), "bottom");
    for (const id of cards ?? []) place(state, id, ref, "top");
  }
  for (const [seat, cols] of Object.entries(spec.boards ?? {})) {
    for (const [color, pile] of Object.entries(cols ?? {})) {
      const ref = Z.board(seat, color);
      for (const existing of [...ensurePile(state, ref).cards]) place(state, existing, deckOf(existing), "bottom");
      setSplay(state, seat, color, "none");
      for (const id of pile?.cards ?? []) place(state, id, ref, "top");
      if (pile?.splay) setSplay(state, seat, color, pile.splay);
    }
  }
  for (const age of spec.emptyBaseDecks ?? []) {
    const ref = Z.deck(age);
    for (const id of [...ensurePile(state, ref).cards]) place(state, id, Z.junk(age), "top");
  }
  for (const age of spec.emptyCitiesDecks ?? []) {
    const ref = CZ.deck(age);
    for (const id of [...ensurePile(state, ref).cards]) place(state, id, Z.junk(age), "top");
  }
  for (const [ageStr, cards] of Object.entries(spec.deckExact ?? {})) {
    const age = Number(ageStr);
    const ref = Z.deck(age);
    for (const id of [...ensurePile(state, ref).cards]) place(state, id, Z.junk(age), "top");
    for (const id of cards) place(state, id, ref, "top");
  }
  for (const [ageStr, cards] of Object.entries(spec.deckTop ?? {})) {
    const age = Number(ageStr);
    for (const id of cards) place(state, id, Z.deck(age), "top");
  }
  for (const [ageStr, cards] of Object.entries(spec.citiesDeckExact ?? {})) {
    const age = Number(ageStr);
    const ref = CZ.deck(age);
    for (const id of [...ensurePile(state, ref).cards]) place(state, id, Z.junk(age), "top");
    for (const id of cards) place(state, id, ref, "top");
  }
  for (const age of spec.clearPool ?? []) {
    const ref = Z.pool(age);
    for (const id of [...ensurePile(state, ref).cards]) place(state, id, Z.junk(age), "top");
  }
  return { committed: state, open: null };
}

function makeRigBundle(extra?: {
  onCustomEffect?: (c: Parameters<Parameters<typeof effectHandler>[0]>[0]) => void;
  onDemandEffect?: (c: Parameters<Parameters<typeof effectHandler>[0]>[0]) => void;
  onAbortEffect?: (c: Parameters<Parameters<typeof effectHandler>[0]>[0]) => void;
  onNoFeaturedEffect?: (c: Parameters<Parameters<typeof effectHandler>[0]>[0]) => void;
  onDrawIntercept?: () => void;
}): NativePluginBundle {
  return {
    manifest: {
      id: "rig",
      version: "0.1.0",
      engineApi: "^0.1",
      requires: ["base", "cities"],
      ops: [
        { id: "rigMeldNonAction", handler: "opRigMeldNonAction" },
        { id: "rigSplay", handler: "opRigSplay" },
        { id: "rigJunk", handler: "opRigJunk" },
        { id: "rigJunkHandRef", handler: "opRigJunkHandRef" },
        { id: "rigReturn", handler: "opRigReturn" },
        { id: "rigPlaceTop", handler: "opRigPlaceTop" },
        { id: "rigEliminate", handler: "opRigEliminate" },
        { id: "rigJunkDeck", handler: "opRigJunkDeck" },
      ],
      actions: [
        { id: "rigMeldNonAction", handler: "actRigMeldNonAction", validate: "allow" },
        { id: "rigSplay", handler: "actRigSplay", validate: "allow" },
        { id: "rigJunk", handler: "actRigJunk", validate: "allow" },
        { id: "rigJunkHandRef", handler: "actRigJunkHandRef", validate: "allow" },
        { id: "rigReturn", handler: "actRigReturn", validate: "allow" },
        { id: "rigPlaceTop", handler: "actRigPlaceTop", validate: "allow" },
        { id: "rigEliminate", handler: "actRigEliminate", validate: "allow" },
        { id: "rigJunkDeck", handler: "actRigJunkDeck", validate: "allow" },
        { id: "rigQuery", handler: "actRigQuery", validate: "allow" },
      ],
      ...(extra?.onDrawIntercept
        ? {
            interceptors: [
              { id: "rig.watchDraw", op: "draw", stage: "before" as const, handler: "beforeDraw" },
            ],
          }
        : {}),
    },
    cards: [
      {
        id: "T001",
        set: "rig",
        age: 1,
        value: 1,
        color: "purple",
        featuredIcon: null,
        slots: { topLeft: "hex", topRight: "bulb", bottomLeft: "bulb", bottomCenter: "bulb", bottomRight: "bulb" },
        effects: [{ ordinal: 0, kind: "non_demand" }],
        order: 0,
        alphaRank: 9001,
      },
      {
        id: "T002",
        set: "rig",
        age: 1,
        value: 1,
        color: "blue",
        featuredIcon: "bulb",
        slots: { topLeft: "hex", topRight: "bulb", bottomLeft: "bulb", bottomCenter: "bulb", bottomRight: "bulb" },
        effects: [{ ordinal: 0, kind: "non_demand" }],
        order: 1,
        alphaRank: 9002,
      },
      {
        id: "T003",
        set: "rig",
        age: 1,
        value: 1,
        color: "green",
        featuredIcon: "crown",
        slots: { topLeft: "hex", topRight: "crown", bottomLeft: "crown", bottomCenter: "crown", bottomRight: "crown" },
        effects: [
          { ordinal: 0, kind: "demand" },
          { ordinal: 1, kind: "non_demand" },
        ],
        order: 2,
        alphaRank: 9003,
      },
      {
        id: "T004",
        set: "rig",
        age: 1,
        value: 1,
        color: "yellow",
        featuredIcon: "crown",
        slots: { topLeft: "hex", topRight: "crown", bottomLeft: "crown", bottomCenter: "crown", bottomRight: "crown" },
        effects: [{ ordinal: 0, kind: "non_demand" }],
        order: 3,
        alphaRank: 9004,
      },
    ],
    handlers: {
      allow: () => null,
      beforeDraw: () => {
        extra?.onDrawIntercept?.();
        return null;
      },
      "card.T001.0": effectHandler((c) => {
        extra?.onNoFeaturedEffect?.(c);
      }),
      "card.T002.0": effectHandler((c) => {
        extra?.onCustomEffect?.(c);
      }),
      "card.T003.0": effectHandler((c) => {
        extra?.onDemandEffect?.(c);
      }),
      "card.T003.1": effectHandler((c) => {
        extra?.onCustomEffect?.(c);
      }),
      "card.T004.0": effectHandler((c) => {
        extra?.onAbortEffect?.(c);
      }),
      opRigMeldNonAction(ctx: OpCtx, args: { seat: Seat; card: CardId }) {
        ctx.op("meld", { seat: args.seat, card: args.card, from: "hand", fromAction: false });
      },
      actRigMeldNonAction(ctx: Ctx, action: { seat: Seat; card: CardId }) {
        ctx.op("rigMeldNonAction", { seat: action.seat, card: action.card });
      },
      opRigSplay(ctx: OpCtx, args: { seat: Seat; color: string; direction: Splay; actor?: Seat }) {
        ctx.op("splay", {
          seat: args.seat,
          color: args.color,
          direction: args.direction,
          ...(args.actor !== undefined ? { actor: args.actor } : {}),
        });
      },
      actRigSplay(ctx: Ctx, action: { targetSeat: Seat; color: string; direction: Splay; actor?: Seat }) {
        ctx.op("rigSplay", {
          seat: action.targetSeat,
          color: action.color,
          direction: action.direction,
          ...(action.actor !== undefined ? { actor: action.actor } : {}),
        });
      },
      opRigJunk(ctx: OpCtx, args: { seat?: Seat; card: CardId; from?: string }) {
        ctx.op("junk", {
          ...(args.seat !== undefined ? { seat: args.seat } : {}),
          card: args.card,
          ...(args.from !== undefined ? { from: args.from } : {}),
        });
      },
      actRigJunk(ctx: Ctx, action: { targetSeat?: Seat; card: CardId; from?: string }) {
        ctx.op("rigJunk", {
          ...(action.targetSeat !== undefined ? { seat: action.targetSeat } : {}),
          card: action.card,
          ...(action.from !== undefined ? { from: action.from } : {}),
        });
      },
      opRigJunkHandRef(ctx: OpCtx, args: { handSeat: Seat; card: CardId; seat?: Seat }) {
        // Explicit PileRef with optional mismatched `seat` arg to verify afterJunk prefers from.seat
        ctx.op("junk", {
          ...(args.seat !== undefined ? { seat: args.seat } : {}),
          card: args.card,
          from: Z.hand(args.handSeat),
        });
      },
      actRigJunkHandRef(ctx: Ctx, action: { handSeat: Seat; card: CardId; mismatchSeat?: Seat }) {
        ctx.op("rigJunkHandRef", {
          handSeat: action.handSeat,
          card: action.card,
          ...(action.mismatchSeat !== undefined ? { seat: action.mismatchSeat } : {}),
        });
      },
      opRigReturn(ctx: OpCtx, args: { seat: Seat; card: CardId }) {
        ctx.op("return", { seat: args.seat, card: args.card, from: "hand" });
      },
      actRigReturn(ctx: Ctx, action: { seat: Seat; card: CardId }) {
        ctx.op("rigReturn", { seat: action.seat, card: action.card });
      },
      opRigPlaceTop(ctx: OpCtx, args: { seat: Seat; card: CardId }) {
        ctx.op("placeOnTopOfDeck", { seat: args.seat, card: args.card, from: "hand" });
      },
      actRigPlaceTop(ctx: Ctx, action: { seat: Seat; card: CardId }) {
        ctx.op("rigPlaceTop", { seat: action.seat, card: action.card });
      },
      opRigEliminate(ctx: OpCtx, args: { seat: Seat }) {
        ctx.op("eliminate", { seat: args.seat });
      },
      actRigEliminate(ctx: Ctx, action: { target: Seat }) {
        ctx.op("rigEliminate", { seat: action.target });
      },
      opRigJunkDeck(ctx: OpCtx, args: { age: number; set?: string }) {
        ctx.op("junkDeck", { age: args.age, ...(args.set !== undefined ? { set: args.set } : {}) });
      },
      actRigJunkDeck(ctx: Ctx, action: { age: number; set?: string }) {
        ctx.op("rigJunkDeck", { age: action.age, ...(action.set !== undefined ? { set: action.set } : {}) });
      },
      actRigQuery(ctx: Ctx, action: { target: Seat }) {
        const score = ctx.query<number>("base.scoreTotal", { seat: action.target });
        const ach = ctx.query<number>("base.achievementCount", { seat: action.target });
        const ff = ctx.query<number>("cities.flagFountainCount", { seat: action.target });
        ctx.reject("QUERY_PROBE", { score, ach, ff });
      },
    },
  };
}

function startPlayingMatch(opts: {
  seats?: Seat[];
  seed?: number;
  rig?: NativePluginBundle;
  config?: ConfigLayer["config"];
  twoActions?: boolean;
} = {}) {
  const seats = opts.seats ?? ["alice", "bob"];
  const bundles: NativePluginBundle[] = [basePlugin(), citiesPlugin()];
  if (opts.rig) bundles.push(opts.rig);
  const rs = loadRuleset(bundles, {
    match: {
      config: {
        base: {
          setup: { firstPlayerRule: "host_first" },
          turn: { firstTurnActionRule: opts.twoActions ? "two_actions" : "official" },
          ...(opts.config?.base as Record<string, unknown> | undefined),
        },
        ...(opts.config?.cities ? { cities: opts.config.cities } : {}),
      },
    },
  });
  const { match: initial } = startMatch(rs, { matchId: `cities-test-${opts.seed ?? 1}`, seats, seed: opts.seed ?? 1 });
  const state = cloneState(initial);
  setTurn(state, {
    phase: "playing",
    active: 0,
    actionsRemaining: opts.twoActions ? 2 : 1,
    turnNumber: 1,
    turnsStarted: 1,
  });
  return { rs, match: { committed: state, open: null } as MatchRecord };
}

function probeQueries(rs: Ruleset, match: MatchRecord, seat: Seat) {
  const res = submit(rs, match, { type: "rigQuery", seat: "alice", target: seat });
  expect(res.outcome.status).toBe("rejected");
  if (res.outcome.status !== "rejected") throw new Error("expected probe rejection");
  expect(res.outcome.error.code).toBe("QUERY_PROBE");
  return res.outcome.error.params as { score: number; ach: number; ff: number };
}

// ---------------------------------------------------------------------------
// 1. Supply, codeHash, & zero-effect contracts
// ---------------------------------------------------------------------------

describe("Phase B3 — @innovation/cities supply, codeHash, and zero-effect contracts", () => {
  test("codeHash binds CARD_SDK_CODE_HASH and packages/cities/src and alters ruleset.hash", () => {
    const citiesSrcDir = join(import.meta.dir, "../src");
    const expected = computePluginCodeHash(citiesSrcDir, "cities", CARD_SDK_CODE_HASH);
    expect(citiesPlugin().codeHash).toBe(expected);

    const rs1 = loadRuleset([basePlugin(), citiesPlugin()]);
    const rs2 = loadRuleset([basePlugin(), { ...citiesPlugin(), codeHash: "0".repeat(64) }]);
    expect(rs1.hash).not.toBe(rs2.hash);
  });

  test("spawns all 115 Cities across Ages 1–11 (15 in Age 1, 10 in Ages 2–11), never deals or standard-draws Cities, and routes return/placeOnTopOfDeck to citiesDeck", () => {
    const rig = makeRigBundle();
    const rs = loadRuleset([basePlugin(), citiesPlugin(), rig], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" } } } },
    });
    const started = startMatch(rs, { matchId: "cities-supply", seats: ["alice", "bob"], seed: 42 });
    let match = started.match;

    let total = 0;
    for (let age = 1; age <= 11; age++) {
      const count = match.committed.piles[pileKey(CZ.deck(age))]?.cards.length ?? 0;
      expect(count).toBe(age === 1 ? 15 : 10);
      total += count;
    }
    expect(total).toBe(115);
    expect(CITIES_CARD_DATA.cards).toHaveLength(115);

    // Target bumped by +1 (2p base 6 -> 7)
    expect(match.committed.store.target).toBe(7);

    // Special pool includes all 5 Cities specials
    const pool = match.committed.store.specialPool as string[];
    for (const id of ["cities-tradition", "cities-repute", "cities-fame", "cities-glory", "cities-victory"]) {
      expect(pool).toContain(id);
    }

    // Starting hands have zero Cities
    for (const seat of ["alice", "bob"]) {
      const hand = match.committed.piles[pileKey(Z.hand(seat))]!.cards;
      expect(hand.every((id) => !id.startsWith("C"))).toBe(true);
    }

    // Initial melds do not trigger icons or City draw
    for (const seat of ["alice", "bob"]) {
      const card = match.committed.piles[pileKey(Z.hand(seat))]!.cards[0]!;
      match = submit(rs, match, { type: "initial_meld", seat, card }).match;
    }
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards.every((id) => !id.startsWith("C"))).toBe(true);

    // Standard Draw action draws from base deck, never citiesDeck
    const cities1Before = match.committed.piles[pileKey(CZ.deck(1))]!.cards.length;
    match = submit(rs, match, { type: "draw", seat: "alice" }).match;
    expect(match.committed.piles[pileKey(CZ.deck(1))]!.cards.length).toBe(cities1Before);
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards.every((id) => !id.startsWith("C"))).toBe(true);

    // return and placeOnTopOfDeck route City cards back to citiesDeck
    match = applyRig(rs, match, { hands: { alice: ["C001", "C007"] } });
    const rRet = submit(rs, match, { type: "rigReturn", seat: "alice", card: "C001" });
    expect(rRet.outcome.status).toBe("committed");
    match = rRet.match;
    expect(match.committed.piles[pileKey(CZ.deck(1))]!.cards[0]).toBe("C001");

    const rTop = submit(rs, match, { type: "rigPlaceTop", seat: "alice", card: "C007" });
    expect(rTop.outcome.status).toBe("committed");
    match = rTop.match;
    const deck1 = match.committed.piles[pileKey(CZ.deck(1))]!.cards;
    expect(deck1[deck1.length - 1]).toBe("C007");
  });

  test("zero-effect top City rejects dogma with NO_DOGMA_EFFECTS and selfExecute/superExecute/selfExecuteEffect no-op cleanly", () => {
    const results: Record<string, boolean> = {};
    const rig = makeRigBundle({
      onCustomEffect: (c) => {
        results.self = c.selfExecute(c.me, "C001");
        results.super = c.superExecute(c.me, "C001");
        results.selfEffect = c.selfExecuteEffect(c.me, "C001", 0);
      },
    });
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });
    match = applyRig(rs, match, {
      boards: {
        alice: {
          red: { cards: ["C001"] },
          blue: { cards: ["T002"] },
        },
      },
    });

    const val = validateAction(rs, match, { type: "dogma", seat: "alice", color: "red" });
    expect(val.ok).toBe(false);
    if (!val.ok) expect(val.error.code).toBe("NO_DOGMA_EFFECTS");
    const sub = submit(rs, match, { type: "dogma", seat: "alice", color: "red" });
    expect(sub.outcome.status).toBe("rejected");
    if (sub.outcome.status === "rejected") expect(sub.outcome.error.code).toBe("NO_DOGMA_EFFECTS");

    const legal = matchLegal(rs, match, "alice") as Action[];
    expect(legal.some((a) => a.type === "dogma" && a.color === "red")).toBe(false);

    const exec = submit(rs, match, { type: "dogma", seat: "alice", color: "blue" });
    expect(exec.outcome.status).toBe("committed");
    expect(results).toEqual({ self: false, super: false, selfEffect: false });
  });
});

// ---------------------------------------------------------------------------
// 2. All Icon Meld Triggers (topCenter -> bottomCenter)
// ---------------------------------------------------------------------------

describe("Phase B3 — @innovation/cities meld icon triggers", () => {
  test("plus (C001), double plus (C039), uplift (C007), and topCenter->bottomCenter order (C036 plus then uplift)", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });

    match = applyRig(rs, match, {
      hands: { alice: ["C001", "C007"] },
      boards: { alice: { red: { cards: ["B001"] }, yellow: { cards: ["B005"] }, green: { cards: ["B009"] } } },
      deckTop: { 2: ["B016"], 3: ["B026"], 5: ["B046", "B047"], 6: ["B056"] },
    });

    // C001 (Age 1 red, topCenter: plus) -> draws Age 2 (B016)
    match = submit(rs, match, { type: "meld", seat: "alice", card: "C001" }).match;
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain("B016");

    // C007 (Age 1 green, topCenter: uplift) -> junks Age 2 deck, draws Age 3 (B026)
    expect(match.committed.piles[pileKey(Z.deck(2))]!.cards.length).toBeGreaterThan(0);
    match = submit(rs, match, { type: "meld", seat: "alice", card: "C007" }).match;
    expect(match.committed.piles[pileKey(Z.deck(2))]!.cards.length).toBe(0);
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain("B026");

    // Pass bob's turn
    match = submit(rs, match, { type: "draw", seat: "bob" }).match;
    match = submit(rs, match, { type: "draw", seat: "bob" }).match;

    match = applyRig(rs, match, {
      hands: { alice: ["C039", "C036"] },
      deckTop: { 5: ["B048", "B049", "B050"], 6: ["B057"] },
    });

    // C039 (Age 4 yellow, topCenter: plus, bottomCenter: plus) -> draws TWO Age 5 cards (B050, B049)
    match = submit(rs, match, { type: "meld", seat: "alice", card: "C039" }).match;
    const handAfterC039 = match.committed.piles[pileKey(Z.hand("alice"))]!.cards;
    expect(handAfterC039).toContain("B050");
    expect(handAfterC039).toContain("B049");

    // C036 (Age 4 red, topCenter: plus, bottomCenter: uplift):
    // topCenter draws B048 from Age 5 BEFORE bottomCenter junks Age 5 and draws B057 from Age 6!
    match = submit(rs, match, { type: "meld", seat: "alice", card: "C036" }).match;
    const handAfterC036 = match.committed.piles[pileKey(Z.hand("alice"))]!.cards;
    expect(handAfterC036).toContain("B048");
    expect(handAfterC036).toContain("B057");
    expect(match.committed.piles[pileKey(Z.deck(5))]!.cards.length).toBe(0);
  });

  test("junk icon (C011, C095) junks standard achievement of card's age if available", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });
    match = applyRig(rs, match, {
      hands: { alice: ["C011", "C095"] },
      boards: { alice: { blue: { cards: ["B011"] }, purple: { cards: ["B014"] } } },
      clearPool: [9],
    });

    expect(match.committed.piles[pileKey(Z.pool(1))]!.cards.length).toBe(1);
    match = submit(rs, match, { type: "meld", seat: "alice", card: "C011" }).match;
    expect(match.committed.piles[pileKey(Z.pool(1))]!.cards.length).toBe(0);

    // C095 when age 9 achievement pool is already empty -> no-op, commits cleanly
    const res = submit(rs, match, { type: "meld", seat: "alice", card: "C095" });
    expect(res.outcome.status).toBe("committed");
  });

  test("splay_left/right/up and unsplay (C096, C107) — unsplay affects opponents only and never draws Cities for opponents", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ seats: ["alice", "bob", "cara"], rig, twoActions: true });
    match = applyRig(rs, match, {
      hands: { alice: ["C096", "C107"], bob: [], cara: [] },
      boards: {
        alice: { red: { cards: ["B001"] } },
        bob: { red: { cards: ["B002", "B003"], splay: "left" } },
        cara: { red: { cards: ["B016", "B017"], splay: "right" } },
      },
    });

    match = submit(rs, match, { type: "meld", seat: "alice", card: "C096" }).match;
    expect(match.committed.piles[pileKey(Z.board("bob", "red"))]!.attrs.splay).toBe("none");
    expect(match.committed.piles[pileKey(Z.board("cara", "red"))]!.attrs.splay).toBe("none");
    expect(match.committed.piles[pileKey(Z.board("alice", "red"))]!.attrs.splay).toBe("up");
    expect(match.committed.piles[pileKey(Z.hand("bob"))]!.cards).toEqual([]);
    expect(match.committed.piles[pileKey(Z.hand("cara"))]!.cards).toEqual([]);

    // Re-splay bob red and test C107 (Age 11 red, topCenter: unsplay only)
    match = applyRig(rs, match, { boards: { bob: { red: { cards: ["B002", "B003"], splay: "up" } } } });
    match = submit(rs, match, { type: "meld", seat: "alice", card: "C107" }).match;
    expect(match.committed.piles[pileKey(Z.board("bob", "red"))]!.attrs.splay).toBe("none");
    expect(match.committed.piles[pileKey(Z.board("alice", "red"))]!.attrs.splay).toBe("up");
    expect(match.committed.piles[pileKey(Z.hand("bob"))]!.cards).toEqual([]);
  });

  test("citySearch (C004 & C048): 0 matches, 1 unmatched auto-return, 2+ unmatched ordered return prompt with pre-reveal, short/empty deck without skipping, never invokes draw", () => {
    let drawCalls = 0;
    const rig = makeRigBundle({
      onDrawIntercept: () => {
        drawCalls++;
      },
    });
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });

    // Case A: C048 (Age 5 yellow, search crown). Deck 5 exact (bottom->top):
    // [B052 (no crown), B046 (no crown), B048 (no crown), B047 (crown), B049 (crown), B051 (no crown)]
    // Top 5 cards (top-down): B051 (no), B049 (yes), B047 (yes), B048 (no), B046 (no).
    match = applyRig(rs, match, {
      hands: { alice: ["C048", "C004"] }, // holding C004 suppresses City draw
      boards: { alice: { yellow: { cards: ["B005"] } } },
      deckExact: { 5: ["B052", "B046", "B048", "B047", "B049", "B051"] },
    });

    drawCalls = 0;
    const pendingRes = submit(rs, match, { type: "meld", seat: "alice", card: "C048" });
    expect(drawCalls).toBe(0);
    expect(pendingRes.outcome.status).toBe("pending");
    if (pendingRes.outcome.status !== "pending") throw new Error("expected pending return order");
    expect(pendingRes.outcome.pending.prompt).toBe("cities.search_return_order");
    expect(pendingRes.outcome.pending.ordered).toBe(true);
    expect(pendingRes.outcome.pending.min).toBe(3);
    expect(pendingRes.outcome.pending.max).toBe(3);
    expect(pendingRes.outcome.pending.options.map((o) => o.id).sort()).toEqual(["B046", "B048", "B051"]);

    // Verify all 5 inspected cards were revealed BEFORE prompting!
    const revealedCards = pendingRes.outcome.newEvents
      .filter((e) => e.type === "reveal")
      .map((e) => (e as { card: CardId }).card)
      .sort();
    expect(revealedCards).toEqual(["B046", "B047", "B048", "B049", "B051"]);

    const doneRes = answer(rs, pendingRes.match, "alice", ["B046", "B051", "B048"]);
    expect(doneRes.outcome.status).toBe("committed");
    expect(drawCalls).toBe(0);
    match = doneRes.match;
    const hand = match.committed.piles[pileKey(Z.hand("alice"))]!.cards;
    expect(hand).toContain("B047");
    expect(hand).toContain("B049");
    expect(match.committed.piles[pileKey(Z.deck(5))]!.cards).toEqual(["B048", "B051", "B046", "B052"]);

    // Case B: C004 (Age 1 yellow, search castle) with 0 matches / 1 unmatched -> auto-returns without prompting!
    match = applyRig(rs, match, {
      hands: { alice: ["C004", "C003"] },
      deckExact: { 1: ["B001", "B004"] }, // B004 has no castle
    });
    drawCalls = 0;
    const res1Unmatched = submit(rs, match, { type: "meld", seat: "alice", card: "C004" });
    expect(res1Unmatched.outcome.status).toBe("committed");
    expect(drawCalls).toBe(0);
    match = res1Unmatched.match;
    expect(match.committed.piles[pileKey(Z.deck(1))]!.cards).toEqual(["B004", "B001"]);

    // Pass bob's turn
    match = submit(rs, match, { type: "draw", seat: "bob" }).match;
    match = submit(rs, match, { type: "draw", seat: "bob" }).match;

    // Case C: Empty base deck 1 -> C003 (Age 1 search bulb) does NOT skip up to age 2 and does NOT invoke draw!
    match = applyRig(rs, match, {
      hands: { alice: ["C003", "C005"] },
      boards: { alice: { red: { cards: ["B001"] } } },
      emptyBaseDecks: [1],
    });
    const deck2Before = match.committed.piles[pileKey(Z.deck(2))]!.cards.length;
    drawCalls = 0;
    const resEmpty = submit(rs, match, { type: "meld", seat: "alice", card: "C003" });
    expect(resEmpty.outcome.status).toBe("committed");
    expect(drawCalls).toBe(0);
    expect(resEmpty.match.committed.piles[pileKey(Z.deck(2))]!.cards.length).toBe(deck2Before);

    // Case D: Short base deck (age 5 search with only 2 cards in deck 5: 1 match + 1 unmatched)
    match = applyRig(rs, resEmpty.match, {
      hands: { alice: ["C048", "C005"] },
      deckExact: { 5: ["B046", "B047"] }, // B047 (crown), B046 (no crown)
    });
    const deck6Before = match.committed.piles[pileKey(Z.deck(6))]!.cards.length;
    drawCalls = 0;
    const resShort = submit(rs, match, { type: "meld", seat: "alice", card: "C048" });
    expect(resShort.outcome.status).toBe("committed");
    expect(drawCalls).toBe(0);
    expect(resShort.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toContain("B047");
    expect(resShort.match.committed.piles[pileKey(Z.deck(5))]!.cards).toEqual(["B046"]);
    expect(resShort.match.committed.piles[pileKey(Z.deck(6))]!.cards.length).toBe(deck6Before);
  });

  test("non-action melds (fromAction: false) do NOT trigger icons or City draw", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });
    match = applyRig(rs, match, {
      hands: { alice: ["C001"] },
      boards: { alice: { red: { cards: [] } } },
    });
    const deck2Before = match.committed.piles[pileKey(Z.deck(2))]!.cards.length;
    const cities1Before = match.committed.piles[pileKey(CZ.deck(1))]!.cards.length;
    const res = submit(rs, match, { type: "rigMeldNonAction", seat: "alice", card: "C001" });
    expect(res.outcome.status).toBe("committed");
    match = res.match;
    expect(match.committed.piles[pileKey(Z.deck(2))]!.cards.length).toBe(deck2Before);
    expect(match.committed.piles[pileKey(CZ.deck(1))]!.cards.length).toBe(cities1Before);
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 3. Draw-a-City Triggers
// ---------------------------------------------------------------------------

describe("Phase B3 — @innovation/cities Draw-a-City triggers & fallback", () => {
  test("meld onto empty color draws City when no City in hand and suppresses when holding a City", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });
    match = applyRig(rs, match, {
      hands: { alice: ["B001", "B005"] },
      boards: { alice: { red: { cards: [] }, yellow: { cards: [] }, blue: { cards: ["B021"] } } }, // drawAge = 2
    });

    const cities2Before = match.committed.piles[pileKey(CZ.deck(2))]!.cards.length;
    match = submit(rs, match, { type: "meld", seat: "alice", card: "B001" }).match;
    expect(match.committed.piles[pileKey(CZ.deck(2))]!.cards.length).toBe(cities2Before - 1);
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards.filter((id) => id.startsWith("C")).length).toBe(1);

    // Meld B005 onto empty yellow while already holding a City -> suppressed!
    match = submit(rs, match, { type: "meld", seat: "alice", card: "B005" }).match;
    expect(match.committed.piles[pileKey(CZ.deck(2))]!.cards.length).toBe(cities2Before - 1);
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards.filter((id) => id.startsWith("C")).length).toBe(1);
  });

  test("splay in new direction draws City; unsplay and failed splay do not; cross-seat actor draws City", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });
    match = applyRig(rs, match, {
      hands: { alice: [], bob: [] },
      boards: {
        alice: { red: { cards: ["B001", "B002"] } },
        bob: { blue: { cards: ["B011", "B012"] } },
      },
    });

    match = submit(rs, match, {
      type: "rigSplay",
      seat: "alice",
      targetSeat: "alice",
      color: "red",
      direction: "left",
    }).match;
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards.filter((id) => id.startsWith("C")).length).toBe(1);

    // Unsplay does NOT draw a City
    match = applyRig(rs, match, { hands: { alice: [] } });
    match = submit(rs, match, {
      type: "rigSplay",
      seat: "alice",
      targetSeat: "alice",
      color: "red",
      direction: "none",
    }).match;
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toEqual([]);

    // Cross-seat splay: alice splays bob's blue pile -> attributed to actor (alice), NOT bob!
    match = submit(rs, match, {
      type: "rigSplay",
      seat: "alice",
      targetSeat: "bob",
      color: "blue",
      direction: "right",
      actor: "alice",
    }).match;
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards.filter((id) => id.startsWith("C")).length).toBe(1);
    expect(match.committed.piles[pileKey(Z.hand("bob"))]!.cards).toEqual([]);
  });

  test("empty Cities age deck falls back to Base age deck, and triggers deck exhaustion when past maxAge", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });

    match = applyRig(rs, match, {
      hands: { alice: ["B001"] },
      boards: { alice: { red: { cards: [] }, blue: { cards: ["B031"] } } }, // drawAge = 3
      emptyCitiesDecks: [3],
      deckTop: { 3: ["B026"] },
    });

    match = submit(rs, match, { type: "meld", seat: "alice", card: "B001" }).match;
    expect(match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toEqual(["B026"]);

    match = applyRig(rs, match, {
      hands: { alice: ["B005"] },
      boards: { alice: { yellow: { cards: [] }, purple: { cards: ["B110"] } } }, // drawAge = 11
      emptyCitiesDecks: [11],
      emptyBaseDecks: [11],
    });

    const endRes = submit(rs, match, { type: "meld", seat: "alice", card: "B005" });
    expect(endRes.outcome.status).toBe("committed");
    expect(endRes.match.committed.status.finished).toBe(true);
    expect(endRes.match.committed.status.reason).toBe("deck_exhaustion");
  });
});

// ---------------------------------------------------------------------------
// 4. All 5 Event-Conditioned Special Achievements
// ---------------------------------------------------------------------------

describe("Phase B3 — @innovation/cities 5 event-conditioned special achievements", () => {
  test("Tradition, Repute, and Fame trigger ONLY on Meld action onto matching pre-existing splay", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });

    match = applyRig(rs, match, {
      hands: { alice: ["C027", "C060", "C088"] },
      boards: {
        alice: {
          red: { cards: ["B001", "B002"], splay: "left" },
          green: { cards: ["B009", "B010"], splay: "right" },
          yellow: { cards: ["B005", "B006"], splay: "up" },
        },
      },
    });

    // Non-action meld does NOT claim Tradition
    match = submit(rs, match, { type: "rigMeldNonAction", seat: "alice", card: "C027" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).not.toContain("cities-tradition");

    // Put C027 back in hand and meld via Meld action -> claims cities-tradition!
    match = applyRig(rs, match, {
      hands: { alice: ["C027", "C060", "C088"] },
      boards: { alice: { red: { cards: ["B001", "B002"], splay: "left" } } },
    });
    match = submit(rs, match, { type: "meld", seat: "alice", card: "C027" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).toContain("cities-tradition");

    // Meld C060 (splay_right green) onto right-splayed green -> claims cities-repute!
    match = submit(rs, match, { type: "meld", seat: "alice", card: "C060" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).toContain("cities-repute");

    // Pass bob's turn, then meld C088 (splay_up yellow) onto up-splayed yellow -> claims cities-fame!
    match = submit(rs, match, { type: "draw", seat: "bob" }).match;
    match = submit(rs, match, { type: "draw", seat: "bob" }).match;
    match = submit(rs, match, { type: "meld", seat: "alice", card: "C088" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).toContain("cities-fame");
  });

  test("Glory & Victory trigger on direct-from-hand junk (hand, omitted from, PileRef, Endorse) and NOT from board/score/junkDeck/eliminate", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ seats: ["alice", "bob", "cara"], rig, twoActions: true });

    // Junking C011 (junk icon) from board, score, eliminate, and junkDeck does NOT claim Glory
    match = applyRig(rs, match, {
      hands: { cara: ["C011"] },
      boards: { alice: { blue: { cards: ["C011"] } } },
    });
    match = submit(rs, match, { type: "rigJunk", seat: "alice", targetSeat: "alice", card: "C011", from: "board_top" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).not.toContain("cities-glory");

    match = applyRig(rs, match, { scores: { alice: ["C011"] } });
    match = submit(rs, match, { type: "rigJunk", seat: "alice", targetSeat: "alice", card: "C011", from: "score" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).not.toContain("cities-glory");

    match = applyRig(rs, match, { hands: { cara: ["C011"] } });
    match = submit(rs, match, { type: "rigEliminate", seat: "alice", target: "cara" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).cara).not.toContain("cities-glory");

    match = submit(rs, match, { type: "rigJunkDeck", seat: "alice", age: 1, set: "cities" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).not.toContain("cities-glory");
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).not.toContain("cities-victory");

    // Direct-from-hand via explicit PileRef WITHOUT seat arg -> claims Glory for alice!
    match = applyRig(rs, match, { hands: { alice: ["C011", "C007"] } });
    match = submit(rs, match, { type: "rigJunkHandRef", seat: "alice", handSeat: "alice", card: "C011" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).toContain("cities-glory");

    // Direct-from-hand via omitted `from` (defaults to hand) -> claims Victory for alice!
    match = submit(rs, match, { type: "rigJunk", seat: "alice", targetSeat: "alice", card: "C007" }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).toContain("cities-victory");

    // Endorse payment junking C011 from hand also claims Glory (tested in fresh match)
    const fresh = startPlayingMatch({ rig, twoActions: true });
    fresh.match = applyRig(fresh.rs, fresh.match, {
      hands: { alice: ["C011"] },
      boards: {
        alice: {
          blue: { cards: ["T002"] }, // featuredIcon: bulb
          red: { cards: ["C001"] }, // age 1 red city with bulb
        },
      },
    });
    const endRes = submit(fresh.rs, fresh.match, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      endorseCityColor: "red",
      endorseJunkCard: "C011",
    });
    expect(endRes.outcome.status).toBe("committed");
    expect((endRes.match.committed.store.specials as Record<Seat, string[]>).alice).toContain("cities-glory");
  });
});

// ---------------------------------------------------------------------------
// 5. Dynamic Flag & Fountain Achievements + Standalone Bonus Scoring
// ---------------------------------------------------------------------------

describe("Phase B3 — @innovation/cities Flag/Fountain dynamic achievements & standalone bonus scoring", () => {
  test("single fountain, double fountain (C106), covered bottomCenter fountain under up/aslant vs none/left/right, and Flag tie/outrank/cover/elimination", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ seats: ["alice", "bob", "cara"], rig, twoActions: true });

    // Single fountain C076 on top -> +1
    match = applyRig(rs, match, { boards: { alice: { red: { cards: ["C076"] } } } });
    expect(probeQueries(rs, match, "alice").ff).toBe(1);
    expect(probeQueries(rs, match, "alice").ach).toBe(1);

    // Double fountain C106 on top -> +2
    match = applyRig(rs, match, { boards: { alice: { red: { cards: ["C106"] } } } });
    expect(probeQueries(rs, match, "alice").ff).toBe(2);

    // Covered C106: bottomCenter fountain visible ONLY under up or aslant (+1), 0 under none/left/right
    for (const [splay, expected] of [
      ["none", 0],
      ["left", 0],
      ["right", 0],
      ["up", 1],
      ["aslant", 1],
    ] as const) {
      match = applyRig(rs, match, { boards: { alice: { red: { cards: ["C106", "B001"], splay } } } });
      expect(probeQueries(rs, match, "alice").ff).toBe(expected);
    }

    // Flag C046 (red, topCenter: flag):
    // Alice has 1 visible red card; Bob has 2 unsplayed red cards (1 visible -> tied -> Alice gets +1!)
    match = applyRig(rs, match, {
      boards: {
        alice: { red: { cards: ["C046"] } },
        bob: { red: { cards: ["B001", "B002"], splay: "none" } },
        cara: { red: { cards: [] } },
      },
    });
    expect(probeQueries(rs, match, "alice").ff).toBe(1);

    // Bob splays red left (2 visible > 1) -> Flag revoked (0)!
    match = applyRig(rs, match, { boards: { bob: { red: { cards: ["B001", "B002"], splay: "left" } } } });
    expect(probeQueries(rs, match, "alice").ff).toBe(0);

    // Eliminate Bob -> Alice no longer outranked -> Flag restored (+1)!
    match = submit(rs, match, { type: "rigEliminate", seat: "alice", target: "bob" }).match;
    expect(probeQueries(rs, match, "alice").ff).toBe(1);

    // Cover C046 with B003 splayed up (topCenter is never visible when covered) -> Flag gone (0)!
    match = applyRig(rs, match, { boards: { alice: { red: { cards: ["C046", "B003"], splay: "up" } } } });
    expect(probeQueries(rs, match, "alice").ff).toBe(0);
  });

  test("flagsAndFountainsCount: false disables Flag/Fountain achievements; standalone bonus scoring works without Echoes", () => {
    const rig = makeRigBundle();
    const disabled = startPlayingMatch({
      rig,
      config: { cities: { achievements: { flagsAndFountainsCount: false } } },
    });
    disabled.match = applyRig(disabled.rs, disabled.match, { boards: { alice: { red: { cards: ["C106"] } } } });
    const probed = probeQueries(disabled.rs, disabled.match, "alice");
    expect(probed.ff).toBe(2);
    expect(probed.ach).toBe(0);

    // Standalone [base, cities] bonus scoring: C048 (bonus 7) + C107 (bonus 11) -> max(11) + 2 - 1 = 12
    const standalone = startPlayingMatch({ rig });
    standalone.match = applyRig(standalone.rs, standalone.match, {
      scores: { alice: ["B016"] }, // 2 points in score pile
      boards: {
        alice: {
          yellow: { cards: ["C048"] }, // 1 bonus of 7
          red: { cards: ["C107"] }, // 1 bonus of 11
        },
      },
    });
    expect(probeQueries(standalone.rs, standalone.match, "alice").score).toBe(2 + 12);
  });
});

// ---------------------------------------------------------------------------
// 6. Endorse End-to-End
// ---------------------------------------------------------------------------

describe("Phase B3 — @innovation/cities Endorse dogma modifier", () => {
  test("validateAction & submit parity across all Endorse rejection codes including untrusted non-key strings", () => {
    const rig = makeRigBundle();
    let { rs, match } = startPlayingMatch({ rig, twoActions: true });
    match = applyRig(rs, match, {
      hands: { alice: ["B001", "B096"] }, // B001 value 1, B096 value 10
      boards: {
        alice: {
          purple: { cards: ["T001"] }, // featuredIcon: null
          blue: { cards: ["T002"] }, // featuredIcon: bulb
          red: { cards: ["C001"] }, // Age 1 City with bulb + leaf (no crown)
          yellow: { cards: ["C004"] }, // Age 1 City with castle + crown (no bulb)
          green: { cards: ["B009"] }, // Not a city
        },
      },
    });

    const assertReject = (action: Action, expectedCode: string) => {
      const v = validateAction(rs, match, action);
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error.code).toBe(expectedCode);
      const s = submit(rs, match, action);
      expect(s.outcome.status).toBe("rejected");
      if (s.outcome.status === "rejected") expect(s.outcome.error.code).toBe(expectedCode);
    };

    assertReject(
      { type: "dogma", seat: "alice", color: "red", endorseCityColor: "yellow", endorseJunkCard: "B001" },
      "NO_DOGMA_EFFECTS",
    );
    assertReject(
      { type: "dogma", seat: "alice", color: "purple", endorseCityColor: "red", endorseJunkCard: "B001" },
      "NO_FEATURED_ICON",
    );
    assertReject(
      { type: "dogma", seat: "alice", color: "blue", endorseCityColor: "not a key!!!", endorseJunkCard: "B001" },
      "INVALID_ENDORSE_CITY_COLOR",
    );
    assertReject(
      { type: "dogma", seat: "alice", color: "blue", endorseCityColor: "green", endorseJunkCard: "B001" },
      "NOT_A_CITY",
    );
    assertReject(
      { type: "dogma", seat: "alice", color: "blue", endorseCityColor: "yellow", endorseJunkCard: "B001" },
      "ENDORSE_ICON_MISMATCH",
    );
    assertReject(
      { type: "dogma", seat: "alice", color: "blue", endorseCityColor: "red", endorseJunkCard: "bad card!!!" },
      "INVALID_ENDORSE_JUNK_CARD",
    );
    assertReject(
      { type: "dogma", seat: "alice", color: "blue", endorseCityColor: "red", endorseJunkCard: "B096" },
      "ENDORSE_JUNK_TOO_HIGH",
    );

    match = applyRig(rs, match, { boards: { alice: { green: { cards: [] } } } });
    assertReject(
      { type: "dogma", seat: "alice", color: "blue", endorseCityColor: "green", endorseJunkCard: "B001" },
      "NO_ENDORSE_CITY",
    );

    const legal = matchLegal(rs, match, "alice") as Action[];
    const endorseActions = legal.filter((a) => a.type === "dogma" && a.endorseCityColor !== undefined);
    expect(endorseActions).toEqual([
      {
        type: "dogma",
        seat: "alice",
        color: "blue",
        card: "T002",
        endorseCityColor: "red",
        endorseJunkCard: "B001",
      },
    ]);
    expect(validateAction(rs, match, endorseActions[0]!)).toEqual({ ok: true });

    // Execute once -> hits once-per-turn cap (ENDORSE_ALREADY_USED) on 2nd action of same turn!
    match = submit(rs, match, endorseActions[0]!).match;
    expect(match.committed.store.endorsedThisTurn).toBe(1);
    match = applyRig(rs, match, { hands: { alice: ["B002"] } });
    assertReject(
      { type: "dogma", seat: "alice", color: "blue", endorseCityColor: "red", endorseJunkCard: "B002" },
      "ENDORSE_ALREADY_USED",
    );

    // Finish Alice's turn -> Bob's turn starts -> turnStart resets endorsedThisTurn to 0!
    match = submit(rs, match, { type: "draw", seat: "alice" }).match;
    expect(match.committed.store.endorsedThisTurn).toBe(0);
  });

  test("demand doubled in clockwise turn order, sharers once + activator twice, single share-bonus draw, abortDogma cancels 2nd run", () => {
    const trace: string[] = [];
    let abortFirst = false;
    const rig = makeRigBundle({
      onDemandEffect: (c) => {
        trace.push(`demand:${c.me}`);
      },
      onCustomEffect: (c) => {
        trace.push(`non_demand:${c.me}:${c.me === c.activator ? "act" : "share"}`);
        c.draw(c.me, 1);
      },
      onAbortEffect: (c) => {
        trace.push(`abort_card:${c.me}`);
        if (c.me !== c.activator) {
          c.draw(c.me, 1);
          return;
        }
        if (abortFirst) {
          c.abortDogma();
        }
      },
    });

    // 3p: Alice activates T003 (featured: crown). Both Bob and Cara demanded.
    let { rs, match } = startPlayingMatch({ seats: ["alice", "bob", "cara"], rig, twoActions: true });
    match = applyRig(rs, match, {
      hands: { alice: ["B003"], bob: [], cara: [] },
      boards: {
        alice: {
          green: { cards: ["T003"] },
          yellow: { cards: ["C004"] },
        },
        bob: { red: { cards: ["B001"] } },
        cara: { blue: { cards: ["B011"] } },
      },
    });

    trace.length = 0;
    const r1 = submit(rs, match, {
      type: "dogma",
      seat: "alice",
      color: "green",
      endorseCityColor: "yellow",
      endorseJunkCard: "B003",
    });
    expect(r1.outcome.status).toBe("committed");
    expect(trace).toEqual([
      "demand:bob",
      "demand:cara",
      "demand:bob",
      "demand:cara",
      "non_demand:alice:act",
      "non_demand:alice:act",
    ]);

    // Sharer once + activator twice + single share-bonus draw!
    const s2 = startPlayingMatch({ seats: ["alice", "bob", "cara"], rig, twoActions: true });
    s2.match = applyRig(s2.rs, s2.match, {
      hands: { alice: ["B003"], bob: [], cara: [] },
      boards: {
        alice: {
          green: { cards: ["T003"] }, // 4 crowns
          yellow: { cards: ["C004"] }, // 4 crowns -> total 8
        },
        bob: {
          red: { cards: ["C003"] }, // 3 crowns
          blue: { cards: ["C011"] }, // 3 crowns
          purple: { cards: ["C013"] }, // 3 crowns -> 9 crowns >= Alice's 8 -> shares!
        },
        cara: { blue: { cards: ["B011"] } }, // 0 crowns -> demanded
      },
    });
    trace.length = 0;
    const aliceHandBefore = s2.match.committed.piles[pileKey(Z.hand("alice"))]!.cards.length;
    const r2 = submit(s2.rs, s2.match, {
      type: "dogma",
      seat: "alice",
      color: "green",
      endorseCityColor: "yellow",
      endorseJunkCard: "B003",
    });
    expect(r2.outcome.status).toBe("committed");
    expect(trace).toEqual([
      "demand:cara",
      "demand:cara",
      "non_demand:bob:share",
      "non_demand:alice:act",
      "non_demand:alice:act",
    ]);
    // -1 junked + 2 activator draws + 1 single share-bonus draw = +2 net
    const aliceHandAfter = r2.match.committed.piles[pileKey(Z.hand("alice"))]!.cards.length;
    expect(aliceHandAfter).toBe(aliceHandBefore - 1 + 2 + 1);

    // abortDogma during first activator run cancels second run & share-bonus draw!
    abortFirst = true;
    const s3 = startPlayingMatch({ seats: ["alice", "bob"], rig, twoActions: true });
    s3.match = applyRig(s3.rs, s3.match, {
      hands: { alice: ["B003"] },
      boards: {
        alice: {
          yellow: { cards: ["T004"] },
          red: { cards: ["C003"] },
        },
        bob: {
          yellow: { cards: ["C004"] }, // 4 crowns
          blue: { cards: ["C011"] }, // 3 crowns
          purple: { cards: ["C013"] }, // 3 crowns -> 10 crowns >= Alice's 7 -> shares!
        },
      },
    });
    trace.length = 0;
    const r3 = submit(s3.rs, s3.match, {
      type: "dogma",
      seat: "alice",
      color: "yellow",
      endorseCityColor: "red",
      endorseJunkCard: "B003",
    });
    expect(r3.outcome.status).toBe("committed");
    expect(trace).toEqual(["abort_card:bob", "abort_card:alice"]);
    expect(r3.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toEqual([]);
  });

  test("config overrides: endorse.enabled: false and endorse.maxPerTurn: 2", () => {
    const rig = makeRigBundle();
    const dis = startPlayingMatch({
      rig,
      twoActions: true,
      config: { cities: { endorse: { enabled: false } } },
    });
    dis.match = applyRig(dis.rs, dis.match, {
      hands: { alice: ["B001"] },
      boards: { alice: { blue: { cards: ["T002"] }, red: { cards: ["C001"] } } },
    });
    const disLegal = matchLegal(dis.rs, dis.match, "alice") as Action[];
    expect(disLegal.some((a) => a.endorseCityColor !== undefined)).toBe(false);
    const disVal = validateAction(dis.rs, dis.match, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      endorseCityColor: "red",
      endorseJunkCard: "B001",
    });
    expect(disVal.ok).toBe(false);
    if (!disVal.ok) expect(disVal.error.code).toBe("ENDORSE_DISABLED");

    const two = startPlayingMatch({
      rig,
      twoActions: true,
      config: { cities: { endorse: { maxPerTurn: 2 } } },
    });
    two.match = applyRig(two.rs, two.match, {
      hands: { alice: ["B001", "B002"] },
      boards: { alice: { blue: { cards: ["T002"] }, red: { cards: ["C001"] } } },
    });
    const e1 = submit(two.rs, two.match, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      endorseCityColor: "red",
      endorseJunkCard: "B001",
    });
    expect(e1.outcome.status).toBe("committed");
    expect(e1.match.committed.store.endorsedThisTurn).toBe(1);
    const e2 = submit(two.rs, e1.match, {
      type: "dogma",
      seat: "alice",
      color: "blue",
      endorseCityColor: "red",
      endorseJunkCard: "B002",
    });
    expect(e2.outcome.status).toBe("committed");
    expect(e2.match.committed.store.endorsedThisTurn).toBe(0);
  });

  test("Phase B cleanup regressions: afterJunk prefers from.seat over mismatched args.seat, and melding a Flag/Fountain City triggers immediate achievement victory", () => {
    const rig = makeRigBundle();
    // 1. Mismatched { seat: alice, from: Z.hand(bob) } credits Bob (hand owner), NOT Alice!
    let { rs, match } = startPlayingMatch({ seats: ["alice", "bob"], rig, twoActions: true });
    match = applyRig(rs, match, { hands: { bob: ["C011"] } });
    match = submit(rs, match, {
      type: "rigJunkHandRef",
      seat: "alice",
      handSeat: "bob",
      mismatchSeat: "alice",
      card: "C011",
    }).match;
    expect((match.committed.store.specials as Record<Seat, string[]>).bob).toContain("cities-glory");
    expect((match.committed.store.specials as Record<Seat, string[]>).alice).not.toContain("cities-glory");

    // 2. Melding a single-Fountain City (C076) when 1 achievement short of target (2p base+cities target = 7) wins immediately!
    const winMatch = startPlayingMatch({ seats: ["alice", "bob"], rig, twoActions: true });
    winMatch.match = applyRig(winMatch.rs, winMatch.match, {
      hands: { alice: ["C076"] },
    });
    const winState = cloneState(winMatch.match);
    for (const [age, cardId] of [
      [1, "B001"],
      [2, "B016"],
      [3, "B026"],
      [4, "B036"],
      [5, "B046"],
      [6, "B056"],
    ] as const) {
      place(winState, cardId, Z.achievements("alice", age));
    }
    const winRes = submit(winMatch.rs, { committed: winState, open: null }, { type: "meld", seat: "alice", card: "C076" });
    expect(winRes.outcome.status).toBe("committed");
    expect(winRes.match.committed.status).toEqual({
      finished: true,
      winners: ["alice"],
      reason: "achievements",
    });
  });

  test("Endorse + Parley on a distant opponent top card prompts base.parley_dogma:<cardId>", () => {
    const { rs, match: m0 } = startPlayingMatch({
      seats: ["alice", "bob", "carol", "dave"],
      twoActions: true,
    });
    // C010 (age 1 blue City with castle) endorses distant Carol's B001 (Archery, red, castle).
    // Alice has 3 hand cards: junks B002 for Endorse, leaving 2 cards so Parley prompts base.parley_dogma:B001.
    const m1 = applyRig(rs, m0, {
      boards: {
        alice: { blue: { cards: ["C010"] } },
        carol: { red: { cards: ["B001"] } },
      },
      hands: {
        alice: ["B002", "B003", "B004"],
        bob: [],
        carol: [],
        dave: [],
      },
    });
    const res = submit(rs, m1, {
      type: "dogma",
      seat: "alice",
      color: "red",
      boardOwner: "carol",
      endorseCityColor: "blue",
      endorseJunkCard: "B002",
    });
    expect(res.outcome.status).toBe("pending");
    expect(res.match.open!.pending.seat).toBe("alice");
    expect(res.match.open!.pending.prompt).toBe("base.parley_dogma:B001");
  });
});
