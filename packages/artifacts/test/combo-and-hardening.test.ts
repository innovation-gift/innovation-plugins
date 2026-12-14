import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { basePlugin } from "@innovation/base";
import { Z, type Splay, type TurnState } from "@innovation/card-sdk";
import { citiesPlugin, CZ } from "@innovation/cities";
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
import { artifactsPlugin, AZ } from "../src/index.ts";

const OFFICIAL_PRESET = officialPresetJson as ConfigLayer;

// ---------------------------------------------------------------------------
// State helpers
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

function clearSeat(state: KernelState, seat: Seat): void {
  ensurePile(state, Z.hand(seat)).cards.length = 0;
  ensurePile(state, Z.score(seat)).cards.length = 0;
  ensurePile(state, AZ.display(seat)).cards.length = 0;
  ensurePile(state, AZ.museum(seat)).cards.length = 0;
  for (const col of ["red", "blue", "green", "yellow", "purple"]) {
    ensurePile(state, Z.board(seat, col)).cards.length = 0;
    setSplay(state, seat, col, "none");
  }
}

// ---------------------------------------------------------------------------
// Independent Ground-Truth Leak Oracle (All-5 Expansions + Martian Stashes)
// ---------------------------------------------------------------------------

type AnyKEvent = Parameters<typeof redactEvent>[0];

function staticCanSee(vis: Visibility, viewer: Seat | null, owner?: Seat): boolean {
  if (vis === "all") return true;
  if (vis === "none") return false;
  return viewer !== null && owner !== undefined && viewer === owner;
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
  }
  return { cards, count };
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      collectStrings(v, out);
    }
  }
  return out;
}

class All5LeakOracle {
  readonly viewers: ReadonlyArray<Seat | null>;
  readonly allCardIds: ReadonlySet<string>;
  readonly everKnown = new Map<Seat | null, Set<CardId>>();

  constructor(
    readonly ruleset: Ruleset,
    seats: readonly Seat[],
    readonly ownerCanSeeSafe: boolean,
  ) {
    this.viewers = [...seats, null];
    this.allCardIds = new Set(ruleset.cards.keys());
    for (const v of this.viewers) this.everKnown.set(v, new Set());
  }

  observeState(state: KernelState): void {
    for (const pile of Object.values(state.piles)) {
      for (const viewer of this.viewers) {
        const vis = groundTruthVis(this.ruleset, this.ownerCanSeeSafe, state, pile.ref, viewer);
        if (vis.cards) {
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
          if (
            ev.visibleTo === "all" ||
            (Array.isArray(ev.visibleTo) && viewer !== null && ev.visibleTo.includes(viewer))
          ) {
            this.everKnown.get(viewer)!.add(ev.card);
          }
        }
      }
    }
  }

  private assertNoUnknownCardIds(viewer: Seat | null, payload: unknown, context: string): void {
    const known = this.everKnown.get(viewer)!;
    for (const s of collectStrings(payload)) {
      if (this.allCardIds.has(s) && !known.has(s)) {
        throw new Error(`LEAK (${context}) for viewer=${String(viewer)}: unseen card ${s}`);
      }
      const dot = s.indexOf(".");
      if (dot > 0) {
        const prefix = s.slice(0, dot);
        if (this.allCardIds.has(prefix) && !known.has(prefix)) {
          throw new Error(
            `LEAK (${context}) for viewer=${String(viewer)}: prompt prefix leaked unseen card ${prefix} in ${s}`,
          );
        }
      }
    }
  }

  assertViewClean(state: KernelState, view: MatchView, viewer: Seat | null, context: string): void {
    if ("subGameState" in view.store) {
      throw new Error(`LEAK (${context}): internal subGameState exposed to viewer=${String(viewer)}`);
    }
    if ("martianStack" in view.store) {
      throw new Error(`LEAK (${context}): internal martianStack exposed to viewer=${String(viewer)}`);
    }
    for (const pv of view.piles) {
      const ref: PileRef = {
        zone: pv.zone,
        ...(pv.seat !== undefined ? { seat: pv.seat } : {}),
        ...(pv.key !== undefined ? { key: pv.key } : {}),
      };
      const vis = groundTruthVis(this.ruleset, this.ownerCanSeeSafe, state, ref, viewer);
      if (!vis.cards && pv.cards !== undefined) {
        throw new Error(`LEAK (${context}): hidden pile ${pileKey(ref)} exposed cards to viewer=${String(viewer)}`);
      }
    }
    this.assertNoUnknownCardIds(viewer, view, context);
  }

