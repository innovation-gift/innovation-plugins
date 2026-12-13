import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { basePlugin } from "@innovation/base";
import { Z, type Splay, type TurnState } from "@innovation/card-sdk";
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
import {
  createServer,
  PluginRegistry,
  SqliteMatchStore,
  verifyReplayBundle,
  type ReplayBundle,
} from "@innovation/server";
import { unseenPlugin, UZ } from "@innovation/unseen";
import officialPresetJson from "../../../presets/official.json";
import { citiesPlugin, CZ } from "../src/index.ts";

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

function makeQueryProbeBundle(requires: string[]): NativePluginBundle {
  return {
    manifest: {
      id: "probe",
      version: "0.1.0",
      engineApi: "^0.1",
      requires,
      actions: [{ id: "probeQuery", handler: "actProbe", validate: "allow" }],
    },
    handlers: {
      allow: () => null,
      actProbe(ctx: Ctx, action: { target: Seat }) {
        const score = ctx.query<number>("base.scoreTotal", { seat: action.target });
        const ach = ctx.query<number>("base.achievementCount", { seat: action.target });
        ctx.reject("PROBE", { score, ach });
      },
    },
  };
}

function probeScore(rs: Ruleset, match: MatchRecord, target: Seat): { score: number; ach: number } {
  const res = submit(rs, match, { type: "probeQuery", seat: "alice", target });
  expect(res.outcome.status).toBe("rejected");
  if (res.outcome.status !== "rejected") throw new Error("expected probe rejection");
  expect(res.outcome.error.code).toBe("PROBE");
  return res.outcome.error.params as { score: number; ach: number };
}

// ---------------------------------------------------------------------------
// Independent Ground-Truth Leak Oracle (All-4 Expansions)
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

class All4LeakOracle {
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

function runFuzzGame(
  rs: Ruleset,
  matchId: string,
  seatCount: number,
  seed: number,
  bogusAction: (seats: Seat[]) => Action,
): void {
  const seats = makeSeats(seatCount);
  const randInt = makeRng(seed * 7919);
  let { match } = startMatch(rs, { matchId, seats, seed });
  const transcript: Array<
    | { kind: "action"; action: Action }
    | { kind: "answer"; seat: Seat; selected: string[] }
  > = [];

  let steps = 0;
  const MAX_STEPS = 4500;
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
    if (steps % 25 === 0) {
      const bogus = bogusAction(seats);
      expect(validateAction(rs, match, bogus).ok).toBe(false);
      expect(submit(rs, match, bogus).outcome.status).toBe("rejected");
    }
    transcript.push({ kind: "action", action: chosen });
    const res = submit(rs, match, chosen);
    expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
    match = res.match;
  }

  expect(match.committed.status.finished).toBe(true);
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
  const oracle = new All4LeakOracle(rs, seats, ownerCanSeeSafe);
  oracle.observeState(match.committed);
  oracle.observeEvents(started.events);

  for (const viewer of oracle.viewers) {
    oracle.assertViewClean(match.committed, matchView(rs, match, viewer), viewer, `${matchId}:init`);
    oracle.assertEventsClean(started.events, viewer, `${matchId}:init`);
    if (viewer !== null) oracle.assertLegalClean(matchLegal(rs, match, viewer), viewer, `${matchId}:init`);
  }

