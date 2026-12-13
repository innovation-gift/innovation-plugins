import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactsPlugin, AZ } from "@innovation/artifacts";
import { basePlugin } from "@innovation/base";
import { Z, type Splay, type TurnState } from "@innovation/card-sdk";
import { citiesPlugin } from "@innovation/cities";
import { echoesPlugin, EZ } from "@innovation/echoes";
import {
  answer,
  hashData,
  loadRuleset,
  matchLegal,
  matchView,
  nextInt,
  pileKey,
  redactEvent,
  seedToState,
  startMatch,
  submit,
  validateAction,
  type Action,
  type CardId,
  type ConfigLayer,
  type KernelState,
  type MatchRecord,
  type MatchView,
  type PileRef,
  type Ruleset,
  type Seat,
  type Visibility,
} from "@innovation/engine";
import {
  createServer,
  PluginRegistry,
  SqliteMatchStore,
  verifyReplayBundle,
  type ReplayBundle,
} from "@innovation/server";
import { unseenPlugin, UZ } from "@innovation/unseen";
import officialPresetJson from "../../../presets/official.json";
import { figuresPlugin, FZ, type DecreeState } from "../src/index.ts";

const OFFICIAL_PRESET = officialPresetJson as ConfigLayer;

// ---------------------------------------------------------------------------
// Helpers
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

function clearSeat(state: KernelState, seat: Seat, opts: { hasUnseen?: boolean; hasEchoes?: boolean; hasArtifacts?: boolean } = {}): void {
  ensurePile(state, Z.hand(seat)).cards.length = 0;
  ensurePile(state, Z.score(seat)).cards.length = 0;
  for (const col of ["red", "blue", "green", "yellow", "purple"]) {
    ensurePile(state, Z.board(seat, col)).cards.length = 0;
    setSplay(state, seat, col, "none");
  }
  for (let age = 0; age <= 11; age++) ensurePile(state, Z.achievements(seat, age)).cards.length = 0;
  if (opts.hasUnseen) ensurePile(state, UZ.safe(seat)).cards.length = 0;
  if (opts.hasEchoes) ensurePile(state, EZ.forecast(seat)).cards.length = 0;
  if (opts.hasArtifacts) {
    ensurePile(state, AZ.display(seat)).cards.length = 0;
    ensurePile(state, AZ.museum(seat)).cards.length = 0;
  }
}

function resolveAll(
  rs: Ruleset,
  match: MatchRecord,
  action: Action,
  picker?: (pending: NonNullable<MatchRecord["open"]>["pending"]) => string[],
) {
  let res = submit(rs, match, action);
  let guard = 0;
  while (res.outcome.status === "pending") {
    if (++guard > 80) throw new Error(`resolveAll exceeded 80 choices; last prompt=${res.outcome.pending.prompt}`);
    const p = res.outcome.pending;
    const chosen = picker
      ? picker(p)
      : p.options
          .filter((o) => o.enabled !== false)
          .slice(0, Math.min(p.min, p.options.length))
          .map((o) => o.id);
    res = answer(rs, res.match, p.seat, chosen);
  }
  return res;
}

function makeRng(seed: number): (maxExclusive: number) => number {
  let s = seedToState(seed);
  return (maxExclusive: number) => {
    const step = nextInt(s, maxExclusive);
    s = step.nextState;
    return step.value;
  };
}