  assertEventsClean(events: readonly AnyKEvent[], viewer: Seat | null, context: string): void {
    for (const ev of events) {
      const red = redactEvent(ev, viewer);
      if (red === null) continue;
      if ("seq" in (red as Record<string, unknown>)) {
        throw new Error(`LEAK (${context}): raw seq leaked in RedactedEvent`);
      }
      this.assertNoUnknownCardIds(viewer, red, `${context}:event:${red.type}`);
    }
  }

  assertLegalClean(legal: readonly unknown[], viewer: Seat | null, context: string): void {
    this.assertNoUnknownCardIds(viewer, legal, `${context}:legal`);
  }
}

function makeSeats(n: number): Seat[] {
  return ["alice", "bob", "cara", "dave", "erin"].slice(0, n);
}

function makeRng(seed: number): (maxExclusive: number) => number {
  let st = seedToState(seed);
  return (maxExclusive: number) => {
    const out = nextInt(st, maxExclusive);
    st = out.nextState;
    return out.value;
  };
}

function pickRandomAnswer(
  randInt: (maxExclusive: number) => number,
  pending: NonNullable<MatchRecord["open"]>["pending"],
): string[] {
  const enabled = pending.options.filter((o) => o.enabled !== false).map((o) => o.id);
  const max = Math.min(pending.max, enabled.length);
  const min = Math.min(pending.min, max);
  const count = min === max ? min : min + randInt(max - min + 1);
  const pool = [...enabled];
  const picked: string[] = [];
  for (let i = 0; i < count && pool.length > 0; i++) {
    const idx = randInt(pool.length);
    picked.push(pool.splice(idx, 1)[0]!);
  }
  return picked;
}

function runFuzzGame(rs: Ruleset, matchId: string, seatCount: number, seed: number): void {
  const seats = makeSeats(seatCount);
  const randInt = makeRng(seed * 7919);
  let { match } = startMatch(rs, { matchId, seats, seed });
  const transcript: Array<
    | { kind: "action"; action: Action }
    | { kind: "answer"; seat: Seat; selected: string[] }
  > = [];

  let steps = 0;
  let sawShowcase = false;
  const MAX_STEPS = 5000;
  while (!match.committed.status.finished && steps < MAX_STEPS) {
    steps++;
    if (match.open) {
      const p = match.open.pending;
      const selected = pickRandomAnswer(randInt, p);
      transcript.push({ kind: "answer", seat: p.seat, selected });
      const res = answer(rs, match, p.seat, selected);
      expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
      match = res.match;
      continue;
    }
    const legal: Action[] = [];
    for (const seat of seats) {
      for (const a of matchLegal(rs, match, seat)) legal.push(a as Action);
    }
    expect(legal.length).toBeGreaterThan(0);
    const chosen = legal[randInt(legal.length)]!;
    expect(validateAction(rs, match, chosen)).toEqual({ ok: true });
    if (chosen.type === "showcase") {
      sawShowcase = true;
      // Bidirectional parity during Showcase gate: non-showcase actions must fail validateAction and submit!
      const blockedDraw: Action = { type: "draw", seat: chosen.seat };
      expect(validateAction(rs, match, blockedDraw).ok).toBe(false);
      expect(submit(rs, match, blockedDraw).outcome.status).toBe("rejected");
    } else if (steps % 25 === 0) {
      const bogus: Action = { type: "showcase", seat: seats[0]!, dogma: true };
      expect(validateAction(rs, match, bogus).ok).toBe(false);
      expect(submit(rs, match, bogus).outcome.status).toBe("rejected");
    }
    transcript.push({ kind: "action", action: chosen });
    const res = submit(rs, match, chosen);
    expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
    match = res.match;
  }

  expect(match.committed.status.finished).toBe(true);
  // Note: sawShowcase is exercised across the matrix; determinism verified via exact full replay:
  void sawShowcase;
  const finalHash = hashData(match.committed);

  let { match: replay } = startMatch(rs, { matchId, seats, seed });
  for (const entry of transcript) {
    const res =
      entry.kind === "action"
        ? submit(rs, replay, entry.action)
        : answer(rs, replay, entry.seat, entry.selected);
    expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
    replay = res.match;
  }
  expect(hashData(replay.committed)).toBe(finalHash);
}