  let steps = 0;
  const MAX_STEPS = 4500;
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
// 1. Pairwise & All-4 Combos + Cross-Expansion Mechanics
// ---------------------------------------------------------------------------

describe("Phase B3 — Pairwise & All-4 expansion combos", () => {
  test("[base, cities] loads cleanly with and without presets/official.json (target +1)", () => {
    const rsNoPreset = loadRuleset([basePlugin(), citiesPlugin()]);
    const rsWithPreset = loadRuleset([basePlugin(), citiesPlugin()], { preset: OFFICIAL_PRESET });
    const m1 = startMatch(rsNoPreset, { matchId: "bc-1", seats: ["alice", "bob"], seed: 1 }).match;
    const m2 = startMatch(rsWithPreset, { matchId: "bc-2", seats: ["alice", "bob"], seed: 1 }).match;
    expect(m1.committed.store.target).toBe(7);
    expect(m2.committed.store.target).toBe(7);
  });

  test("[base, unseen, cities]: target +2, safe + Cities active, and U091 Teleprompter ignores citiesDeck", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), citiesPlugin()], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" } } } },
    });
    const { match: initial } = startMatch(rs, { matchId: "buc-u091", seats: ["alice", "bob"], seed: 11 });
    expect(initial.committed.store.target).toBe(8); // 2p: 6 + 1 + 1

    // Put U091 on alice's green board and verify choose_deck offers ONLY deck:* and unseenDeck:*, NEVER citiesDeck:*
    const state = cloneState(initial);
    setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(state, "U091", Z.board("alice", "green"));
    // Make sure citiesDeck:1 is non-empty
    expect(ensurePile(state, CZ.deck(1)).cards.length).toBeGreaterThan(0);

    const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "green" });
    expect(res.outcome.status).toBe("pending");
    if (res.outcome.status !== "pending") throw new Error("expected U091 deck choice");
    expect(res.outcome.pending.prompt).toBe("U091.choose_deck");
    const optionIds = res.outcome.pending.options.map((o) => o.id);
    expect(optionIds.some((id) => id.startsWith("deck:"))).toBe(true);
    expect(optionIds.some((id) => id.startsWith("unseenDeck:"))).toBe(true);
    expect(optionIds.some((id) => id.startsWith("citiesDeck:"))).toBe(false);
  });

  test("[base, echoes, cities] + presets/official.json: hook order independent of bundle order, single-counted bonus score, Endorse + Echo frames, E114 double execution, E036 cross-seat splay City draw, and E111 zero-effect City meld", () => {
    // 1. Hook ordering under presets/official.json is identical regardless of bundle order
    const rsEC = loadRuleset([basePlugin(), echoesPlugin(), citiesPlugin()], { preset: OFFICIAL_PRESET });
    const rsCE = loadRuleset([basePlugin(), citiesPlugin(), echoesPlugin()], { preset: OFFICIAL_PRESET });
    for (const rs of [rsEC, rsCE]) {
      expect(rs.hooks.get("meldTriggers")?.map((h) => h.id)).toEqual([
        "cities.icon",
        "cities.draw",
        "echoes.promote",
      ]);
      expect(rs.hooks.get("dogmaBuildFrames")?.map((h) => h.id)).toEqual([
        "echoes.echoFrames",
        "cities.endorseFrames",
      ]);
    }

    // 2. Bonus points counted ONCE across Echoes + Cities (not double-counted!)
    const rsBonus = loadRuleset([basePlugin(), echoesPlugin(), citiesPlugin(), makeQueryProbeBundle(["base", "echoes", "cities"])], {
      preset: OFFICIAL_PRESET,
    });
    const mBonusInit = startMatch(rsBonus, { matchId: "bec-bonus", seats: ["alice", "bob"], seed: 2 }).match;
    expect(mBonusInit.committed.store.target).toBe(8); // 2p: 6 + 1 + 1
    const sBonus = cloneState(mBonusInit);
    setTurn(sBonus, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    for (const col of ["red", "blue", "green", "yellow", "purple"]) {
      ensurePile(sBonus, Z.board("alice", col)).cards.length = 0;
    }
    ensurePile(sBonus, Z.score("alice")).cards.length = 0;
    // E003 (bonus 2) + C048 (bonus 7) -> max(7) + 2 - 1 = 8 (NOT 16!)
    place(sBonus, "E003", Z.board("alice", "red"));
    place(sBonus, "C048", Z.board("alice", "yellow"));
    expect(probeScore(rsBonus, { committed: sBonus, open: null }, "alice").score).toBe(8);

    // 3. Endorse doubles visible Echo + Dogma effects while sharer executes ONCE!
    // Endorse E001 (red, featured: castle, echo: tuck a 1, non_demand 1: draw-and-foreshadow 2)
    // using C004 (yellow City with castle) while Bob shares!
    const sEndorseEcho = cloneState(mBonusInit);
    setTurn(sEndorseEcho, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    for (const seat of ["alice", "bob"]) {
      ensurePile(sEndorseEcho, Z.hand(seat)).cards.length = 0;
      ensurePile(sEndorseEcho, Z.score(seat)).cards.length = 0;
      ensurePile(sEndorseEcho, EZ.forecast(seat)).cards.length = 0;
      for (const col of ["red", "blue", "green", "yellow", "purple"]) {
        ensurePile(sEndorseEcho, Z.board(seat, col)).cards.length = 0;
        setSplay(sEndorseEcho, seat, col, "none");
      }
    }
    place(sEndorseEcho, "E001", Z.board("alice", "red")); // 1 castle + echo + non-demand
    place(sEndorseEcho, "C004", Z.board("alice", "yellow")); // 1 castle -> Alice total 2 castles
    place(sEndorseEcho, "B005", Z.hand("alice")); // value 1 junk payment
    place(sEndorseEcho, "B007", Z.hand("alice")); // value 1 to tuck on echo #1
    place(sEndorseEcho, "B008", Z.hand("alice")); // value 1 to tuck on echo #2
    // Bob has >= 2 castles -> shares! And holds 2 value-1 cards so we can prove Bob's echo runs ONCE (tucks 1, keeps 1).
    place(sEndorseEcho, "B001", Z.board("bob", "red")); // 3 castles
    place(sEndorseEcho, "B004", Z.hand("bob"));
    place(sEndorseEcho, "B006", Z.hand("bob"));

    let rEcho = submit(rsEC, { committed: sEndorseEcho, open: null }, {
      type: "dogma",
      seat: "alice",
      color: "red",
      endorseCityColor: "yellow",
      endorseJunkCard: "B005",
    });
    while (rEcho.outcome.status === "pending") {
      const p = rEcho.outcome.pending;
      const pick =
        p.prompt === "E001.choose_mode" && p.options.some((o) => o.id === "draw_foreshadow")
          ? ["draw_foreshadow"]
          : p.options.slice(0, p.min).map((o) => o.id);
      rEcho = answer(rsEC, rEcho.match, p.seat, pick);
    }
    expect(rEcho.outcome.status).toBe("committed");
    // Bob shared echo ONCE (1 value-1 card still in hand) and non-demand ONCE (1 card in forecast)
    expect(rEcho.match.committed.piles[pileKey(Z.hand("bob"))]!.cards.length).toBe(1);
    expect(rEcho.match.committed.piles[pileKey(EZ.forecast("bob"))]!.cards.length).toBe(1);
    // Alice ran echo TWICE (both B007 and B008 tucked), non-demand TWICE (2 cards in forecast), and 1 share-bonus draw!
    expect(rEcho.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards.length).toBe(2);
    expect(rEcho.match.committed.piles[pileKey(Z.hand("alice"))]!.cards.length).toBe(1);
    expect(rEcho.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).not.toContain("B005");
    expect(rEcho.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).not.toContain("B007");
    expect(rEcho.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).not.toContain("B008");

    // 4. Endorsed E114 using C096 (person-icon City) runs BOTH activator executions cleanly without sticky e114:phase = "done"!
    const sE114 = cloneState(mBonusInit);
    setTurn(sE114, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    for (const seat of ["alice", "bob"]) {
      ensurePile(sE114, Z.hand(seat)).cards.length = 0;
      for (const col of ["red", "blue", "green", "yellow", "purple"]) {
        ensurePile(sE114, Z.board(seat, col)).cards.length = 0;
        setSplay(sE114, seat, col, "none");
      }
    }
    place(sE114, "E114", Z.board("alice", "purple")); // featuredIcon: person
    place(sE114, "C096", Z.board("alice", "red")); // Age 10 City with person icon!
    place(sE114, "B012", Z.board("alice", "blue")); // Writing: draw a 2 (never covers yellow!)
    place(sE114, "B005", Z.board("bob", "yellow")); // Opponent top card to borrow & restore
    place(sE114, "B001", Z.hand("alice")); // value 1 <= 10 junk payment

    let r114 = submit(rsEC, { committed: sE114, open: null }, {
      type: "dogma",
      seat: "alice",
      color: "purple",
      endorseCityColor: "red",
      endorseJunkCard: "B001",
    });
    let e114BorrowPrompts = 0;
    while (r114.outcome.status === "pending") {
      const p = r114.outcome.pending;
      if (p.prompt === "E114.transfer_top") {
        e114BorrowPrompts++;
        // Pick B005 (bob's yellow) on both runs to exercise borrow + superExecute + restore twice!
        const pick = p.options.some((o) => o.id === "B005") ? ["B005"] : [p.options[0]!.id];
        r114 = answer(rsEC, r114.match, p.seat, pick);
      } else if (p.prompt === "E114.super_execute_top") {
        const pick = p.options.some((o) => o.id === "B012") ? ["B012"] : [p.options[0]!.id];
        r114 = answer(rsEC, r114.match, p.seat, pick);
      } else {
        r114 = answer(rsEC, r114.match, p.seat, p.options.slice(0, p.min).map((o) => o.id));
      }
    }
    expect(r114.outcome.status).toBe("committed");
    // BOTH endorsed executions of E114 ran (not blocked by sticky e114:phase = "done")!
    expect(e114BorrowPrompts).toBe(2);
    // And Bob's borrowed B005 was restored to Bob's yellow pile!
    expect(r114.match.committed.piles[pileKey(Z.board("bob", "yellow"))]!.cards).toContain("B005");

    // 5. E036 splaying opponent's color draws a City for the actor (Alice), NOT Bob!
    const sE036 = cloneState(mBonusInit);
    setTurn(sE036, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    for (const seat of ["alice", "bob"]) {
      ensurePile(sE036, Z.hand(seat)).cards.length = 0;
      for (const col of ["red", "blue", "green", "yellow", "purple"]) {
        ensurePile(sE036, Z.board(seat, col)).cards.length = 0;
        setSplay(sE036, seat, col, "none");
      }
    }
    place(sE036, "E036", Z.board("alice", "red")); // 1 card on alice -> cannot splay alice's board
    place(sE036, "B011", Z.board("bob", "blue"));
    place(sE036, "B012", Z.board("bob", "blue")); // only splayable pile on table is bob:blue!
    // Give bob no factory so bob is demanded; E036 echo runs for alice alone and auto-picks bob:blue
    let r036 = submit(rsEC, { committed: sE036, open: null }, { type: "dogma", seat: "alice", color: "red" });
    while (r036.outcome.status === "pending") {
      const p = r036.outcome.pending;
      r036 = answer(rsEC, r036.match, p.seat, p.options.slice(0, p.min).map((o) => o.id));
    }
    expect(r036.outcome.status).toBe("committed");
    expect(r036.match.committed.piles[pileKey(Z.board("bob", "blue"))]!.attrs.splay).toBe("left");
    // Alice drew a City (actor), Bob did NOT draw a City!
    expect(r036.match.committed.piles[pileKey(Z.hand("alice"))]!.cards.some((id) => id.startsWith("C"))).toBe(true);
    expect(r036.match.committed.piles[pileKey(Z.hand("bob"))]!.cards.some((id) => id.startsWith("C"))).toBe(false);

    // 6. E111 melding a 0-effect City terminates cleanly (no infinite loop, no UNIMPLEMENTED_CARD)!
    const sE111 = cloneState(mBonusInit);
    setTurn(sE111, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    for (const seat of ["alice", "bob"]) {
      ensurePile(sE111, Z.hand(seat)).cards.length = 0;
      for (const col of ["red", "blue", "green", "yellow", "purple"]) {
        ensurePile(sE111, Z.board(seat, col)).cards.length = 0;
      }
    }
    place(sE111, "E111", Z.board("alice", "green"));
    place(sE111, "C001", Z.hand("alice")); // 0-effect City in Alice's hand
    const r111 = submit(rsEC, { committed: sE111, open: null }, { type: "dogma", seat: "alice", color: "green" });
    expect(r111.outcome.status).toBe("committed");
    expect(r111.match.committed.piles[pileKey(Z.board("alice", "red"))]!.cards).toContain("C001");
  });

  test("[base, unseen, echoes, cities] + presets/official.json loads all 4 sets cleanly with target +3", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin()], {
      preset: OFFICIAL_PRESET,
    });
    const { match } = startMatch(rs, { matchId: "all4-init", seats: ["alice", "bob"], seed: 99 });
    expect(match.committed.store.target).toBe(9); // 2p: 6 + 1 (unseen) + 1 (echoes) + 1 (cities)
    expect(match.committed.piles[pileKey(Z.deck(1))]!.cards.length).toBeGreaterThan(0);
    expect(match.committed.piles[pileKey(UZ.deck(1))]!.cards.length).toBeGreaterThan(0);
    expect(match.committed.piles[pileKey(EZ.deck(1))]!.cards.length).toBeGreaterThan(0);
    expect(match.committed.piles[pileKey(CZ.deck(1))]!.cards.length).toBe(15);
    const pool = match.committed.store.specialPool as string[];
    expect(pool.length).toBe(20); // 5 base + 5 unseen + 5 echoes + 5 cities
  });
});