function pickRandomAnswer(
  randInt: (max: number) => number,
  pending: NonNullable<MatchRecord["open"]>["pending"],
): string[] {
  const enabled = pending.options.filter((o) => o.enabled !== false).map((o) => o.id);
  const max = Math.min(pending.max, enabled.length);
  const min = Math.min(pending.min, max);
  const count = min === max ? min : min + randInt(max - min + 1);
  const pool = [...enabled];
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const idx = randInt(pool.length);
    out.push(pool.splice(idx, 1)[0]!);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Independent Ground-Truth Leak Oracle (All-6 Expansions + F074 + F098 + Rivalry)
// ---------------------------------------------------------------------------

type AnyKEvent = Parameters<typeof redactEvent>[0];

function staticCanSee(vis: Visibility, viewer: Seat | null, owner?: Seat): boolean {
  if (vis === "all") return true;
  if (vis === "none") return false;
  return viewer !== null && owner !== undefined && viewer === owner;
}

function isF074ActiveGroundTruth(state: KernelState, viewer: Seat | null): boolean {
  if (viewer === null || state.status.finished) return false;
  const turn = state.store.turn as unknown as TurnState;
  if (turn.phase !== "playing") return false;
  if (state.seats[turn.active] !== viewer) return false;
  const elim = (state.store.eliminated as Seat[] | undefined) ?? [];
  if (elim.includes(viewer)) return false;
  if ((state.store.actionsCompletedThisTurn as number | undefined) !== 0) return false;
  const purple = state.piles[pileKey(Z.board(viewer, "purple"))]?.cards ?? [];
  return purple[purple.length - 1] === "F074";
}

function groundTruthVis(
  ruleset: Ruleset,
  ownerCanSeeSafe: boolean,
  state: KernelState,
  ref: PileRef,
  viewer: Seat | null,
): { cards: boolean; count: boolean } {
  const zone = ruleset.zones.get(ref.zone);
  if (!zone) return { cards: false, count: false };
  let cards = staticCanSee(zone.cards, viewer, ref.seat);
  const count = staticCanSee(zone.count, viewer, ref.seat);
  if (ref.zone === "safe" && ownerCanSeeSafe && viewer !== null && ref.seat === viewer) {
    cards = true;
  }
  if (!state.status.finished && viewer !== null && ref.seat !== undefined) {
    if (ref.zone === "hand" || ref.zone === "score" || (ref.zone === "safe" && ownerCanSeeSafe)) {
      const stack = (state.store.delegatedViewer as Array<{ owner: Seat; viewer: Seat }> | undefined) ?? [];
      if (stack.some((entry) => entry.owner === ref.seat && entry.viewer === viewer)) {
        cards = true;
      }
    }
    // F074 shared opponent hands visibility
    if (ref.zone === "hand" && ref.seat !== viewer) {
      const elim = (state.store.eliminated as Seat[] | undefined) ?? [];
      if (!elim.includes(ref.seat) && isF074ActiveGroundTruth(state, viewer)) {
        cards = true;
      }
    }
  }
  return { cards, count };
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

const CARD_ID_RE = /^[A-Z]\d{3}$/;
const PRIVATE_STORE_KEYS = new Set([
  "karmaGuard",
  "dogmaContext",
  "f106PendingDraws",
  "subGameStack",
  "subGameState",
  "martianStack",
  "delegatedViewer",
]);

function makeLeakOracle(rs: Ruleset, seats: Seat[], ownerCanSeeSafe = false) {
  const viewers: Array<Seat | null> = [...seats, null];
  const known = new Map<Seat | null, Set<CardId>>();
  for (const v of viewers) known.set(v, new Set());
  let hiddenChecks = 0;

  const observeState = (state: KernelState) => {
    for (const pile of Object.values(state.piles)) {
      for (const viewer of viewers) {
        if (groundTruthVis(rs, ownerCanSeeSafe, state, pile.ref, viewer).cards) {
          for (const c of pile.cards) known.get(viewer)!.add(c);
        }
      }
    }
  };

  const observeEvents = (events: readonly AnyKEvent[]) => {
    for (const ev of events) {
      for (const viewer of viewers) {
        const red = redactEvent(ev, viewer);
        if (!red) continue;
        if ((red.type === "move" || red.type === "reveal") && red.card) {
          known.get(viewer)!.add(red.card);
        }
      }
    }
  };

  const assertViewClean = (state: KernelState, view: MatchView, viewer: Seat | null, ctxLabel: string) => {
    for (const k of Object.keys(view.store)) {
      expect(PRIVATE_STORE_KEYS.has(k)).toBe(false);
    }
    const visCards = known.get(viewer)!;
    // Build allow-set for public prompt option domains (e.g. F098 names all 115 figures publicly!)
    const isF098Prompt = view.pending?.own && view.pending.prompt === "F098.name_figure";
    for (const pile of Object.values(state.piles)) {
      const gt = groundTruthVis(rs, ownerCanSeeSafe, state, pile.ref, viewer);
      const vp = view.piles.find((p) => pileKey(p) === pileKey(pile.ref));
      if (!gt.cards) {
        expect(vp?.cards).toBeUndefined();
        for (const c of pile.cards) {
          if (!visCards.has(c)) hiddenChecks++;
        }
      }
    }
    if (!isF098Prompt) {
      for (const s of collectStrings(view)) {
        if (CARD_ID_RE.test(s) && rs.cards.has(s) && !visCards.has(s)) {
          throw new Error(`LEAK in view for ${String(viewer)} at ${ctxLabel}: unknown card ${s}`);
        }
      }
    }
  };

  const assertEventsClean = (events: readonly AnyKEvent[], viewer: Seat | null, ctxLabel: string) => {
    const visCards = known.get(viewer)!;
    for (const ev of events) {
      const red = redactEvent(ev, viewer);
      if (!red) continue;
      for (const s of collectStrings(red)) {
        if (CARD_ID_RE.test(s) && rs.cards.has(s) && !visCards.has(s)) {
          throw new Error(`LEAK in event for ${String(viewer)} at ${ctxLabel}: unknown card ${s}`);
        }
      }
    }
  };

  const assertLegalClean = (legal: unknown[], viewer: Seat, ctxLabel: string) => {
    const visCards = known.get(viewer)!;
    for (const s of collectStrings(legal)) {
      if (CARD_ID_RE.test(s) && rs.cards.has(s) && !visCards.has(s)) {
        throw new Error(`LEAK in legal for ${viewer} at ${ctxLabel}: unknown card ${s}`);
      }
    }
  };

  return {
    viewers,
    observeState,
    observeEvents,
    assertViewClean,
    assertEventsClean,
    assertLegalClean,
    getHiddenChecks: () => hiddenChecks,
  };
}

// ---------------------------------------------------------------------------
// 1. All 5 pairwise combos + All-6 Ultimate combo & cross-expansion interactions
// ---------------------------------------------------------------------------

describe("Phase B5 — All 5 pairwise combos & All-6 [base, unseen, echoes, cities, artifacts, figures]", () => {
  test("all 5 pairwise combos & all-6 load cleanly with exact target deltas and preset-enforced hook ordering", () => {
    const pairs: Array<{ name: string; plugins: () => ReturnType<typeof basePlugin>[]; target2p: number }> = [
      { name: "base+figures", plugins: () => [basePlugin(), figuresPlugin()], target2p: 7 },
      { name: "base+unseen+figures", plugins: () => [basePlugin(), unseenPlugin(), figuresPlugin()], target2p: 8 },
      { name: "base+echoes+figures", plugins: () => [basePlugin(), echoesPlugin(), figuresPlugin()], target2p: 8 },
      { name: "base+cities+figures", plugins: () => [basePlugin(), citiesPlugin(), figuresPlugin()], target2p: 8 },
      { name: "base+artifacts+figures", plugins: () => [basePlugin(), artifactsPlugin(), figuresPlugin()], target2p: 8 },
    ];
    for (const p of pairs) {
      const rs = loadRuleset(p.plugins(), { preset: OFFICIAL_PRESET });
      const { match } = startMatch(rs, { matchId: p.name, seats: ["alice", "bob"], seed: 1 });
      expect(match.committed.store.target).toBe(p.target2p);
    }

    // All-6 hook ordering is identical regardless of plugin load order!
    const rsA = loadRuleset(
      [basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin(), figuresPlugin()],
      { preset: OFFICIAL_PRESET },
    );
    const rsB = loadRuleset(
      [basePlugin(), figuresPlugin(), artifactsPlugin(), citiesPlugin(), echoesPlugin(), unseenPlugin()],
      { preset: OFFICIAL_PRESET },
    );
    for (const rs of [rsA, rsB]) {
      expect(rs.hooks.get("meldTriggers")?.map((h) => h.id)).toEqual([
        "cities.icon",
        "cities.draw",
        "artifacts.dig",
        "figures.whenMeld",
        "echoes.promote",
      ]);
      expect(rs.hooks.get("victoryCheck")?.map((h) => h.id)).toEqual([
        "figures.victoryCheck",
        "artifacts.martianVictory",
      ]);
      const { match } = startMatch(rs, { matchId: "all6", seats: ["alice", "bob"], seed: 1 });
      expect(match.committed.store.target).toBe(11); // 6 + 5 expansions!
    }
  });

  test("cross-expansion interactions: F090 on Unseen/Echoes specials, single-counted bonus score, promoting foreshadowed Figure, F096 + A113 Martian sub-game snapshot/restore & Age 0 achievements, F110 cross-expansion zone cleanup", () => {
    const rs = loadRuleset(
      [basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin(), figuresPlugin()],
      { preset: OFFICIAL_PRESET, match: { config: { figures: { includeAge0: true } } } },
    );
    const clearOpts = { hasUnseen: true, hasEchoes: true, hasArtifacts: true };

    // 1. F090 reduces Unseen & Echoes special thresholds by 1 (unseen-confidence: highest>=4 && safe>=3; echoes-destiny: forecast>=4)
    {
      const { match } = startMatch(rs, { matchId: "f090-specials", seats: ["alice", "bob"], seed: 10 });
      const st = cloneState(match);
      setTurn(st, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(st, "alice", clearOpts);
      clearSeat(st, "bob", clearOpts);
      place(st, "F090", Z.board("alice", "green")); // age 9 -> highest >= 4
      place(st, "B001", UZ.safe("alice"));
      place(st, "B002", UZ.safe("alice"));
      place(st, "B003", UZ.safe("alice")); // 3 safe cards (normally needs 4!)
      place(st, "B004", EZ.forecast("alice"));
      place(st, "B005", EZ.forecast("alice"));
      place(st, "B006", EZ.forecast("alice"));
      place(st, "B007", EZ.forecast("alice")); // 4 forecast cards (normally needs 5!)
      const res = resolveAll(rs, { committed: st, open: null }, { type: "draw", seat: "alice" });
      expect(res.outcome.status).toBe("committed");
      const aliceSpecials = (res.match.committed.store.specials as Record<string, string[]>).alice!;
      expect(aliceSpecials).toContain("unseen-confidence");
      expect(aliceSpecials).toContain("echoes-destiny");
    }

    // 2. Single-counted visibleBonusPoints when Echoes + Cities + Figures are all loaded!
    {
      const { match } = startMatch(rs, { matchId: "bonus-no-double", seats: ["alice", "bob"], seed: 11 });
      const st = cloneState(match);
      setTurn(st, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(st, "alice", clearOpts);
      clearSeat(st, "bob", clearOpts);
      // Find a Figure with bonusValue = 5 (e.g. age 5 figure with bonus)
      const figBonus = [...rs.cards.values()].find(
        (c) => c.set === "figures" && (c.bonusValue as number | undefined) === 5,
      ) as { id: CardId; color: string; bonusValue: number };
      expect(figBonus).toBeDefined();
      place(st, figBonus.id, Z.board("alice", figBonus.color));
      // If bonus=5 is counted ONCE -> score is 5 -> age 1 achieve (cost 5) ok, age 2 (cost 10) NOT ok!
      // If double-counted -> score would be 10 and age 2 would falsely pass!
      expect(validateAction(rs, { committed: st, open: null }, { type: "achieve", seat: "alice", age: 1 }).ok).toBe(true);
      expect(validateAction(rs, { committed: st, open: null }, { type: "achieve", seat: "alice", age: 2 }).ok).toBe(false);
    }

    // 3. Promoting a foreshadowed Figure in Echoes does NOT crash with NO_DOGMA_EFFECTS!
    {
      const { match } = startMatch(rs, { matchId: "promote-fig", seats: ["alice", "bob"], seed: 12 });
      const st = cloneState(match);
      setTurn(st, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(st, "alice", clearOpts);
      clearSeat(st, "bob", clearOpts);
      place(st, "F001", EZ.forecast("alice")); // age 1 Figure in Forecast
      place(st, "B016", Z.hand("alice")); // age 2 card -> melds and promotes F001!
      const res = resolveAll(rs, { committed: st, open: null }, { type: "meld", seat: "alice", card: "B016" });
      expect(res.outcome.status).toBe("committed");
      expect(ensurePile(res.match.committed as KernelState, Z.board("alice", "red")).cards).toContain("F001");
    }

    // 4. F096 + A113 Martian sub-game: parent Decrees & Age 0 achievements snapshot/restore + F096 steals sub-game win before martianVictory unwinds!
    {
      const { match } = startMatch(rs, { matchId: "martian-fig", seats: ["alice", "bob"], seed: 13 });
      const st = cloneState(match);
      setTurn(st, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(st, "alice", clearOpts);
      clearSeat(st, "bob", clearOpts);
      (st.store.decrees as DecreeState)["figures-war"] = "alice";
      place(st, "Z001", Z.achievements("alice", 0)); // Age 0 achievement stashed across Martian sub-game!
      place(st, "A113", Z.board("alice", "purple")); // Mars Rover -> starts Martian sub-game!

      // Dogma A113 -> enters Martian sub-game!
      const rSub = resolveAll(rs, { committed: st, open: null }, { type: "dogma", seat: "alice", color: "purple" });
      expect(rSub.outcome.status).toBe("committed");
      const subSt = rSub.match.committed as KernelState;
      // Parent Decree was isolated (reset to null in sub-game) and Age 0 achievement stashed!
      expect((subSt.store.decrees as DecreeState)["figures-war"]).toBeNull();
      expect(ensurePile(subSt, Z.achievements("alice", 0)).cards).toHaveLength(0);

      // Inside sub-game: set up F096 on Bob + Alice triggers card_effect win (F074 10-meld) -> F096 steals sub-game win for Bob -> martianVictory unwinds sub-game with Bob winning it!
      const activeIdx = (subSt.store.turn as unknown as TurnState).active;
      const activeSeat = subSt.seats[activeIdx]!;
      const otherSeat = subSt.seats[1 - activeIdx]!;
      clearSeat(subSt, activeSeat, clearOpts);
      clearSeat(subSt, otherSeat, clearOpts);
      place(subSt, "F096", Z.board(otherSeat, "red"));
      place(subSt, "F074", Z.board(activeSeat, "purple")); // age 7 -> Bob scores for 7 pts!
      place(subSt, "B001", Z.board(activeSeat, "red"));
      place(subSt, "B016", Z.board(activeSeat, "blue")); // wait B016 is red; use B012 blue, B020 green, B036 yellow
      place(subSt, "B012", Z.board(activeSeat, "blue")); // 1? B012=1, B022=2, B028? Let's use distinct ages!
      const byAgeColor = (age: number, color: string) =>
        ([...rs.cards.values()].find((c) => c.set === "base" && c.age === age && c.color === color) as { id: CardId }).id;
      clearSeat(subSt, activeSeat, clearOpts);
      place(subSt, "F074", Z.board(activeSeat, "purple")); // 7
      place(subSt, byAgeColor(1, "red"), Z.board(activeSeat, "red")); // 1
      place(subSt, byAgeColor(2, "blue"), Z.board(activeSeat, "blue")); // 2
      place(subSt, byAgeColor(3, "green"), Z.board(activeSeat, "green")); // 3
      place(subSt, byAgeColor(4, "yellow"), Z.board(activeSeat, "yellow")); // 4
      const card10 = byAgeColor(10, "blue");
      place(subSt, card10, Z.hand(activeSeat));
      place(subSt, "B100", Z.score(otherSeat)); // Bob gets sub-game score card to carry out if he steals win!

      const rUnwind = resolveAll(rs, { committed: subSt, open: null }, { type: "meld", seat: activeSeat, card: card10 });
      expect(rUnwind.outcome.status).toBe("committed");
      expect(rUnwind.match.committed.status.finished).toBe(false); // Unwound back to parent game!
      const restored = rUnwind.match.committed as KernelState;
      // Parent Decree & Age 0 achievement restored cleanly!
      expect((restored.store.decrees as DecreeState)["figures-war"]).toBe("alice");
      expect(ensurePile(restored, Z.achievements("alice", 0)).cards).toEqual(["Z001"]);
      // F096 stole the sub-game win for `otherSeat`, so `otherSeat` carried `B100` back into parent score pile!
      expect(ensurePile(restored, Z.score(otherSeat)).cards).toContain("B100");
    }

    // 5. F110 junks Safe, Forecast, Display, Museum and restores Museum markers!
    {
      const { match } = startMatch(rs, { matchId: "f110-all6", seats: ["alice", "bob"], seed: 14 });
      const st = cloneState(match);
      setTurn(st, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(st, "alice", clearOpts);
      clearSeat(st, "bob", clearOpts);
      place(st, "F110", Z.hand("alice"));
      place(st, "B001", UZ.safe("bob"));
      place(st, "B002", EZ.forecast("bob"));
      place(st, "A001", AZ.display("bob"));
      place(st, "A002", AZ.museum("bob"));
      st.store.museumSupply = 4; // 1 marker in use for A002

      const res = resolveAll(rs, { committed: st, open: null }, { type: "meld", seat: "alice", card: "F110" });
      expect(res.outcome.status).toBe("committed");
      const after = res.match.committed as KernelState;
      expect(ensurePile(after, UZ.safe("bob")).cards).toHaveLength(0);
      expect(ensurePile(after, EZ.forecast("bob")).cards).toHaveLength(0);
      expect(ensurePile(after, AZ.display("bob")).cards).toHaveLength(0);
      expect(ensurePile(after, AZ.museum("bob")).cards).toHaveLength(0);
      expect(after.store.museumSupply).toBe(5); // Restored!
    }
  });
});

// ---------------------------------------------------------------------------
// 2. All-6 Golden Deterministic Replay + 2–5p Fuzz-to-Termination Matrix
// ---------------------------------------------------------------------------

describe("Phase B5 — Seeded 2–5p fuzz-to-termination matrix, validateAction parity & golden replay", () => {
  function runFuzzGame(rs: Ruleset, seats: Seat[], seed: number, checkParity: boolean): { finalHash: string; steps: number; actions: Array<{ type: "submit"; action: Action } | { type: "answer"; seat: Seat; selected: string[] }> } {
    const randInt = makeRng(seed);
    let { match } = startMatch(rs, { matchId: `fuzz-${seats.length}p-${seed}`, seats, seed });
    const log: Array<{ type: "submit"; action: Action } | { type: "answer"; seat: Seat; selected: string[] }> = [];
    let steps = 0;
    const MAX_STEPS = 4000;
    while (!match.committed.status.finished && steps < MAX_STEPS) {
      steps++;
      if (match.open) {
        const p = match.open.pending;
        const selected = pickRandomAnswer(randInt, p);
        log.push({ type: "answer", seat: p.seat, selected });
        const res = answer(rs, match, p.seat, selected);
        expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
        match = res.match;
      } else {
        const legal: Action[] = [];
        for (const s of seats) {
          const seatLegal = matchLegal(rs, match, s) as Action[];
          if (checkParity && steps % 7 === 0) {
            for (const a of seatLegal) {
              const v = validateAction(rs, match, a);
              if (!v.ok) throw new Error(`validateAction rejected legal action ${JSON.stringify(a)}: ${v.error.code}`);
            }
          }
          legal.push(...seatLegal);
        }
        expect(legal.length).toBeGreaterThan(0);
        const chosen = legal[randInt(legal.length)]!;
        if (checkParity) {
          const v = validateAction(rs, match, chosen);
          expect(v.ok).toBe(true);
        }
        log.push({ type: "submit", action: chosen });
        const res = submit(rs, match, chosen);
        expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
        match = res.match;
      }
    }
    expect(match.committed.status.finished).toBe(true);
    return { finalHash: hashData(match.committed), steps, actions: log };
  }

  test("[base, figures] 2–5p fuzz-to-termination matrix with validateAction parity & deterministic replay", () => {
    const rs = loadRuleset([basePlugin(), figuresPlugin()]);
    const configs: Array<{ seats: Seat[]; seed: number }> = [
      { seats: ["p1", "p2"], seed: 501 },
      { seats: ["p1", "p2", "p3"], seed: 502 },
      { seats: ["p1", "p2", "p3", "p4"], seed: 503 },
      { seats: ["p1", "p2", "p3", "p4", "p5"], seed: 504 },
    ];
    for (const cfg of configs) {
      const run1 = runFuzzGame(rs, cfg.seats, cfg.seed, true);
      const run2 = runFuzzGame(rs, cfg.seats, cfg.seed, false);
      expect(run2.finalHash).toBe(run1.finalHash);
      expect(run2.steps).toBe(run1.steps);
    }
  }, 60_000);

  test("All-6 Ultimate [base, unseen, echoes, cities, artifacts, figures] + official preset 2–5p fuzz & golden replay", () => {
    const rs = loadRuleset(
      [basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin(), figuresPlugin()],
      { preset: OFFICIAL_PRESET },
    );
    const configs: Array<{ seats: Seat[]; seed: number }> = [
      { seats: ["p1", "p2"], seed: 601 },
      { seats: ["p1", "p2", "p3"], seed: 602 },
      { seats: ["p1", "p2", "p3", "p4"], seed: 603 },
      { seats: ["p1", "p2", "p3", "p4", "p5"], seed: 604 },
    ];
    for (const cfg of configs) {
      const run1 = runFuzzGame(rs, cfg.seats, cfg.seed, true);
      // Replay logged commands from scratch and verify bit-identical final state hash!
      let { match } = startMatch(rs, { matchId: `fuzz-${cfg.seats.length}p-${cfg.seed}`, seats: cfg.seats, seed: cfg.seed });
      for (const entry of run1.actions) {
        if (entry.type === "submit") {
          match = submit(rs, match, entry.action).match;
        } else {
          match = answer(rs, match, entry.seat, entry.selected).match;
        }
      }
      expect(hashData(match.committed)).toBe(run1.finalHash);
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 3. Independent Ground-Truth Leak Oracle (with anti-vacuity proof)
// ---------------------------------------------------------------------------

describe("Phase B5 — Independent Ground-Truth Leak Oracle (All-6 + F074 + F098 + Rivalry + F115)", () => {
  test("full game + targeted F074/F098/Rivalry/F115 scenarios stay 100% leak-free with anti-vacuity proof", () => {
    const rs = loadRuleset(
      [basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin(), figuresPlugin()],
      { preset: OFFICIAL_PRESET },
    );
    const seats: Seat[] = ["alice", "bob", "carol"];
    const oracle = makeLeakOracle(rs, seats, false);

    // 1. Full random-legal 3p All-6 match under oracle
    const randInt = makeRng(7777);
    const started = startMatch(rs, { matchId: "leak-all6", seats, seed: 7777 });
    let match = started.match;
    oracle.observeState(match.committed as KernelState);
    oracle.observeEvents(started.events);
    for (const v of oracle.viewers) {
      oracle.assertViewClean(match.committed as KernelState, matchView(rs, match, v), v, "init");
      oracle.assertEventsClean(started.events, v, "init");
      if (v !== null) oracle.assertLegalClean(matchLegal(rs, match, v), v, "init");
    }

    let steps = 0;
    while (!match.committed.status.finished && steps < 250) {
      steps++;
      let outcome;
      if (match.open) {
        const p = match.open.pending;
        const res = answer(rs, match, p.seat, pickRandomAnswer(randInt, p));
        match = res.match;
        outcome = res.outcome;
      } else {
        const legal: Action[] = [];
        for (const s of seats) legal.push(...(matchLegal(rs, match, s) as Action[]));
        const res = submit(rs, match, legal[randInt(legal.length)]!);
        match = res.match;
        outcome = res.outcome;
      }
      const activeState = (match.open ? match.open.previewState : match.committed) as KernelState;
      oracle.observeState(activeState);
      if (outcome.status === "committed" || outcome.status === "pending") {
        oracle.observeEvents(outcome.newEvents);
      }
      for (const v of oracle.viewers) {
        oracle.assertViewClean(activeState, matchView(rs, match, v), v, `step=${steps}`);
        if (outcome.status === "committed" || outcome.status === "pending") {
          oracle.assertEventsClean(outcome.newEvents, v, `step=${steps}`);
        }
        if (v !== null && !match.open) {
          oracle.assertLegalClean(matchLegal(rs, match, v), v, `step=${steps}`);
        }
      }
    }
    // Anti-vacuity: thousands of hidden-card checks actually executed!
    expect(oracle.getHiddenChecks()).toBeGreaterThan(500);

    // 2. Targeted F098 + F074 + Rivalry Decree + F115 deck-reveal oracle checks
    const rs2 = loadRuleset([basePlugin(), figuresPlugin()]);

    const runUnderOracle = (
      label: string,
      setup: (st: KernelState) => void,
      action: Action,
      picker: (p: NonNullable<MatchRecord["open"]>["pending"]) => string[],
    ): { prompts: string[]; finalState: KernelState } => {
      const o = makeLeakOracle(rs2, ["alice", "bob"], false);
      const { match: mInit } = startMatch(rs2, { matchId: `leak-${label}`, seats: ["alice", "bob"], seed: 888 });
      const st = cloneState(mInit);
      setTurn(st, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(st, "alice");
      clearSeat(st, "bob");
      setup(st);
      o.observeState(st);
      for (const v of o.viewers) {
        o.assertViewClean(st, matchView(rs2, { committed: st, open: null }, v), v, `${label}:init`);
        if (v !== null) o.assertLegalClean(matchLegal(rs2, { committed: st, open: null }, v), v, `${label}:init`);
      }
      const prompts: string[] = [];
      let res = submit(rs2, { committed: st, open: null }, action);
      while (res.outcome.status === "pending") {
        const activeSt = res.match.open!.previewState as KernelState;
        o.observeState(activeSt);
        o.observeEvents(res.outcome.newEvents);
        for (const v of o.viewers) {
          o.assertViewClean(activeSt, matchView(rs2, res.match, v), v, `${label}:pending:${res.outcome.pending.prompt}`);
          o.assertEventsClean(res.outcome.newEvents, v, `${label}:pending:${res.outcome.pending.prompt}`);
        }
        const p = res.outcome.pending;
        prompts.push(p.prompt);
        res = answer(rs2, res.match, p.seat, picker(p));
      }
      expect(res.outcome.status).toBe("committed");
      const finalState = res.match.committed as KernelState;
      o.observeState(finalState);
      if (res.outcome.status === "committed") o.observeEvents(res.outcome.newEvents);
      for (const v of o.viewers) {
        o.assertViewClean(finalState, matchView(rs2, res.match, v), v, `${label}:done`);
        if (res.outcome.status === "committed") o.assertEventsClean(res.outcome.newEvents, v, `${label}:done`);
        if (v !== null) o.assertLegalClean(matchLegal(rs2, res.match, v), v, `${label}:done`);
      }
      expect(o.getHiddenChecks()).toBeGreaterThan(0);
      return { prompts, finalState };
    };

    // 2a. F098 (all-115 naming) + F074 (active before Action 1, expired after Action 1)
    const rF098 = runUnderOracle(
      "f098-f074",
      (st) => {
        place(st, "F098", Z.board("alice", "yellow"));
        place(st, "F074", Z.board("alice", "purple"));
        place(st, "B001", Z.hand("bob"));
      },
      { type: "draw", seat: "alice" },
      (p) => (p.prompt === "F098.name_figure" ? ["F002"] : p.prompt === "F098.pick_deck_age" ? ["1"] : [p.options[0]!.id]),
    );
    expect(rF098.prompts).toContain("F098.name_figure");
    expect(rF098.prompts).toContain("F098.pick_deck_age");

    // 2b. Rivalry Decree blind score selection (4 cards in Bob's score pile -> zero card-ID leak)
    const rRivalry = runUnderOracle(
      "rivalry-decree",
      (st) => {
        place(st, "F045", Z.board("alice", "purple"));
        place(st, "F001", Z.hand("alice"));
        place(st, "B002", Z.score("bob"));
        place(st, "B003", Z.score("bob"));
        place(st, "B004", Z.score("bob"));
        place(st, "B005", Z.score("bob"));
      },
      { type: "decree", seat: "alice", decreeId: "figures-rivalry" },
      (p) => p.options.slice(0, p.min).map((o) => o.id),
    );
    expect(rRivalry.prompts).toContain("figures.decree_rivalry_score");

    // 2c. F115 5-deck reveal (non-winning 4 colors -> reveals top of 5 decks, picks 1, unrevealed decks stay hidden!)
    let f115Step = 0;
    const f115Decks = ["base:1:deck", "base:2:deck", "base:3:deck", "base:4:deck", "base:5:deck"];
    const rF115 = runUnderOracle(
      "f115-reveal",
      (st) => {
        place(st, "F115", Z.board("alice", "purple"));
        // Stack 2 reds + 3 other colors so it exercises BOTH F115.pick_deck AND F115.pick_revealed!
        place(st, "B001", Z.deck(1), "top"); // red
        place(st, "B016", Z.deck(2), "top"); // red (duplicate color -> non-winning)
        place(st, "B007", Z.deck(3), "top"); // green
        place(st, "B004", Z.deck(4), "top"); // yellow
        place(st, "B013", Z.deck(5), "top"); // purple
      },
      { type: "draw", seat: "alice" },
      (p) => (p.prompt === "F115.pick_deck" ? [f115Decks[f115Step++]!] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(rF115.prompts.filter((pr) => pr === "F115.pick_deck")).toHaveLength(5);
    expect(rF115.prompts).toContain("F115.pick_revealed");
  });
});

// ---------------------------------------------------------------------------
// 4. HTTP + SSE + SQLite server restart, verifyReplayBundle & codeHash drift
// ---------------------------------------------------------------------------

describe("Phase B5 — HTTP + SSE + SQLite server restart, verifyReplayBundle & codeHash drift (All-6)", () => {
  async function req<T = unknown>(
    app: ReturnType<typeof createServer>["app"],
    method: string,
    path: string,
    opts: { token?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = {};
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    const res = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      }),
    );
    return { status: res.status, body: (await res.json()) as T };
  }

  test("All-6 match survives SQLite restart, streams leak-free SSE, verifies replay bundle, and rejects drifted figures codeHash", async () => {
    const dbPath = join(tmpdir(), `innovation-b5-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
    const validRegistry = () =>
      new PluginRegistry({
        plugins: [
          basePlugin(),
          unseenPlugin(),
          echoesPlugin(),
          citiesPlugin(),
          artifactsPlugin(),
          figuresPlugin(),
        ],
      });
    const driftedRegistry = () =>
      new PluginRegistry({
        plugins: [
          basePlugin(),
          unseenPlugin(),
          echoesPlugin(),
          citiesPlugin(),
          artifactsPlugin(),
          { ...figuresPlugin(), codeHash: "0".repeat(64) },
        ],
      });

    let srv = createServer({ store: new SqliteMatchStore(dbPath), registry: validRegistry() });
    try {
      const created = await req<{ matchId: string; joinCodes: Record<string, string> }>(srv.app, "POST", "/matches", {
        body: {
          plugins: ["base", "unseen", "echoes", "cities", "artifacts", "figures"],
          seats: ["alice", "bob"],
          preset: OFFICIAL_PRESET,
        },
      });
      expect(created.status).toBe(201);
      const { matchId } = created.body;

      const tokens: Record<string, string> = {};
      for (const seat of ["alice", "bob"]) {
        const joined = await req<{ token: string }>(srv.app, "POST", `/matches/${matchId}/join`, {
          body: { joinCode: created.body.joinCodes[seat] },
        });
        expect(joined.status).toBe(200);
        tokens[seat] = joined.body.token;
      }

      const sseRes = await srv.app.fetch(
        new Request(`http://localhost/matches/${matchId}/stream`, {
          method: "GET",
          headers: { Authorization: `Bearer ${tokens.bob}` },
        }),
      );
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      const bobStreamSeqs: number[] = [];
      const bobSseChunks: string[] = [];
      let sseBuf = "";
      const pumpSse = (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            bobSseChunks.push(chunk);
            sseBuf += chunk;
            const blocks = sseBuf.split("\n\n");
            sseBuf = blocks.pop() ?? "";
            for (const block of blocks) {
              const idLine = block.split("\n").find((l) => l.startsWith("id: "));
              if (idLine) bobStreamSeqs.push(Number(idLine.slice(4)));
            }
          }
        } catch {
          // stream closed on shutdown
        }
      })();

      const randInt = makeRng(919191);
      let cmdSeq = 0;

      const playOneStep = async (app: ReturnType<typeof createServer>["app"]): Promise<boolean> => {
        const aSnap = await req<{
          version: number;
          view: MatchView;
          legalActions: Action[];
          resolution: { resolutionId: string; choiceIndex: number } | null;
        }>(app, "GET", `/matches/${matchId}`, { token: tokens.alice });
        expect(aSnap.status).toBe(200);
        if (aSnap.body.view.status.finished) return true;

        if (aSnap.body.resolution && aSnap.body.view.pending) {
          const chooser = aSnap.body.view.pending.seat;
          const cSnap =
            chooser === "alice"
              ? aSnap
              : await req<typeof aSnap.body>(app, "GET", `/matches/${matchId}`, { token: tokens[chooser]! });
          const pending = cSnap.body.view.pending!;
          if (!pending.own) throw new Error("expected chooser to receive own pending choice");
          const enabled = pending.options.filter((o) => o.enabled !== false).map((o) => o.id);
          const max = Math.min(pending.max, enabled.length);
          const min = Math.min(pending.min, max);
          const count = min === max ? min : min + randInt(max - min + 1);
          const selected = enabled.slice(0, count);
          const ans = await req<{ view: MatchView }>(app, "POST", `/matches/${matchId}/commands`, {
            token: tokens[chooser],
            body: {
              commandId: `cmd-${++cmdSeq}`,
              resolutionId: cSnap.body.resolution!.resolutionId,
              choiceIndex: cSnap.body.resolution!.choiceIndex,
              selected,
            },
          });
          expect(ans.status).toBe(200);
          return ans.body.view.status.finished;
        }

        let actor: Seat = "alice";
        let actions = aSnap.body.legalActions;
        let expectedVersion = aSnap.body.version;
        if (actions.length === 0) {
          const bSnap = await req<{ version: number; view: MatchView; legalActions: Action[] }>(
            app,
            "GET",
            `/matches/${matchId}`,
            { token: tokens.bob },
          );
          actor = "bob";
          actions = bSnap.body.legalActions;
          expectedVersion = bSnap.body.version;
        }
        expect(actions.length).toBeGreaterThan(0);
        const rawAction = actions[randInt(actions.length)]!;
        const { seat: _omit, ...clientAction } = rawAction as Record<string, unknown>;
        const res = await req<{ view: MatchView }>(app, "POST", `/matches/${matchId}/commands`, {
          token: tokens[actor],
          body: { commandId: `cmd-${++cmdSeq}`, expectedVersion, action: clientAction },
        });
        expect(res.status).toBe(200);
        return res.body.view.status.finished;
      };

      let finished = false;
      for (let i = 0; i < 12 && !finished; i++) finished = await playOneStep(srv.app);

      srv.close();
      await pumpSse;
      expect(bobStreamSeqs.length).toBeGreaterThan(0);
      for (let i = 1; i < bobStreamSeqs.length; i++) {
        expect(bobStreamSeqs[i]!).toBe(bobStreamSeqs[i - 1]! + 1);
      }
      const allSse = bobSseChunks.join("");
      expect(allSse).not.toContain('"karmaGuard"');
      expect(allSse).not.toContain('"dogmaContext"');
      expect(allSse).not.toContain('"f106PendingDraws"');
      expect(allSse).not.toContain('"subGameStack"');
      expect(allSse).not.toContain('"rng"');

      // Drifted figuresPlugin codeHash must fail closed with RULESET_MISMATCH!
      const driftedSrv = createServer({ store: new SqliteMatchStore(dbPath), registry: driftedRegistry() });
      try {
        const driftedSnap = await req(driftedSrv.app, "GET", `/matches/${matchId}`, { token: tokens.alice });
        expect(driftedSnap.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(driftedSnap.body)).toContain("RULESET_MISMATCH");
      } finally {
        driftedSrv.close();
      }

      // Restart with valid registry and play to completion
      srv = createServer({ store: new SqliteMatchStore(dbPath), registry: validRegistry() });
      for (let step = 0; step < 5000 && !finished; step++) finished = await playOneStep(srv.app);
      expect(finished).toBe(true);

      const replayRes = await req<ReplayBundle>(srv.app, "GET", `/matches/${matchId}/replay`, { token: tokens.alice });
      expect(replayRes.status).toBe(200);
      const verified = verifyReplayBundle(validRegistry(), replayRes.body);
      expect(verified.status.finished).toBe(true);
      expect(() => verifyReplayBundle(driftedRegistry(), replayRes.body)).toThrow("RULESET_MISMATCH");
    } finally {
      srv.close();
      const { rmSync } = await import("node:fs");
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
    }
  }, 60_000);
});