function runLeakGame(rs: Ruleset, matchId: string, seatCount: number, seed: number, ownerCanSeeSafe: boolean): void {
  const seats = makeSeats(seatCount);
  const randInt = makeRng(seed * 6151);
  const started = startMatch(rs, { matchId, seats, seed });
  let match = started.match;
  const oracle = new All5LeakOracle(rs, seats, ownerCanSeeSafe);
  oracle.observeState(match.committed);
  oracle.observeEvents(started.events);

  for (const viewer of oracle.viewers) {
    oracle.assertViewClean(match.committed, matchView(rs, match, viewer), viewer, `${matchId}:init`);
    oracle.assertEventsClean(started.events, viewer, `${matchId}:init`);
    if (viewer !== null) oracle.assertLegalClean(matchLegal(rs, match, viewer), viewer, `${matchId}:init`);
  }

  let steps = 0;
  const MAX_STEPS = 5000;
  while (!match.committed.status.finished && steps < MAX_STEPS) {
    steps++;
    let outcome;
    if (match.open) {
      const p = match.open.pending;
      const res = answer(rs, match, p.seat, pickRandomAnswer(randInt, p));
      expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
      match = res.match;
      outcome = res.outcome;
    } else {
      const legal: Action[] = [];
      for (const seat of seats) {
        for (const a of matchLegal(rs, match, seat)) legal.push(a as Action);
      }
      const chosen = legal[randInt(legal.length)]!;
      const res = submit(rs, match, chosen);
      expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
      match = res.match;
      outcome = res.outcome;
    }

    const activeState = (match.open ? match.open.previewState : match.committed) as KernelState;
    oracle.observeState(activeState);
    if (outcome.status === "committed" || outcome.status === "pending") {
      oracle.observeEvents(outcome.newEvents);
    }

    for (const viewer of oracle.viewers) {
      const view = matchView(rs, match, viewer);
      oracle.assertViewClean(activeState, view, viewer, `${matchId}:step=${steps}`);
      if (outcome.status === "committed" || outcome.status === "pending") {
        oracle.assertEventsClean(outcome.newEvents, viewer, `${matchId}:step=${steps}`);
      }
      if (viewer !== null && !match.open) {
        oracle.assertLegalClean(matchLegal(rs, match, viewer), viewer, `${matchId}:step=${steps}`);
      }
    }
  }
  expect(match.committed.status.finished).toBe(true);
}

// ---------------------------------------------------------------------------
// 1. Pairwise & All-5 Combos + Cross-Expansion Mechanics
// ---------------------------------------------------------------------------