// ---------------------------------------------------------------------------
// 2. Seeded 2–5p Fuzz-to-Termination Matrix (All 4 Plugin Combinations)
// ---------------------------------------------------------------------------

describe("Phase B3 — Seeded 2–5p fuzz-to-termination matrix & deterministic replay", () => {
  test("[base, cities] 2–5p fuzz matrix terminates cleanly with validateAction parity & deterministic replay", () => {
    const rs = loadRuleset([basePlugin(), citiesPlugin()]);
    for (const [seatCount, seed] of [
      [2, 3101],
      [3, 3102],
      [4, 3103],
      [5, 3104],
    ] as const) {
      runFuzzGame(rs, `b3-bc-${seed}`, seatCount, seed, (seats) => ({
        type: "dogma",
        seat: seats[0]!,
        color: "red",
        endorseCityColor: "not a key!!!",
        endorseJunkCard: "bad!!!",
      }));
    }
  }, 60_000);

  test("[base, unseen, cities] 2–5p fuzz matrix terminates cleanly with validateAction parity & deterministic replay", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), citiesPlugin()]);
    for (const [seatCount, seed] of [
      [2, 3201],
      [3, 3202],
      [4, 3203],
      [5, 3204],
    ] as const) {
      runFuzzGame(rs, `b3-buc-${seed}`, seatCount, seed, (seats) => ({
        type: "achieve",
        seat: seats[0]!,
        fromSafeIndex: 99,
      }));
    }
  }, 60_000);

  test("[base, echoes, cities] + official preset 2–5p fuzz matrix terminates cleanly with validateAction parity & deterministic replay", () => {
    const rs = loadRuleset([basePlugin(), echoesPlugin(), citiesPlugin()], { preset: OFFICIAL_PRESET });
    for (const [seatCount, seed] of [
      [2, 3301],
      [3, 3302],
      [4, 3303],
      [5, 3304],
    ] as const) {
      runFuzzGame(rs, `b3-bec-${seed}`, seatCount, seed, (seats) => ({
        type: "dogma",
        seat: seats[0]!,
        color: "purple",
        endorseCityColor: "blue",
        endorseJunkCard: "MISSING_CARD",
      }));
    }
  }, 60_000);

  test("[base, unseen, echoes, cities] + official preset 2–5p fuzz matrix terminates cleanly with validateAction parity & deterministic replay", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin()], {
      preset: OFFICIAL_PRESET,
    });
    for (const [seatCount, seed] of [
      [2, 3401],
      [3, 3402],
      [4, 3403],
      [5, 3404],
    ] as const) {
      runFuzzGame(rs, `b3-all4-${seed}`, seatCount, seed, (seats) => ({
        type: "dogma",
        seat: seats[0]!,
        color: "blue",
        endorseCityColor: "red",
        endorseJunkCard: "NO_SUCH_CARD",
      }));
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 3. Independent Ground-Truth Leak Oracle (+ Anti-Vacuity Guard)
// ---------------------------------------------------------------------------

describe("Phase B3 — Independent ground-truth hidden-info leak oracle", () => {
  test("full [base, cities] and [base, unseen, echoes, cities] games have zero leaks for all players & spectator, and planted leak kills oracle", () => {
    const rsBC = loadRuleset([basePlugin(), citiesPlugin()]);
    runLeakGame(rsBC, "b3-leak-bc-2p", 2, 4101, false);
    runLeakGame(rsBC, "b3-leak-bc-3p", 3, 4102, false);

    const rsAll4HiddenSafe = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin()], {
      preset: OFFICIAL_PRESET,
      match: { config: { unseen: { safe: { ownerCanSee: false } } } },
    });
    runLeakGame(rsAll4HiddenSafe, "b3-leak-all4-hidden-safe", 2, 4103, false);

    const rsAll4VisibleSafe = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin()], {
      preset: OFFICIAL_PRESET,
      match: { config: { unseen: { safe: { ownerCanSee: true } } } },
    });
    runLeakGame(rsAll4VisibleSafe, "b3-leak-all4-visible-safe", 3, 4104, true);

    // Negative anti-vacuity guard: a planted hidden citiesDeck card ID MUST throw LEAK!
    const { match: mNeg } = startMatch(rsBC, { matchId: "b3-neg", seats: ["alice", "bob"], seed: 999 });
    const negOracle = new All4LeakOracle(rsBC, ["alice", "bob"], false);
    negOracle.observeState(mNeg.committed);
    const hiddenCityCard = mNeg.committed.piles[pileKey(CZ.deck(7))]!.cards[0]!;
    const poisonedView = structuredClone(matchView(rsBC, mNeg, "alice")) as unknown as Record<string, unknown>;
    poisonedView.pending = {
      own: true,
      index: 0,
      seat: "alice",
      prompt: "cities.search_return_order",
      options: [{ id: hiddenCityCard }],
    };
    expect(() =>
      negOracle.assertViewClean(mNeg.committed, poisonedView as unknown as MatchView, "alice", "anti-vacuity"),
    ).toThrow("LEAK");
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 4. Server HTTP + SSE + SQLite Mid-Match Restart & Replay Verification
// ---------------------------------------------------------------------------

describe("Phase B3 — Server HTTP + SSE + SQLite restart & replay ([base, unseen, echoes, cities])", () => {
  test("creates all-4 match with presets/official.json, streams leak-free monotonic SSE, survives mid-match SQLite restart, passes verifyReplayBundle, and rejects codeHash drift", async () => {
    const dbPath = join(tmpdir(), `innovation-b3-all4-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
    const validRegistry = () =>
      new PluginRegistry({ plugins: [basePlugin(), unseenPlugin(), echoesPlugin(), citiesPlugin()] });
    const driftedRegistry = () =>
      new PluginRegistry({
        plugins: [basePlugin(), unseenPlugin(), echoesPlugin(), { ...citiesPlugin(), codeHash: "0".repeat(64) }],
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
          plugins: ["base", "unseen", "echoes", "cities"],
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

      const randInt = makeRng(717171);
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
      expect(allSse).not.toContain('"delegatedViewer"');

      // Drifted citiesPlugin codeHash must fail closed with RULESET_MISMATCH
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
      for (let step = 0; step < 4000 && !finished; step++) {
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