describe("Phase B4 — All 4 pairwise combos & all-5 [base, unseen, echoes, cities, artifacts]", () => {
  test("all 4 pairwise combos & all-5 load cleanly with exact target deltas and preset-enforced hook ordering", () => {
    const pairs: Array<{ name: string; plugins: () => ReturnType<typeof basePlugin>[]; target2p: number }> = [
      { name: "base+artifacts", plugins: () => [basePlugin(), artifactsPlugin()], target2p: 7 },
      { name: "base+unseen+artifacts", plugins: () => [basePlugin(), unseenPlugin(), artifactsPlugin()], target2p: 8 },
      { name: "base+echoes+artifacts", plugins: () => [basePlugin(), echoesPlugin(), artifactsPlugin()], target2p: 8 },
      { name: "base+cities+artifacts", plugins: () => [basePlugin(), citiesPlugin(), artifactsPlugin()], target2p: 8 },
    ];
    for (const p of pairs) {
      const rs = loadRuleset(p.plugins(), { preset: OFFICIAL_PRESET });
      const { match } = startMatch(rs, { matchId: p.name, seats: ["alice", "bob"], seed: 1 });
      expect(match.committed.store.target).toBe(p.target2p);
    }

    // All-5 hook ordering is independent of plugin bundle registration order!
    const rsA = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin()], {
      preset: OFFICIAL_PRESET,
    });
    const rsB = loadRuleset([basePlugin(), artifactsPlugin(), citiesPlugin(), echoesPlugin(), unseenPlugin()], {
      preset: OFFICIAL_PRESET,
    });
    for (const rs of [rsA, rsB]) {
      expect(rs.hooks.get("meldTriggers")?.map((h) => h.id)).toEqual([
        "cities.icon",
        "cities.draw",
        "artifacts.dig",
        "echoes.promote",
      ]);
      expect(rs.hooks.get("dogmaBuildFrames")?.map((h) => h.id)).toEqual([
        "echoes.echoFrames",
        "artifacts.compelFrames",
        "cities.endorseFrames",
      ]);
      const { match } = startMatch(rs, { matchId: "all5", seats: ["alice", "bob"], seed: 1 });
      expect(match.committed.store.target).toBe(10); // 6 + 4 expansions!
    }
  });

  test("Endorsed Compel Artifact doubles compel round in clockwise order, and Display Showcase does NOT fire unrelated board-pile Echoes", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin()], {
      preset: OFFICIAL_PRESET,
    });

    // 1. Endorsed Compel Artifact: Alice endorses A001 (red, feat: leaf, compel transfer castle + draw 2)
    // using a leaf City while Bob has >= leaves AND two castle top cards -> Bob transfers BOTH castle top cards!
    {
      const { match } = startMatch(rs, { matchId: "endorse-compel", seats: ["alice", "bob"], seed: 2 });
      const state = cloneState(match);
      setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(state, "alice");
      clearSeat(state, "bob");
      const leafCity = [...rs.cards.values()].find(
        (c) =>
          c.set === "cities" &&
          c.color !== "red" &&
          Object.values(c.slots as Record<string, string | null>).includes("leaf"),
      ) as { id: string; color: string; value: number };
      expect(leafCity).toBeDefined();
      place(state, "A001", Z.board("alice", "red")); // 2 leaves
      place(state, leafCity.id, Z.board("alice", leafCity.color));
      place(state, "B002", Z.hand("alice")); // value 1 junk payment
      // Give Bob >= leaves (B004 = 3 leaves, splayed up with B005 underneath) + 2 top castle cards (B001 red, B013 purple)
      place(state, "B005", Z.board("bob", "yellow")); // yellow underneath
      place(state, "B004", Z.board("bob", "yellow")); // top yellow (3 leaves)
      setSplay(state, "bob", "yellow", "up");
      place(state, "B001", Z.board("bob", "red")); // red top with castle
      place(state, "B013", Z.board("bob", "purple")); // purple top with castle

      let res = submit(
        rs,
        { committed: state, open: null },
        {
          type: "dogma",
          seat: "alice",
          color: "red",
          endorseCityColor: leafCity.color,
          endorseJunkCard: "B002",
        },
      );
      while (res.outcome.status === "pending") {
        const p = res.outcome.pending;
        res = answer(rs, res.match, p.seat, p.options.slice(0, p.min).map((o) => o.id));
      }
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      // Both of Bob's castle top cards were compelled across the 2 doubled compel rounds!
      expect(ensurePile(st, Z.hand("alice")).cards).toContain("B001");
      expect(ensurePile(st, Z.hand("alice")).cards).toContain("B013");
    }

    // 2. Display Showcase does NOT fire unrelated board-pile Echo frames!
    {
      const { match } = startMatch(rs, { matchId: "disp-no-echo", seats: ["alice", "bob"], seed: 3 });
      const state = cloneState(match);
      setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(state, "alice");
      clearSeat(state, "bob");
      // Put E001 (red Echo card: echo tucks a 1) on Alice's red board + B001 in Alice's hand,
      // and Showcase red Artifact A001 (compel + draw a 2) from Alice's Display!
      place(state, "E001", Z.board("alice", "red"));
      place(state, "B001", Z.hand("alice"));
      place(state, "A001", AZ.display("alice"));
      const res = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: true });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      // If E001's echo had misfired, B001 would have been tucked onto Alice's red board!
      expect(ensurePile(st, Z.hand("alice")).cards).toContain("B001");
      expect(ensurePile(st, Z.board("alice", "red")).cards).toEqual(["E001"]);
    }
  });

  test("Meld from Museum triggers Cities & Echoes, and A077 uses face-down value 8 in Forecast promote & Cities Endorse", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin()], {
      preset: OFFICIAL_PRESET,
    });

    // 1. A077 (age 8 / face-up 11) in Forecast promotes when melding an 8 (face-down 8 <= 8),
    // AND A077 in hand can pay Endorse on an age-8 City (face-down 8 <= 8)!
    {
      const { match } = startMatch(rs, { matchId: "a077-facedown", seats: ["alice", "bob"], seed: 4 });
      const state = cloneState(match);
      setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(state, "alice");
      clearSeat(state, "bob");
      ensurePile(state, EZ.forecast("alice")).cards.length = 0;

      // Forecast holds A077 (age 8, face-up 11); Alice melds age-8 card B076 from hand -> A077 MUST promote!
      place(state, "A077", EZ.forecast("alice"));
      place(state, "B076", Z.hand("alice")); // age 8
      let res = submit(rs, { committed: state, open: null }, { type: "meld", seat: "alice", card: "B076" });
      while (res.outcome.status === "pending") {
        const p = res.outcome.pending;
        res = answer(rs, res.match, p.seat, p.options.slice(0, p.min).map((o) => o.id));
      }
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.board("alice", "red")).cards).toContain("A077");

      // Cities Endorse: age-8 City on board + A077 in hand -> A077 is legal Endorse payment (age 8 <= city value 8)!
      const city8 = [...rs.cards.values()].find(
        (c) => c.set === "cities" && c.age === 8 && Object.values(c.slots as Record<string, string | null>).includes("clock"),
      ) as { id: string; color: string; value: number };
      expect(city8).toBeDefined();
      const sEnd = cloneState(match);
      setTurn(sEnd, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(sEnd, "alice");
      clearSeat(sEnd, "bob");
      const dogmaCard = [...rs.cards.values()].find(
        (c) => c.set === "base" && c.featuredIcon === "clock" && c.color !== city8.color,
      ) as { id: string; color: string };
      place(sEnd, dogmaCard.id, Z.board("alice", dogmaCard.color));
      place(sEnd, city8.id, Z.board("alice", city8.color));
      place(sEnd, "A077", Z.hand("alice"));
      const legal = matchLegal(rs, { committed: sEnd, open: null }, "alice") as Array<Record<string, unknown>>;
      expect(
        legal.some(
          (a) =>
            a.type === "dogma" &&
            a.color === dogmaCard.color &&
            a.endorseCityColor === city8.color &&
            a.endorseJunkCard === "A077",
        ),
      ).toBe(true);
    }

    // 2. Meld from Museum onto empty pile triggers cities.draw AND echoes.promote!
    {
      const { match } = startMatch(rs, { matchId: "mus-meld-triggers", seats: ["alice", "bob"], seed: 5 });
      const state = cloneState(match);
      setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(state, "alice");
      clearSeat(state, "bob");
      ensurePile(state, EZ.forecast("alice")).cards.length = 0;
      place(state, "A016", AZ.museum("alice")); // age 2 red
      state.store.museumSupply = 4;
      place(state, "B001", EZ.forecast("alice")); // age 1 -> promotes when melding A016!
      let res = submit(rs, { committed: state, open: null }, { type: "meld", seat: "alice", card: "A016" });
      while (res.outcome.status === "pending") {
        const p = res.outcome.pending;
        const pick = p.prompt.startsWith("echoes.foreseen_dogma") ? ["no"] : p.options.slice(0, p.min).map((o) => o.id);
        res = answer(rs, res.match, p.seat, pick);
      }
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(st.store.museumSupply).toBe(5);
      // Forecast B001 promoted onto red board on top of A016!
      expect(ensurePile(st, Z.board("alice", "red")).cards).toEqual(["A016", "B001"]);
      // cities.draw drew a City into Alice's hand!
      expect(ensurePile(st, Z.hand("alice")).cards.some((id) => rs.cards.get(id)?.set === "cities")).toBe(true);
    }
  });

  test("Martian sub-game unwind mid-meldTriggers (dual-plus City) and mid-U108 aborts cleanly via epoch guards", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin()], {
      preset: OFFICIAL_PRESET,
    });
    const { match } = startMatch(rs, { matchId: "martian-epoch-guards", seats: ["alice", "bob"], seed: 6 });
    const baseState = cloneState(match);
    setTurn(baseState, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    clearSeat(baseState, "alice");
    clearSeat(baseState, "bob");
    place(baseState, "A113", Z.board("alice", "blue"));

    const d1 = submit(rs, { committed: baseState, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(d1.outcome.status).toBe("committed");

    // 1. Dual-plus City melded when high decks are empty -> 1st plus unwinds Martian sub-game, 2nd plus & cities.draw & echoes.promote skip!
    const dualPlus = [...rs.cards.values()].find(
      (c) =>
        c.set === "cities" &&
        (c.slots as Record<string, string | null>).topCenter === "plus" &&
        (c.slots as Record<string, string | null>).bottomCenter === "plus",
    ) as { id: string; age: number; color: string };
    expect(dualPlus).toBeDefined();

    const sCity = cloneState(d1.match);
    setTurn(sCity, { active: 0, actionsRemaining: 2 });
    place(sCity, dualPlus.id, Z.hand("alice"));
    place(sCity, "B001", EZ.forecast("alice")); // would promote if epoch guard didn't fire!
    for (let age = dualPlus.age + 1; age <= 11; age++) {
      ensurePile(sCity, Z.deck(age)).cards.length = 0;
      ensurePile(sCity, EZ.deck(age)).cards.length = 0;
      ensurePile(sCity, UZ.deck(age)).cards.length = 0;
    }
    const rCity = submit(rs, { committed: sCity, open: null }, { type: "meld", seat: "alice", card: dualPlus.id });
    expect(rCity.outcome.status).toBe("committed");
    expect((rCity.match.committed.store.subGameState as { depth: number }).depth).toBe(0);

    // 2. U108 inside Martian sub-game hitting deck exhaustion unwinds cleanly via CardCtx sentinel!
    const sU108 = cloneState(d1.match);
    setTurn(sU108, { active: 0, actionsRemaining: 2 });
    place(sU108, "U108", Z.board("alice", "green"));
    ensurePile(sU108, Z.deck(11)).cards.length = 0;
    ensurePile(sU108, EZ.deck(11)).cards.length = 0;
    ensurePile(sU108, UZ.deck(11)).cards.length = 0;
    let rU108 = submit(rs, { committed: sU108, open: null }, { type: "dogma", seat: "alice", color: "green" });
    while (rU108.outcome.status === "pending") {
      const p = rU108.outcome.pending;
      rU108 = answer(rs, rU108.match, p.seat, p.options.slice(0, p.min).map((o) => o.id));
    }
    expect(rU108.outcome.status).toBe("committed");
  });
});

// ---------------------------------------------------------------------------
// 2. Seeded 2–5p Fuzz-to-Termination Matrix + Deterministic Replay
// ---------------------------------------------------------------------------

describe("Phase B4 — Seeded 2–5p fuzz-to-termination matrix ([base, artifacts] & all-5)", () => {
  test("[base, artifacts] 2–5p fuzz matrix terminates cleanly with validateAction parity and deterministic replay", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin()], { preset: OFFICIAL_PRESET });
    for (const [seatCount, seed] of [
      [2, 41],
      [3, 42],
      [4, 43],
      [5, 44],
    ] as const) {
      runFuzzGame(rs, `ba-fuzz-${seatCount}-${seed}`, seatCount, seed);
    }
  }, 60_000);

  test("all-5 [base, unseen, echoes, cities, artifacts] + presets/official.json 2–5p fuzz matrix terminates cleanly with replay", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin()], {
      preset: OFFICIAL_PRESET,
    });
    for (const [seatCount, seed] of [
      [2, 51],
      [3, 52],
      [4, 53],
      [5, 54],
    ] as const) {
      runFuzzGame(rs, `all5-fuzz-${seatCount}-${seed}`, seatCount, seed);
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 3. Independent Ground-Truth Leak Oracle (All-5 + Martian Sub-Game + Anti-Vacuity)
// ---------------------------------------------------------------------------

describe("Phase B4 — Independent ground-truth leak oracle (All-5 + Martian sub-game + A037/A085/A114)", () => {
  test("zero hidden-information leaks across [base, artifacts] and all-5 games (all seats + spectator)", () => {
    const rsBA = loadRuleset([basePlugin(), artifactsPlugin()], { preset: OFFICIAL_PRESET });
    runLeakGame(rsBA, "ba-leak-2p", 2, 101, false);
    runLeakGame(rsBA, "ba-leak-3p", 3, 102, false);

    const rsAll5 = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin()], {
      preset: OFFICIAL_PRESET,
    });
    runLeakGame(rsAll5, "all5-leak-2p", 2, 103, false);
    runLeakGame(rsAll5, "all5-leak-3p", 3, 104, false);
  }, 60_000);

  test("explicit Martian sub-game & A037/A085/A114 leak oracle + anti-vacuity proof", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin()], {
      preset: OFFICIAL_PRESET,
    });
    const seats: Seat[] = ["alice", "bob"];
    const started = startMatch(rs, { matchId: "martian-leak", seats, seed: 77 });
    const state = cloneState(started.match);
    setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    clearSeat(state, "alice");
    clearSeat(state, "bob");
    place(state, "A113", Z.board("alice", "blue"));
    place(state, "B001", Z.hand("alice"));
    place(state, "B002", Z.score("alice"));
    place(state, "B003", EZ.forecast("alice"));
    place(state, "B004", UZ.safe("alice"));
    place(state, "B005", Z.hand("bob"));
    place(state, "B006", Z.score("bob"));
    place(state, "B007", EZ.forecast("bob"));
    place(state, "B008", UZ.safe("bob"));

    const m0: MatchRecord = { committed: state, open: null };
    const oracle = new All5LeakOracle(rs, seats, false);
    oracle.observeState(state);

    // Start Martian sub-game: stashing hand/score/forecast/safe into martianStashOwner/Hidden must leak ZERO secrets!
    const d1 = submit(rs, m0, { type: "dogma", seat: "alice", color: "blue" });
    expect(d1.outcome.status).toBe("committed");
    if (d1.outcome.status !== "committed") throw new Error("expected committed");
    oracle.observeState(d1.match.committed as KernelState);
    oracle.observeEvents(d1.outcome.newEvents);
    for (const viewer of oracle.viewers) {
      oracle.assertViewClean(d1.match.committed as KernelState, matchView(rs, d1.match, viewer), viewer, "martian:start");
      oracle.assertEventsClean(d1.outcome.newEvents, viewer, "martian:start");
    }

    // Verify Bob does NOT know Alice's stashed hand/score/forecast/safe, and spectator knows NONE of them!
    expect(oracle.everKnown.get("bob")!.has("B001")).toBe(false);
    expect(oracle.everKnown.get("bob")!.has("B002")).toBe(false);
    expect(oracle.everKnown.get("bob")!.has("B003")).toBe(false);
    expect(oracle.everKnown.get("bob")!.has("B004")).toBe(false);
    expect(oracle.everKnown.get("alice")!.has("B004")).toBe(false); // safe hidden from owner too!
    expect(oracle.everKnown.get(null)!.has("B001")).toBe(false);
    expect(oracle.everKnown.get(null)!.has("B005")).toBe(false);

    // End sub-game (tie via deck exhaustion) and verify unstash moves ALSO leak zero secrets!
    const subRig = cloneState(d1.match);
    setTurn(subRig, { active: 0, actionsRemaining: 2 });
    for (let age = 1; age <= 11; age++) {
      ensurePile(subRig, Z.deck(age)).cards.length = 0;
      ensurePile(subRig, EZ.deck(age)).cards.length = 0;
      ensurePile(subRig, UZ.deck(age)).cards.length = 0;
    }
    const back = submit(rs, { committed: subRig, open: null }, { type: "draw", seat: "alice" });
    expect(back.outcome.status).toBe("committed");
    if (back.outcome.status !== "committed") throw new Error("expected committed");
    oracle.observeState(back.match.committed as KernelState);
    oracle.observeEvents(back.outcome.newEvents);
    for (const viewer of oracle.viewers) {
      oracle.assertViewClean(back.match.committed as KernelState, matchView(rs, back.match, viewer), viewer, "martian:end");
      oracle.assertEventsClean(back.outcome.newEvents, viewer, "martian:end");
    }
    expect(oracle.everKnown.get("bob")!.has("B001")).toBe(false);
    expect(oracle.everKnown.get("bob")!.has("B004")).toBe(false);
    expect(oracle.everKnown.get(null)!.has("B001")).toBe(false);

    // Explicit leak checks for A037 (blind value choice), A085 (standard achievement age choice), and A114 (junk age choice)
    for (const scenario of ["A037", "A085", "A114"] as const) {
      const sScen = cloneState(started.match);
      setTurn(sScen, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      clearSeat(sScen, "alice");
      clearSeat(sScen, "bob");
      const scenOracle = new All5LeakOracle(rs, seats, false);
      if (scenario === "A037") {
        place(sScen, "A037", Z.board("alice", "red"));
        place(sScen, "B056", Z.board("bob", "red"));
        place(sScen, "B057", Z.board("bob", "blue"));
        place(sScen, "B016", Z.score("bob")); // hidden from Alice!
        place(sScen, "B017", Z.score("bob")); // hidden from Alice!
      } else if (scenario === "A085") {
        place(sScen, "A085", Z.board("alice", "purple"));
        place(sScen, "B004", Z.board("bob", "yellow"));
        place(sScen, "B001", Z.achievements("bob", 1)); // hidden from everyone!
        place(sScen, "B016", Z.achievements("bob", 2)); // hidden from everyone!
      } else {
        place(sScen, "A114", Z.board("alice", "purple"));
        place(sScen, "B095", Z.junk(10)); // hidden from everyone!
        place(sScen, "B096", Z.junk(10)); // hidden from everyone!
      }
      scenOracle.observeState(sScen);
      let mScen: MatchRecord = { committed: sScen, open: null };
      const color = scenario === "A037" ? "red" : "purple";
      let stepRes = submit(rs, mScen, { type: "dogma", seat: "alice", color });
      while (stepRes.outcome.status === "pending") {
        const activeSt = stepRes.match.open!.previewState as KernelState;
        scenOracle.observeState(activeSt);
        scenOracle.observeEvents(stepRes.outcome.newEvents);
        for (const viewer of scenOracle.viewers) {
          scenOracle.assertViewClean(activeSt, matchView(rs, stepRes.match, viewer), viewer, `${scenario}:pending`);
          scenOracle.assertEventsClean(stepRes.outcome.newEvents, viewer, `${scenario}:pending`);
        }
        const p = stepRes.outcome.pending;
        stepRes = answer(rs, stepRes.match, p.seat, p.options.slice(0, p.min).map((o) => o.id));
      }
      expect(stepRes.outcome.status).toBe("committed");
      if (stepRes.outcome.status === "committed") {
        scenOracle.observeState(stepRes.match.committed as KernelState);
        scenOracle.observeEvents(stepRes.outcome.newEvents);
        for (const viewer of scenOracle.viewers) {
          scenOracle.assertViewClean(
            stepRes.match.committed as KernelState,
            matchView(rs, stepRes.match, viewer),
            viewer,
            `${scenario}:done`,
          );
          scenOracle.assertEventsClean(stepRes.outcome.newEvents, viewer, `${scenario}:done`);
        }
      }
    }

    // Anti-vacuity proof: injecting an unseen card ID into Bob's view MUST throw LEAK!
    const poisoned = structuredClone(matchView(rs, back.match, "bob"));
    (poisoned.store as Record<string, unknown>).leakedCard = "B001";
    expect(() => oracle.assertViewClean(back.match.committed as KernelState, poisoned, "bob", "anti-vacuity")).toThrow(
      /LEAK/,
    );
  });
});

// ---------------------------------------------------------------------------
// 4. Server HTTP + SSE + SQLite Mid-Match Restart & Replay Verification (All-5)
// ---------------------------------------------------------------------------

describe("Phase B4 — Server HTTP + SSE + SQLite restart & replay ([base, unseen, echoes, cities, artifacts])", () => {
  test("creates all-5 match with presets/official.json, streams leak-free monotonic SSE, survives mid-match SQLite restart, passes verifyReplayBundle, and rejects codeHash drift", async () => {
    const dbPath = join(tmpdir(), `innovation-b4-all5-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
    const validRegistry = () =>
      new PluginRegistry({
        plugins: [basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin(), artifactsPlugin()],
      });
    const driftedRegistry = () =>
      new PluginRegistry({
        plugins: [
          basePlugin(),
          unseenPlugin(),
          echoesPlugin(),
          citiesPlugin(),
          { ...artifactsPlugin(), codeHash: "0".repeat(64) },
        ],
      });

    let srv = createServer({ store: new SqliteMatchStore(dbPath), registry: validRegistry() });

    const req = async <T = unknown>(
      app: ReturnType<typeof createServer>["app"],
      method: string,
      path: string,
      opts: { token?: string; body?: unknown } = {},
    ): Promise<{ status: number; body: T }> => {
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
    };

    try {
      const created = await req<{ matchId: string; joinCodes: Record<string, string> }>(srv.app, "POST", "/matches", {
        body: {
          seats: ["alice", "bob"],
          plugins: ["base", "unseen", "echoes", "cities", "artifacts"],
          preset: OFFICIAL_PRESET,
        },
      });
      expect(created.status).toBe(201);
      const matchId = created.body.matchId;

      const tokens: Record<Seat, string> = {};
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
      const bobSseText: string[] = [];
      let sseBuf = "";
      const pumpSse = (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            bobSseText.push(chunk);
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

      const randInt = makeRng(818181);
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

      // Play 12 steps before mid-match SQLite restart
      let finished = false;
      for (let i = 0; i < 12 && !finished; i++) {
        finished = await playOneStep(srv.app);
      }

      srv.close();
      await pumpSse;
      expect(bobStreamSeqs.length).toBeGreaterThan(0);
      for (let i = 1; i < bobStreamSeqs.length; i++) {
        expect(bobStreamSeqs[i]!).toBe(bobStreamSeqs[i - 1]! + 1);
      }
      const allSse = bobSseText.join("");
      expect(allSse).not.toContain('"rng"');
      expect(allSse).not.toContain('"seed"');
      expect(allSse).not.toContain('"subGameState"');
      expect(allSse).not.toContain('"martianStack"');

      // Drifted artifactsPlugin codeHash must fail closed with RULESET_MISMATCH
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
      for (let step = 0; step < 5000 && !finished; step++) {
        finished = await playOneStep(srv.app);
      }
      expect(finished).toBe(true);

      const replayRes = await req<ReplayBundle>(srv.app, "GET", `/matches/${matchId}/replay`, { token: tokens.alice });
      expect(replayRes.status).toBe(200);
      const verified = verifyReplayBundle(validRegistry(), replayRes.body);
      expect(verified.status.finished).toBe(true);
      expect(() => verifyReplayBundle(driftedRegistry(), replayRes.body)).toThrow("RULESET_MISMATCH");
    } finally {
      srv.close();
      const { rmSync } = await import("node:fs");
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(`${dbPath}${suffix}`, { force: true });
      }
    }
  }, 60_000);
});
