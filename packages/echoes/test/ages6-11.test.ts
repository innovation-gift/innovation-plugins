import { describe, expect, test } from "bun:test";
import { basePlugin } from "@innovation/base";
import { Z, type Splay, type TurnState } from "@innovation/card-sdk";
import {
  answer,
  loadRuleset,
  matchView,
  pileKey,
  redactEvent,
  startMatch,
  submit,
  type CardId,
  type KernelState,
  type MatchRecord,
  type PileRef,
  type Ruleset,
  type Seat,
  type Visibility,
} from "@innovation/engine";
import { ECHOES_CARD_DATA, echoesPlugin, EZ } from "../src/index.ts";

// ---------------------------------------------------------------------------
// Shared test utilities & independent ground-truth leak oracle
// ---------------------------------------------------------------------------

type AnyKEvent = Parameters<typeof redactEvent>[0];
type PendingChoice = NonNullable<MatchRecord["open"]>["pending"];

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

function clearPile(state: KernelState, ref: PileRef, toDeck = true): void {
  const pile = ensurePile(state, ref);
  const cards = [...pile.cards];
  pile.cards.length = 0;
  if (!toDeck) return;
  for (const id of cards) {
    const isEchoes = id.startsWith("E");
    const num = Number(id.slice(1));
    const age = num <= 15 ? 1 : Math.min(11, Math.floor((num - 16) / 10) + 2);
    const dest = isEchoes ? EZ.deck(age) : Z.deck(age);
    ensurePile(state, dest).cards.unshift(id);
  }
}

function setSplay(state: KernelState, seat: Seat, color: string, splay: Splay): void {
  ensurePile(state, Z.board(seat, color)).attrs.splay = splay;
}

function setTurn(state: KernelState, patch: Partial<TurnState>): void {
  const prev = state.store.turn as unknown as TurnState;
  state.store.turn = { ...prev, ...patch } as unknown as KernelState["store"][string];
}

function cardsOf(state: KernelState, ref: PileRef): CardId[] {
  return state.piles[pileKey(ref)]?.cards ?? [];
}

function splayOf(state: KernelState, seat: Seat, color: string): string {
  return String(state.piles[pileKey(Z.board(seat, color))]?.attrs?.splay ?? "none");
}

function outcomeEvents(outcome: { status: string; events?: readonly AnyKEvent[] }): readonly AnyKEvent[] {
  return outcome.events ?? [];
}

function playingMatch(
  rs: Ruleset,
  seats: Seat[] = ["alice", "bob"],
  seed = 201,
): { state: KernelState; wrap: (s: KernelState) => MatchRecord } {
  const { match } = startMatch(rs, { matchId: `echoes-b2c-${seed}`, seats, seed });
  const state = cloneState(match);
  setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
  for (const seat of seats) clearPile(state, Z.hand(seat));
  return { state, wrap: (s) => ({ committed: s, open: null }) };
}

function drive(
  rs: Ruleset,
  initial: ReturnType<typeof submit>,
  chooser: (pending: PendingChoice, step: number) => string[] = (p) => {
    const enabled = p.options.filter((o) => o.enabled !== false).map((o) => o.id);
    if (p.min > 0) return enabled.slice(0, p.min);
    return enabled.slice(0, Math.min(1, p.max));
  },
  oracle?: ForecastLeakOracle,
): { match: MatchRecord; events: AnyKEvent[]; prompts: PendingChoice[] } {
  let res = initial;
  const prompts: PendingChoice[] = [];
  let step = 0;
  while (res.outcome.status === "pending") {
    const pending = res.match.open!.pending;
    prompts.push(pending);
    oracle?.assertClean(
      res.match.open!.previewState as KernelState,
      res.match,
      outcomeEvents(res.outcome),
      `${pending.prompt}#${step}`,
    );
    const picked = chooser(pending, step++);
    res = answer(rs, res.match, pending.seat, picked);
    if (step > 120) throw new Error(`drive exceeded 120 steps (last prompt=${pending.prompt})`);
  }
  expect(res.outcome.status).toBe("committed");
  const committedEvents = [...outcomeEvents(res.outcome)];
  oracle?.assertClean(res.match.committed, res.match, committedEvents, "committed");
  return { match: res.match, events: committedEvents, prompts };
}

/** Runs a card via Meld action -> echoes.promote -> foreseenDogma so `c.isForeseen === true`. */
function submitForeseen(
  rs: Ruleset,
  state: KernelState,
  seat: Seat,
  cardId: CardId,
  triggerCard: CardId = "B106",
): ReturnType<typeof submit> {
  place(state, cardId, EZ.forecast(seat));
  place(state, triggerCard, Z.hand(seat));
  return submit(rs, { committed: state, open: null }, { type: "meld", seat, card: triggerCard });
}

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

  assertClean(state: KernelState, match: MatchRecord, events: readonly AnyKEvent[], context: string): void {
    this.observeState(state);
    this.observeEvents(events);
    for (const viewer of this.viewers) {
      const view = matchView(this.ruleset, match, viewer);
      const known = this.everKnown.get(viewer)!;
      for (const pv of view.piles) {
        const zone = this.ruleset.zones.get(pv.zone);
        if (!zone) continue;
        const canSeeCards = staticCanSee(zone.cards, viewer, pv.seat);
        if (!canSeeCards && pv.cards !== undefined) {
          throw new Error(`LEAK (${context}): pile ${pv.zone} exposed cards to viewer=${String(viewer)}`);
        }
      }
      for (const s of collectStrings(view)) {
        if (this.allCardIds.has(s) && !known.has(s)) {
          throw new Error(`LEAK (${context}): view exposed unknown card ${s} to viewer=${String(viewer)}`);
        }
      }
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

const rs = loadRuleset([basePlugin(), echoesPlugin()], {
  match: { config: { echoes: { draw: { deckOrder: "echoes_first" } } } },
});

// ---------------------------------------------------------------------------
// 1. All-115 Echoes Smoke Test (regular + foreseen)
// ---------------------------------------------------------------------------

describe("Phase B2c — All-115 Echoes smoke test", () => {
  test("executes all 115 Echoes cards via dogma (and foreseen dogma for foreseen cards) without faults", () => {
    expect(ECHOES_CARD_DATA.cards).toHaveLength(115);

    const foreseenIds = new Set([
      "E007", "E008", "E010", "E013", "E019", "E027", "E032", "E037", "E040", "E046",
      "E047", "E048", "E053", "E062", "E063", "E064", "E065", "E067", "E070", "E071",
      "E072", "E077", "E079", "E082", "E084", "E089", "E090", "E091", "E093", "E096",
      "E100", "E101", "E102", "E107", "E109", "E112", "E115",
    ]);

    const seedState = (cardId: string, color: string): KernelState => {
      const { state } = playingMatch(rs, ["alice", "bob"], 500 + Number(cardId.slice(1)));
      place(state, cardId, Z.board("alice", color));
      const otherColors = ["red", "blue", "green", "yellow", "purple"].filter((c) => c !== color);
      place(state, "B001", Z.board("alice", otherColors[0]!));
      place(state, "B004", Z.board("alice", otherColors[1]!));
      place(state, "B002", Z.hand("alice"));
      place(state, "B018", Z.hand("alice"));
      place(state, "B003", Z.score("alice"));
      place(state, "B030", Z.score("alice"));
      place(state, "B010", EZ.forecast("alice"));
      place(state, "B013", Z.board("bob", "purple"));
      place(state, "B016", Z.board("bob", "red"));
      place(state, "B005", Z.hand("bob"));
      place(state, "B020", Z.score("bob"));
      place(state, "B006", EZ.forecast("bob"));
      return state;
    };

    const pickFirst = (p: PendingChoice): string[] => {
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      const enabled = p.options.filter((o) => o.enabled !== false).map((o) => o.id);
      if (p.min > 0) return enabled.slice(0, p.min);
      return enabled.slice(0, Math.min(1, p.max));
    };

    for (const card of ECHOES_CARD_DATA.cards) {
      const state = seedState(card.id, card.color);
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: card.color });
      drive(rs, res, pickFirst);

      if (foreseenIds.has(card.id)) {
        const fState = seedState(card.id, card.color);
        removeEverywhere(fState, card.id);
        const fRes = submitForeseen(rs, fState, "alice", card.id, "B106");
        drive(rs, fRes, (p) => {
          if (p.prompt === "echoes.promote") return [card.id];
          return pickFirst(p);
        });
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Age 6 Targeted Tests (E056–E065)
// ---------------------------------------------------------------------------

describe("Phase B2c — Age 6 Echoes cards", () => {
  test("E056 Loom & E057 Shrapnel: Loom 2 diff-value score return + Heritage; Shrapnel tucks 6, transfers top 2, scores activator bottom", () => {
    // E056 Loom: returns 2 different-value score cards -> draws & tucks three 6s; >= 5 visible hex in red claims echoes-heritage.
    const g56 = playingMatch(rs);
    place(g56.state, "E056", Z.board("alice", "red"));
    place(g56.state, "B001", Z.board("alice", "red"), "bottom");
    place(g56.state, "B002", Z.board("alice", "red"), "bottom");
    place(g56.state, "B003", Z.board("alice", "red"), "bottom");
    place(g56.state, "B016", Z.board("alice", "red"), "bottom");
    // All 5 red cards have hex in topLeft or bottomCenter; splay aslant reveals topLeft + bottomLeft + bottomCenter + bottomRight!
    setSplay(g56.state, "alice", "red", "aslant");
    place(g56.state, "B004", Z.board("alice", "yellow")); // lowest top (1) scored by echo
    place(g56.state, "B018", Z.score("alice")); // val 2
    place(g56.state, "B030", Z.score("alice")); // val 3
    const { match: m56 } = drive(
      rs,
      submit(rs, g56.wrap(g56.state), { type: "dogma", seat: "alice", color: "red" }),
      (p) => {
        if (p.prompt === "E056.return_two_diff_score") return ["yes"];
        if (p.prompt === "E056.return_first_score") return ["B018"];
        if (p.prompt === "E056.return_second_score") return ["B030"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m56.committed, Z.score("alice"))).toEqual(["B004"]);
    expect((m56.committed.store.specials as Record<Seat, string[]>).alice).toContain("echoes-heritage");

    // E057 Shrapnel: Bob draws & tucks red 6, transfers top 2 red to Alice's score, and Bob scores Alice's bottom red!
    const g57 = playingMatch(rs);
    place(g57.state, "B001", Z.board("alice", "red")); // bottom red on Alice's board
    place(g57.state, "E057", Z.board("alice", "red")); // top red (3 factories)
    place(g57.state, "B002", Z.board("bob", "red"));
    place(g57.state, "B003", Z.board("bob", "red"));
    place(g57.state, "E056", EZ.deck(6), "top"); // red 6 tucked under Bob's red
    const { match: m57 } = drive(rs, submit(rs, g57.wrap(g57.state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(m57.committed, Z.score("alice"))).toContain("B003");
    expect(cardsOf(m57.committed, Z.score("alice"))).toContain("B002");
    expect(cardsOf(m57.committed, Z.board("bob", "red"))).toEqual(["E056"]);
    expect(cardsOf(m57.committed, Z.score("bob"))).toContain("B001");
  });

  test("E058 Dentures (per-seat echo->dogma loop), E059 Morphine, E060 Hot Air Balloon, and E061 Steamboat", () => {
    // E058 Dentures: echo tucks blue 6 onto empty blue (1 card -> none to score) -> loop tucks blue 6 (now 2 cards) -> scores top 1 non-bottom!
    const g58 = playingMatch(rs);
    place(g58.state, "E058", Z.board("alice", "yellow"));
    place(g58.state, "E063", EZ.deck(6), "top"); // second blue 6
    place(g58.state, "E062", EZ.deck(6), "top"); // first blue 6 (tucked by echo)
    const { match: m58 } = drive(
      rs,
      submit(rs, g58.wrap(g58.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => (p.prompt === "E058.splay_blue_right" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m58.committed, Z.score("alice"))).toEqual(["E062"]);
    expect(cardsOf(m58.committed, Z.board("alice", "blue"))).toEqual(["E063"]);

    // E059 Morphine: Bob returns odd hand cards (1 & 3) and draws 6; Alice draws maxReturned+1 = 4!
    const g59 = playingMatch(rs);
    place(g59.state, "E059", Z.board("alice", "yellow"));
    place(g59.state, "B010", Z.board("alice", "blue")); // extra bulb
    place(g59.state, "B001", Z.hand("bob")); // val 1 (odd)
    place(g59.state, "B030", Z.hand("bob")); // val 3 (odd)
    place(g59.state, "B018", Z.hand("bob")); // val 2 (even -> stays)
    place(g59.state, "E040", EZ.deck(4), "top"); // drawn by Alice!
    const { match: m59 } = drive(
      rs,
      submit(rs, g59.wrap(g59.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E059.splay_red_right") return [];
        return p.options.map((o) => o.id);
      },
    );
    expect(cardsOf(m59.committed, Z.hand("alice"))).toContain("E040");
    expect(cardsOf(m59.committed, Z.hand("bob"))).toContain("B018");
    expect(cardsOf(m59.committed, Z.hand("bob"))).not.toContain("B001");
    expect(cardsOf(m59.committed, Z.hand("bob"))).not.toContain("B030");

    // E060 Hot Air Balloon: Alice eligible for age 2 achieves Bob's top B018 (val 2, matching Bob's age-2 achievement) and transfers E060 to Bob!
    const g60 = playingMatch(rs);
    place(g60.state, "E060", Z.board("alice", "green")); // maxAge 6
    place(g60.state, "B096", Z.score("alice")); // 10 >= cost(2)=10
    place(g60.state, "B018", Z.board("bob", "yellow")); // val 2
    place(g60.state, "B019", Z.achievements("bob", 2));
    const { match: m60 } = drive(
      rs,
      submit(rs, g60.wrap(g60.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => (p.prompt === "E060.achieve_opp_top" ? ["B018"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m60.committed, Z.achievements("alice", 2))).toEqual(["B018"]);
    expect(cardsOf(m60.committed, Z.board("bob", "green"))).toContain("E060");

    // E061 Steamboat: Bob draws red 6 -> transfers 2 score cards to Alice's score!
    const g61 = playingMatch(rs);
    place(g61.state, "E061", Z.board("alice", "green"));
    place(g61.state, "B001", Z.score("bob"));
    place(g61.state, "B002", Z.score("bob"));
    place(g61.state, "E056", EZ.deck(6), "top"); // red 6
    const { match: m61 } = drive(rs, submit(rs, g61.wrap(g61.state), { type: "dogma", seat: "alice", color: "green" }));
    expect(cardsOf(m61.committed, Z.score("alice")).sort()).toEqual(["B001", "B002"]);
  });

  test("E062 Bifocals, E063 Stethoscope (hand reveal & foreseen 9), E064 Indian Clubs, and E065 Kaleidoscope", () => {
    // E062 Bifocals foreseen: foreshadows 7 + lowest available standard achievement (age 1); splays green right -> mandatory red up!
    const g62 = playingMatch(rs);
    place(g62.state, "B007", Z.board("alice", "green"));
    place(g62.state, "B020", Z.board("alice", "green"));
    place(g62.state, "B001", Z.board("alice", "red"));
    place(g62.state, "B002", Z.board("alice", "red"));
    const { match: m62 } = drive(rs, submitForeseen(rs, g62.state, "alice", "E062"), (p) => {
      if (p.prompt === "echoes.promote") return ["E062"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E062.splay_green_right") return ["green"];
      if (p.prompt === "E062.splay_any_up") return ["red"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m62.committed, EZ.forecast("alice"))).toHaveLength(2);
    expect(splayOf(m62.committed, "alice", "green")).toBe("right");
    expect(splayOf(m62.committed, "alice", "red")).toBe("up");

    // E063 Stethoscope: (a) non-empty hand with no blue/yellow reveals hand; (b) foreseen with blue hand melds blue & draws 7, 8, 9!
    const g63a = playingMatch(rs);
    place(g63a.state, "E063", Z.board("alice", "blue"));
    place(g63a.state, "B001", Z.hand("alice")); // red -> no blue/yellow
    const { events: ev63a } = drive(rs, submit(rs, g63a.wrap(g63a.state), { type: "dogma", seat: "alice", color: "blue" }));
    expect(ev63a.some((e) => e.type === "reveal" && e.card === "B001")).toBe(true);

    const g63b = playingMatch(rs);
    place(g63b.state, "B010", Z.hand("alice")); // blue -> melded in echo!
    const { match: m63b } = drive(rs, submitForeseen(rs, g63b.state, "alice", "E063"), (p) => {
      if (p.prompt === "echoes.promote") return ["E063"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E063.splay_yellow_right") return [];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m63b.committed, Z.hand("alice"))).toHaveLength(3); // drew 7, 8, and 9!

    // E064 Indian Clubs foreseen: Bob returns ALL 3 score cards; Alice scores value-matching hand card!
    const g64 = playingMatch(rs);
    place(g64.state, "B001", Z.score("bob"));
    place(g64.state, "B002", Z.score("bob"));
    place(g64.state, "B003", Z.score("bob"));
    place(g64.state, "B018", Z.score("alice")); // val 2
    place(g64.state, "B019", Z.hand("alice")); // val 2 -> scored!
    const { match: m64 } = drive(rs, submitForeseen(rs, g64.state, "alice", "E064"), (p) => {
      if (p.prompt === "echoes.promote") return ["E064"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m64.committed, Z.score("bob"))).toEqual([]);
    expect(cardsOf(m64.committed, Z.score("alice"))).toContain("B019");

    // E065 Kaleidoscope foreseen: has 2 bulbs (from E065) + melded 7; junks pool(bulbs) and drains all stacked lower pools!
    const g65 = playingMatch(rs);
    place(g65.state, "E066", EZ.deck(7), "top"); // 0 bulbs -> total bulbs = 2 (from E065); B056 has 0 bulbs
    place(g65.state, "B001", Z.pool(1)); // stack a second age-1 achievement to prove all lower-age stacked cards are drained!
    expect(cardsOf(g65.state, Z.pool(1)).length).toBeGreaterThanOrEqual(2);
    const { match: m65 } = drive(rs, submitForeseen(rs, g65.state, "alice", "E065", "B056"), (p) => {
      if (p.prompt === "echoes.promote") return ["E065"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E065.splay_melded_right") return [];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m65.committed, Z.pool(1))).toEqual([]);
    expect(cardsOf(m65.committed, Z.pool(2))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 3. Age 7 Targeted Tests (E066–E075)
// ---------------------------------------------------------------------------

describe("Phase B2c — Age 7 Echoes cards", () => {
  test("E066 Machine Gun, E067 Rubber, E068 Elevator, and E069 Fertilizer", () => {
    // E066 Machine Gun: Bob has top bonus card E001 -> transferred to Alice's score, Bob junks 4 achievements & draws 7!
    const g66 = playingMatch(rs);
    place(g66.state, "E066", Z.board("alice", "red"));
    place(g66.state, "B004", Z.board("alice", "yellow")); // non-red -> returned by Alice
    place(g66.state, "E001", Z.board("bob", "red")); // has bonus 1 -> transferred
    const { match: m66 } = drive(rs, submit(rs, g66.wrap(g66.state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(m66.committed, Z.score("alice"))).toContain("E001");
    expect(cardsOf(m66.committed, Z.hand("bob"))).toHaveLength(1);
    expect(cardsOf(m66.committed, Z.board("alice", "yellow"))).toEqual([]);

    // E067 Rubber foreseen: tucks two 8s, scores non-bonus top, foreshadows top card!
    const g67 = playingMatch(rs);
    place(g67.state, "B004", Z.board("alice", "yellow")); // no bonus -> scored
    const { match: m67 } = drive(rs, submitForeseen(rs, g67.state, "alice", "E067", "B066"), (p) => {
      if (p.prompt === "echoes.promote") return ["E067"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E067.splay_red_up") return [];
      if (p.prompt === "E067.score_top_no_bonus") return ["B004"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m67.committed, Z.score("alice"))).toContain("B004");
    expect(cardsOf(m67.committed, EZ.forecast("alice"))).toHaveLength(1);

    // E068 Elevator: echo scores bottom green; sweeps value-2 from Bob's score & foreshadows a 2!
    const g68 = playingMatch(rs);
    place(g68.state, "E068", Z.board("alice", "yellow"));
    place(g68.state, "B007", Z.board("alice", "green")); // bottom green
    place(g68.state, "B020", Z.board("alice", "green")); // top green
    place(g68.state, "B018", Z.score("alice")); // val 2
    place(g68.state, "B019", Z.score("bob")); // val 2 -> scored by Alice!
    const { match: m68 } = drive(
      rs,
      submit(rs, g68.wrap(g68.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E068.echo_score_green_end") return ["B007"];
        if (p.prompt === "E068.choose_score_value") return ["2"];
        if (p.prompt === "E068.choose_opponent_zone") return ["score"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m68.committed, Z.score("alice"))).toContain("B007");
    expect(cardsOf(m68.committed, Z.score("alice"))).toContain("B019");
    expect(cardsOf(m68.committed, EZ.forecast("alice"))).toHaveLength(1);

    // E069 Fertilizer: returns val-2 hand card -> sweeps all val-2 cards from all score piles to hand; foreshadows hand size!
    const g69 = playingMatch(rs);
    place(g69.state, "E069", Z.board("alice", "yellow"));
    place(g69.state, "B018", Z.hand("alice")); // val 2
    place(g69.state, "B019", Z.score("bob")); // val 2
    place(g69.state, "B020", Z.score("alice")); // val 2
    const { match: m69 } = drive(
      rs,
      submit(rs, g69.wrap(g69.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => (p.prompt === "E069.return_hand_optional" ? ["B018"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m69.committed, Z.hand("alice")).sort()).toEqual(["B019", "B020"]);
    expect(cardsOf(m69.committed, EZ.forecast("alice"))).toHaveLength(1);
  });

  test("E070 Jeans, E071 Telegraph, E072 Photography (History + foreseen win), E073 Typewriter, E074 Ice Cream, and E075 Saxophone", () => {
    // E070 Jeans foreseen: junks deck 7, transfers age-7 card from junk to hand via age/age_set option!
    const g70 = playingMatch(rs);
    place(g70.state, "B001", Z.junk(1)); // base 1
    place(g70.state, "E001", Z.junk(1)); // echoes 1 -> multi-set option "1_echoes"!
    const { match: m70 } = drive(rs, submitForeseen(rs, g70.state, "alice", "E070", "B066"), (p) => {
      if (p.prompt === "echoes.promote") return ["E070"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E070.choose_junk_deck_7_8") return ["7"];
      if (p.prompt === "E070.transfer_junk_to_hand") return ["1_echoes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m70.committed, Z.hand("alice"))).toContain("E001");
    expect(cardsOf(m70.committed, Z.deck(7))).toEqual([]);

    // E071 Telegraph foreseen: matches Bob's splay right on red, then splays all splayed colors up!
    const g71 = playingMatch(rs);
    place(g71.state, "B001", Z.board("alice", "red"));
    place(g71.state, "B002", Z.board("alice", "red"));
    place(g71.state, "B016", Z.board("bob", "red"));
    place(g71.state, "B036", Z.board("bob", "red"));
    setSplay(g71.state, "bob", "red", "right");
    const { match: m71 } = drive(rs, submitForeseen(rs, g71.state, "alice", "E071", "B066"), (p) => {
      if (p.prompt === "echoes.promote") return ["E071"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E071.match_opponent_splay") return ["bob:red"];
      if (p.prompt === "E071.splay_blue_up") return [];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(splayOf(m71.committed, "alice", "red")).toBe("up");

    // E072 Photography foreseen: 3 visible echo icons in blue claims echoes-history and wins!
    const g72 = playingMatch(rs);
    place(g72.state, "E011", Z.board("alice", "blue")); // bottomLeft echo
    place(g72.state, "E062", Z.board("alice", "blue")); // topLeft echo -> aslant shows topLeft + bottomLeft!
    setSplay(g72.state, "alice", "blue", "aslant");
    const { match: m72 } = drive(rs, submitForeseen(rs, g72.state, "alice", "E072", "B066"), (p) => {
      if (p.prompt === "echoes.promote") return ["E072"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(m72.committed.status.finished).toBe(true);
    expect(m72.committed.status.winners).toEqual(["alice"]);

    // E073 Typewriter: returns 2 distinct colors (red, yellow), draws 6, then draws 7 then 8!
    const g73 = playingMatch(rs);
    place(g73.state, "E073", Z.board("alice", "blue"));
    place(g73.state, "B001", Z.hand("alice")); // red
    place(g73.state, "B004", Z.hand("alice")); // yellow
    const { match: m73 } = drive(
      rs,
      submit(rs, g73.wrap(g73.state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => p.options.map((o) => o.id),
    );
    expect(cardsOf(m73.committed, Z.hand("alice"))).toHaveLength(3); // 6, 7, 8

    // E074 Ice Cream: Bob melds 1, Alice junks deck 6 & achieves highest junk!
    const g74 = playingMatch(rs);
    place(g74.state, "E074", Z.board("alice", "purple"));
    place(g74.state, "B004", Z.board("alice", "yellow")); // extra leaf + non-purple no-bonus top
    place(g74.state, "B096", Z.score("alice"));
    place(g74.state, "B097", Z.score("alice"));
    place(g74.state, "B098", Z.score("alice"));
    place(g74.state, "B099", Z.score("alice")); // score 40 >= cost(6)=30, maxAge 7
    const { match: m74 } = drive(
      rs,
      submit(rs, g74.wrap(g74.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => {
        if (p.prompt === "E074.choose_deck_6_7_8_9") return ["6"];
        if (p.prompt === "E074.junk_chosen_deck") return ["yes"];
        if (p.prompt === "E074.achieve_junk_set") return ["base"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m74.committed, Z.achievements("alice", 6))).toHaveLength(1);

    // E075 Saxophone: 2 visible instrument hexes draws two 7s; all 4 visible (across boards + splayed purple) wins!
    const g75a = playingMatch(rs);
    place(g75a.state, "E013", Z.board("alice", "purple")); // covered unsplayed -> hex NOT visible!
    place(g75a.state, "E075", Z.board("alice", "purple")); // top -> visible (1)
    place(g75a.state, "E014", Z.board("bob", "purple")); // top on Bob -> visible (2)
    const { match: m75a } = drive(
      rs,
      submit(rs, g75a.wrap(g75a.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E075.splay_purple_up" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(m75a.committed.status.finished).toBe(false);
    expect(cardsOf(m75a.committed, Z.hand("alice"))).toHaveLength(2);

    const g75b = playingMatch(rs);
    place(g75b.state, "E013", Z.board("alice", "purple")); // hex in bottomCenter
    place(g75b.state, "E054", Z.board("alice", "purple")); // hex in bottomCenter
    place(g75b.state, "E075", Z.board("alice", "purple")); // top
    place(g75b.state, "E014", Z.board("bob", "purple")); // top on Bob -> all 4 visible once Alice splays purple up!
    const { match: m75b } = drive(
      rs,
      submit(rs, g75b.wrap(g75b.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E075.splay_purple_up" ? ["purple"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(m75b.committed.status.finished).toBe(true);
    expect(m75b.committed.status.winners).toEqual(["alice"]);
  });
});

// ---------------------------------------------------------------------------
// 4. Age 8 Targeted Tests (E076–E085)
// ---------------------------------------------------------------------------

describe("Phase B2c — Age 8 Echoes cards", () => {
  test("E076 Bandage, E077 Parachute, E078 Air Conditioner, E079 Tractor, E080 Nylon", () => {
    // E076 Bandage: Bob returns clock score (revealed) + clock top -> junks achievementCount(bob)=2 achievements!
    const g76 = playingMatch(rs);
    place(g76.state, "E076", Z.board("alice", "red"));
    place(g76.state, "B004", Z.board("alice", "yellow")); // extra leaf
    place(g76.state, "B081", Z.score("bob")); // has clock
    place(g76.state, "B082", Z.board("bob", "blue")); // has clock
    place(g76.state, "B001", Z.achievements("bob", 1));
    place(g76.state, "B016", Z.achievements("bob", 2));
    const { match: m76, events: ev76 } = drive(
      rs,
      submit(rs, g76.wrap(g76.state), { type: "dogma", seat: "alice", color: "red" }),
    );
    expect(ev76.some((e) => e.type === "reveal" && e.card === "B081")).toBe(true);
    expect(cardsOf(m76.committed, Z.score("bob"))).toEqual([]);
    expect(cardsOf(m76.committed, Z.board("bob", "blue"))).toEqual([]);
    expect(cardsOf(m76.committed, Z.pool(1))).toEqual([]);
    expect(cardsOf(m76.committed, Z.pool(2))).toEqual([]);

    // E077 Parachute foreseen: Bob transfers non-clock hand to Alice, reveals remaining clock card; foreseen junks all boards!
    const g77 = playingMatch(rs);
    place(g77.state, "B001", Z.hand("bob")); // no clock -> transferred
    place(g77.state, "B082", Z.hand("bob")); // clock -> stays & revealed
    place(g77.state, "B004", Z.board("bob", "yellow"));
    const { match: m77, events: ev77 } = drive(rs, submitForeseen(rs, g77.state, "alice", "E077", "B081"), (p) => {
      if (p.prompt === "echoes.promote") return ["E077"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m77.committed, Z.hand("alice"))).toContain("B001");
    expect(ev77.some((e) => e.type === "reveal" && e.card === "B082")).toBe(true);
    expect(cardsOf(m77.committed, Z.board("bob", "yellow"))).toEqual([]);
    expect(cardsOf(m77.committed, Z.board("alice", "red"))).toEqual([]);

    // E078 Air Conditioner: returns Bob's score cards matching Bob's top values & junks 9 deck.
    const g78 = playingMatch(rs);
    place(g78.state, "E078", Z.board("alice", "yellow"));
    place(g78.state, "B004", Z.board("alice", "yellow"), "bottom");
    place(g78.state, "B001", Z.board("bob", "red")); // val 1
    place(g78.state, "B002", Z.score("bob")); // val 1 -> returned
    place(g78.state, "B018", Z.score("bob")); // val 2 -> stays
    const { match: m78 } = drive(rs, submit(rs, g78.wrap(g78.state), { type: "dogma", seat: "alice", color: "yellow" }));
    expect(cardsOf(m78.committed, Z.score("bob"))).toEqual(["B018"]);
    expect(cardsOf(m78.committed, Z.deck(9))).toEqual([]);

    // E079 Tractor foreseen: draws & scores 1 + 7 = 8 cards!
    const g79 = playingMatch(rs);
    const { match: m79 } = drive(rs, submitForeseen(rs, g79.state, "alice", "E079", "B076"), (p) => {
      if (p.prompt === "echoes.promote") return ["E079"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m79.committed, Z.score("alice"))).toHaveLength(8);

    // E080 Nylon: first batch of 3 includes green -> repeats; second batch has 0 green -> stops!
    const g80 = playingMatch(rs);
    place(g80.state, "E080", Z.board("alice", "green"));
    // Put 6 cards on top of EZ.deck(8): first 3 popped (indices end..end-2) include E081 (green), next 3 are non-green!
    place(g80.state, "E076", EZ.deck(8), "top"); // 6th drawn (red)
    place(g80.state, "E077", EZ.deck(8), "top"); // 5th drawn (red)
    place(g80.state, "E078", EZ.deck(8), "top"); // 4th drawn (yellow)
    place(g80.state, "E079", EZ.deck(8), "top"); // 3rd drawn (yellow)
    place(g80.state, "E081", EZ.deck(8), "top"); // 2nd drawn (green -> repeat!)
    place(g80.state, "E082", EZ.deck(8), "top"); // 1st drawn (blue)
    const { match: m80 } = drive(
      rs,
      submit(rs, g80.wrap(g80.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => (p.prompt === "E080.splay_red_up" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m80.committed, Z.board("alice", "red"))).toHaveLength(2);
    expect(cardsOf(m80.committed, Z.board("alice", "green"))).toContain("E081");
  });

  test("E081 Sliced Bread, E082 Radio Telescope (B104 win), E083 X-Ray, E084 Crossword, and E085 Television", () => {
    // E081 Sliced Bread: returns score val 4 -> draws & scores two 3s!
    const g81 = playingMatch(rs);
    place(g81.state, "E081", Z.board("alice", "green"));
    place(g81.state, "B036", Z.score("alice")); // val 4
    const { match: m81 } = drive(rs, submit(rs, g81.wrap(g81.state), { type: "dogma", seat: "alice", color: "green" }));
    expect(cardsOf(m81.committed, Z.score("alice"))).toHaveLength(2);

    // E082 Radio Telescope foreseen: draws 9 + 10 (includes B104 A.I.), melds B104 -> wins!
    const g82 = playingMatch(rs);
    place(g82.state, "B104", EZ.deck(10), "top");
    const { match: m82 } = drive(rs, submitForeseen(rs, g82.state, "alice", "E082", "B076"), (p) => {
      if (p.prompt === "echoes.promote") return ["E082"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E082.meld_drawn") return ["B104"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(m82.committed.status.finished).toBe(true);
    expect(m82.committed.status.winners).toEqual(["alice"]);

    // E083 X-Ray: 1 leaf color draws chosen value 5, foreshadows it, returns remaining hand!
    const g83 = playingMatch(rs);
    place(g83.state, "E083", Z.board("alice", "blue")); // has leaf
    place(g83.state, "B001", Z.hand("alice")); // returned
    place(g83.state, "E046", EZ.deck(5), "top");
    const { match: m83 } = drive(
      rs,
      submit(rs, g83.wrap(g83.state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => {
        if (p.prompt === "E083.choose_value") return ["5"];
        if (p.prompt === "E083.foreshadow_drawn") return ["E046"];
        if (p.prompt === "E083.splay_yellow_up") return [];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m83.committed, EZ.forecast("alice"))).toEqual(["E046"]);
    expect(cardsOf(m83.committed, Z.hand("alice"))).toEqual([]);

    // E084 Crossword foreseen: even bonus 8 draws 8 & transfers to Z.pool(8); odd bonus 1 returns lowest hand card!
    const g84 = playingMatch(rs);
    place(g84.state, "E001", Z.board("alice", "red")); // odd bonus 1
    place(g84.state, "B002", Z.hand("alice")); // val 1 -> returned
    place(g84.state, "B018", Z.hand("alice")); // val 2 -> stays
    const pool8Before = cardsOf(g84.state, Z.pool(8)).length;
    const { match: m84 } = drive(rs, submitForeseen(rs, g84.state, "alice", "E084", "B080"), (p) => {
      if (p.prompt === "echoes.promote") return ["E084"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m84.committed, Z.pool(8)).length).toBe(pool8Before + 1);
    expect(cardsOf(m84.committed, Z.hand("alice"))).toEqual(["B018"]);

    // E085 Television: chooses value 2 (unfiltered) & Bob; moves 1 val-2 from Bob's score to Bob's board, and achieves another since Bob has age-2 achievement!
    const g85 = playingMatch(rs);
    place(g85.state, "E085", Z.board("alice", "purple"));
    place(g85.state, "B096", Z.score("alice")); // 10 >= cost(2)=10
    place(g85.state, "B018", Z.score("bob")); // val 2 base
    place(g85.state, "E016", Z.score("bob")); // val 2 echoes
    place(g85.state, "B019", Z.achievements("bob", 2));
    const { match: m85 } = drive(
      rs,
      submit(rs, g85.wrap(g85.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => {
        if (p.prompt === "E085.choose_value") return ["2"];
        if (p.prompt === "E085.transfer_score_set") return ["base"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m85.committed, Z.board("bob", "yellow"))).toContain("B018");
    expect(cardsOf(m85.committed, Z.achievements("alice", 2))).toEqual(["E016"]);
  });
});

// ---------------------------------------------------------------------------
// 5. Age 9 Targeted Tests (E086–E095)
// ---------------------------------------------------------------------------

describe("Phase B2c — Age 9 Echoes cards", () => {
  test("E086 Helicopter, E087 Jet (stacked pool junk), E088 ATM, E089 Wristwatch, and E090 Credit Card", () => {
    // E086 Helicopter: transfers Bob's B001 (castle) to Bob's score, reveals & returns B002 (castle) from hand -> repeats!
    const g86 = playingMatch(rs);
    place(g86.state, "E086", Z.board("alice", "red"));
    place(g86.state, "B001", Z.board("bob", "red")); // castle
    place(g86.state, "B004", Z.board("bob", "yellow")); // leaf
    place(g86.state, "B002", Z.hand("alice")); // castle -> matches B001!
    const { match: m86, events: ev86 } = drive(
      rs,
      submit(rs, g86.wrap(g86.state), { type: "dogma", seat: "alice", color: "red" }),
      (p) => {
        if (p.prompt === "E086.transfer_top_to_score") return [p.options.some((o) => o.id === "B001") ? "B001" : "B004"];
        if (p.prompt === "E086.return_shared_icon_hand") return ["B002"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(ev86.some((e) => e.type === "reveal" && e.card === "B002")).toBe(true);
    expect(cardsOf(m86.committed, Z.score("bob")).sort()).toEqual(["B001", "B004"]);

    // E087 Jet: Alice echo melds green val-2 -> Bob returns top green val-3 -> junks ALL stacked pool(2) & pool(3)!
    const g87 = playingMatch(rs);
    place(g87.state, "E087", Z.board("alice", "red"));
    place(g87.state, "B020", Z.hand("alice")); // green 2
    place(g87.state, "B030", Z.board("bob", "green")); // green 3
    place(g87.state, "B018", Z.pool(2)); // stack second age-2 achievement in pool(2)!
    const { match: m87 } = drive(rs, submit(rs, g87.wrap(g87.state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(m87.committed, Z.board("bob", "green"))).toEqual([]);
    expect(cardsOf(m87.committed, Z.pool(2))).toEqual([]);
    expect(cardsOf(m87.committed, Z.pool(3))).toEqual([]);

    // E088 ATM: echo draws & scores chosen value; demand transfers highest non-yellow non-crown top; junks 10 deck.
    const g88 = playingMatch(rs);
    place(g88.state, "E088", Z.board("alice", "yellow"));
    place(g88.state, "B007", Z.board("alice", "green")); // extra crown
    place(g88.state, "B046", Z.board("bob", "red")); // val 5 no crown -> transferred
    place(g88.state, "B057", Z.board("bob", "yellow")); // yellow -> skipped
    const { match: m88 } = drive(
      rs,
      submit(rs, g88.wrap(g88.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E088.echo_choose_value") return ["3"];
        if (p.prompt === "E088.splay_purple_up") return [];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m88.committed, Z.board("alice", "red"))).toContain("B046");
    expect(cardsOf(m88.committed, Z.deck(10))).toEqual([]);

    // E089 Wristwatch foreseen: returns non-bottom cards, then ascends bonuses melding matching values!
    const g89 = playingMatch(rs);
    place(g89.state, "E001", Z.board("alice", "red")); // bonus 1 (bottom)
    place(g89.state, "B002", Z.board("alice", "red")); // non-bottom -> returned!
    const { match: m89 } = drive(rs, submitForeseen(rs, g89.state, "alice", "E089", "B086"), (p) => {
      if (p.prompt === "echoes.promote") return ["E089"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E089.echo_tuck_top") return ["E089"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m89.committed, Z.board("alice", "red"))).not.toContain("B002");

    // E090 Credit Card foreseen: repeats transferring non-green tops to hand and drawing & scoring equal values!
    const g90 = playingMatch(rs);
    place(g90.state, "B001", Z.board("alice", "red"));
    place(g90.state, "B004", Z.board("alice", "yellow"));
    const { match: m90 } = drive(rs, submitForeseen(rs, g90.state, "alice", "E090", "B092"), (p) => {
      if (p.prompt === "echoes.promote") return ["E090"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E090.transfer_non_green_top") {
        if (p.options.some((o) => o.id === "B001")) return ["B001"];
        if (p.options.some((o) => o.id === "B004")) return ["B004"];
        return [];
      }
      if (p.prompt === "E090.splay_green_up") return [];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m90.committed, Z.hand("alice"))).toContain("B001");
    expect(cardsOf(m90.committed, Z.hand("alice"))).toContain("B004");
    expect(cardsOf(m90.committed, Z.score("alice"))).toHaveLength(2);
  });

  test("E091 Email, E092 Calculator (max 2 passes), E093 Laser, E094 Karaoke (achieve op + selfExecute), and E095 Rock (Scissors & Paper wins)", () => {
    // E091 Email foreseen: foreshadows 10, 9, 11 (if room), self-executes lowest non-green top (B001 draws 1)!
    const g91 = playingMatch(rs);
    place(g91.state, "B001", Z.board("alice", "red")); // val 1 -> self-executed!
    const { match: m91 } = drive(rs, submitForeseen(rs, g91.state, "alice", "E091", "B086"), (p) => {
      if (p.prompt === "echoes.promote") return ["E091"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m91.committed, EZ.forecast("alice"))).toHaveLength(3);

    // E092 Calculator: scores 2 bottom non-blue cards (1 + 2 = 3 < 12) -> draws 3 -> repeats ONCE ONLY even if 2 more bottoms sum < 12!
    const g92 = playingMatch(rs);
    place(g92.state, "E092", Z.board("alice", "blue"));
    place(g92.state, "B001", Z.board("alice", "red")); // 1
    place(g92.state, "B002", Z.board("alice", "red")); // 1
    place(g92.state, "B003", Z.board("alice", "red")); // 1 (remains after 2 passes!)
    place(g92.state, "B004", Z.board("alice", "yellow")); // 1
    place(g92.state, "B005", Z.board("alice", "yellow")); // 1
    place(g92.state, "B006", Z.board("alice", "yellow")); // 1 (remains after 2 passes!)
    const { match: m92 } = drive(
      rs,
      submit(rs, g92.wrap(g92.state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => (p.prompt === "E092.splay_blue_up" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m92.committed, Z.score("alice"))).toHaveLength(4); // exactly 2 passes!
    expect(cardsOf(m92.committed, Z.board("alice", "red"))).toEqual(["B003"]);
    expect(cardsOf(m92.committed, Z.board("alice", "yellow"))).toEqual(["B006"]);

    // E093 Laser foreseen: returns 4 score cards + all standard achievements, foreshadows 11, melds 10 & 11!
    const g93 = playingMatch(rs);
    for (const id of ["B001", "B002", "B003", "B004", "B005"]) place(g93.state, id, Z.score("alice"));
    const { match: m93 } = drive(rs, submitForeseen(rs, g93.state, "alice", "E093", "B086"), (p) => {
      if (p.prompt === "echoes.promote") return ["E093"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m93.committed, Z.score("alice"))).toHaveLength(1);
    for (let age = 1; age <= 10; age++) {
      expect(cardsOf(m93.committed, Z.pool(age))).toEqual([]);
    }

    // E094 Karaoke: echo melds val-1 card (B010 -> draws 1 when self-executed), transfers bottoms to hand, claims age-1 regardless of eligibility & self-executes!
    const g94 = playingMatch(rs);
    place(g94.state, "E094", Z.board("alice", "purple"));
    place(g94.state, "B001", Z.hand("alice")); // val 1
    place(g94.state, "B010", EZ.deck(1), "top"); // Writing: draws a 2 when self-executed!
    const { match: m94 } = drive(rs, submit(rs, g94.wrap(g94.state), { type: "dogma", seat: "alice", color: "purple" }));
    expect(cardsOf(m94.committed, Z.achievements("alice", 1))).toHaveLength(1);
    expect(cardsOf(m94.committed, Z.hand("alice")).length).toBeGreaterThanOrEqual(2);

    // E095 Rock: (a) demand uncovers Scissors (E021) -> activator wins; (b) own top green Paper (B031) -> c.me wins!
    const g95a = playingMatch(rs);
    place(g95a.state, "E095", Z.board("alice", "purple"));
    place(g95a.state, "B004", Z.board("alice", "yellow")); // extra leaves so Alice strictly out-icons Bob
    place(g95a.state, "E021", Z.board("bob", "green")); // under top green
    place(g95a.state, "B007", Z.board("bob", "green")); // top green -> transferred!
    const { match: m95a } = drive(rs, submit(rs, g95a.wrap(g95a.state), { type: "dogma", seat: "alice", color: "purple" }));
    expect(m95a.committed.status.finished).toBe(true);
    expect(m95a.committed.status.winners).toEqual(["alice"]);

    const g95b = playingMatch(rs);
    place(g95b.state, "E095", Z.board("alice", "purple"));
    place(g95b.state, "B031", Z.board("alice", "green")); // Paper on top -> Alice wins!
    const { match: m95b } = drive(
      rs,
      submit(rs, g95b.wrap(g95b.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E095.score_top_optional" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(m95b.committed.status.finished).toBe(true);
    expect(m95b.committed.status.winners).toEqual(["alice"]);
  });
});

// ---------------------------------------------------------------------------
// 6. Age 10 Targeted Tests (E096–E105)
// ---------------------------------------------------------------------------

describe("Phase B2c — Age 10 Echoes cards", () => {
  test("E096 Camcorder, E097 Social Networking, E098 Cell Phone (tuck before splay), E099 MP3, and E100 GPS", () => {
    // E096 Camcorder: Bob transfers hand to Alice & draws 9; Alice melds 9s, returns non-9s & draws three 9s (unforeseen).
    const g96 = playingMatch(rs);
    place(g96.state, "E096", Z.board("alice", "red"));
    place(g96.state, "B086", Z.hand("bob")); // val 9 -> transferred & melded by Alice
    place(g96.state, "B001", Z.hand("alice")); // non-9 -> returned!
    const { match: m96 } = drive(rs, submit(rs, g96.wrap(g96.state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(m96.committed, Z.board("alice", "red"))).toContain("B086");
    expect(cardsOf(m96.committed, Z.hand("alice"))).toHaveLength(3);

    // E097 Social Networking: Alice has 0 factory, 0 crown, 0 castle vs Bob having >=1 of each (even after demand) -> Alice wins!
    const g97 = playingMatch(rs);
    place(g97.state, "E097", Z.board("alice", "red")); // 0 factory/crown/castle
    place(g97.state, "B001", Z.board("bob", "red")); // castle (covered, visible under aslant)
    place(g97.state, "B036", Z.board("bob", "red")); // factory (top, has castle? no -> keep under or choose factory!)
    place(g97.state, "B007", Z.board("bob", "green")); // crown (covered, visible under aslant)
    place(g97.state, "B080", Z.board("bob", "green")); // factory + crown (has factory -> survives choosing factory!)
    setSplay(g97.state, "bob", "red", "aslant");
    setSplay(g97.state, "bob", "green", "aslant");
    const { match: m97 } = drive(
      rs,
      submit(rs, g97.wrap(g97.state), { type: "dogma", seat: "alice", color: "red" }),
      (p) => (p.prompt === "E097.choose_icon" ? ["factory"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(m97.committed.status.finished).toBe(true);
    expect(m97.committed.status.winners).toEqual(["alice"]);

    // E098 Cell Phone: tucks 2 clock cards of red into empty red pile -> splays red up AFTER both tucks finish!
    const g98 = playingMatch(rs);
    place(g98.state, "E098", Z.board("alice", "yellow"));
    place(g98.state, "E077", Z.hand("alice")); // red with clock
    place(g98.state, "E087", Z.hand("alice")); // red with clock
    const { match: m98 } = drive(
      rs,
      submit(rs, g98.wrap(g98.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E098.splay_green_up") return [];
        if (p.prompt === "E098.tuck_clock_hand") return ["E077", "E087"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m98.committed, Z.board("alice", "red"))).toHaveLength(2);
    expect(splayOf(m98.committed, "alice", "red")).toBe("up");

    // E099 MP3: returns 1 hand card -> claims 2 eligible standard achievements!
    const g99 = playingMatch(rs);
    place(g99.state, "E099", Z.board("alice", "yellow"));
    place(g99.state, "B001", Z.hand("alice"));
    place(g99.state, "B096", Z.score("alice")); // score >= 10 (+ echo + bonus)
    const { match: m99 } = drive(
      rs,
      submit(rs, g99.wrap(g99.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E099.return_any_hand") return ["B001"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    const claimed99 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].reduce(
      (sum, age) => sum + cardsOf(m99.committed, Z.achievements("alice", age)).length,
      0,
    );
    expect(claimed99).toBe(2);

    // E100 GPS foreseen: Bob returns all forecast cards; Alice draws three 11s and foreshadows them!
    const g100 = playingMatch(rs);
    place(g100.state, "B001", EZ.forecast("bob"));
    place(g100.state, "B002", EZ.forecast("bob"));
    const { match: m100 } = drive(rs, submitForeseen(rs, g100.state, "alice", "E100", "B096"), (p) => {
      if (p.prompt === "echoes.promote") return ["E100"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E100.splay_yellow_up") return [];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m100.committed, EZ.forecast("bob"))).toEqual([]);
    expect(cardsOf(m100.committed, EZ.forecast("alice"))).toHaveLength(3);
  });

  test("E101 Barcode (shortfall reveal + foreseen all up), E102 Artificial Heart (2x score), E103 Human Genome, E104 Puzzle Cube, and E105 Sudoku", () => {
    // E101 Barcode foreseen: Bob has bonus 1 on board, 0 val-1 in score -> reveals Bob's score; Alice splays all colors up!
    const g101 = playingMatch(rs);
    place(g101.state, "E001", Z.board("bob", "red")); // bonus 1
    place(g101.state, "B018", Z.score("bob")); // val 2 (no val 1 -> reveals score!)
    place(g101.state, "B001", Z.board("alice", "red"));
    place(g101.state, "B002", Z.board("alice", "red"));
    place(g101.state, "B004", Z.board("alice", "yellow"));
    place(g101.state, "B005", Z.board("alice", "yellow"));
    const { match: m101, events: ev101 } = drive(rs, submitForeseen(rs, g101.state, "alice", "E101", "B096"), (p) => {
      if (p.prompt === "echoes.promote") return ["E101"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(ev101.some((e) => e.type === "reveal" && e.card === "B018")).toBe(true);
    expect(splayOf(m101.committed, "alice", "red")).toBe("up");
    expect(splayOf(m101.committed, "alice", "yellow")).toBe("up");

    // E102 Artificial Heart: Alice has score 11 (from E102 bonus 11) -> 2*11 = 22 >= cost(4)=20 (cannot achieve 4 normally, CAN with 2x)!
    const g102 = playingMatch(rs);
    place(g102.state, "E102", Z.board("alice", "blue")); // bonus 11, maxAge 10 -> scoreTotal = 11 -> 2x = 22!
    const { match: m102 } = drive(
      rs,
      submit(rs, g102.wrap(g102.state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => (p.prompt === "E102.claim_achievement_double_score" ? ["4"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m102.committed, Z.achievements("alice", 4))).toHaveLength(1);

    // E103 Human Genome: echo draws 11, optional skips, bottom red (val 1) moves to hand -> hand=[1,11] === score=[1,11] -> wins!
    const g103 = playingMatch(rs);
    place(g103.state, "E103", Z.board("alice", "blue"));
    place(g103.state, "B001", Z.board("alice", "red")); // val 1 -> moved to hand
    place(g103.state, "B002", Z.score("alice")); // val 1
    place(g103.state, "B106", Z.score("alice")); // val 11
    const { match: m103 } = drive(
      rs,
      submit(rs, g103.wrap(g103.state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => (p.prompt === "E103.draw_score_optional" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(m103.committed.status.finished).toBe(true);
    expect(m103.committed.status.winners).toEqual(["alice"]);

    // E104 Puzzle Cube: all 5 colors have 1 visible card -> wins!
    const g104 = playingMatch(rs);
    place(g104.state, "E104", Z.board("alice", "purple"));
    place(g104.state, "B001", Z.board("alice", "red"));
    place(g104.state, "B004", Z.board("alice", "yellow"));
    place(g104.state, "B007", Z.board("alice", "green"));
    place(g104.state, "B010", Z.board("alice", "blue"));
    const { match: m104 } = drive(
      rs,
      submit(rs, g104.wrap(g104.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E104.score_bottom_color" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(m104.committed.status.finished).toBe(true);
    expect(m104.committed.status.winners).toEqual(["alice"]);

    // E105 Sudoku: 8 distinct visible bonuses + melding a 9th distinct bonus -> wins!
    const g105 = playingMatch(rs);
    place(g105.state, "E105", Z.board("alice", "purple")); // bonus 11
    // Put 7 distinct bonuses on red splayed aslant (all bottom/topLeft bonuses visible) + draw & meld bonus 9!
    place(g105.state, "E001", Z.board("alice", "red")); // bonus 1 (bottomRight)
    place(g105.state, "E003", Z.board("alice", "red")); // bonus 2 (bottomLeft)
    place(g105.state, "E016", Z.board("alice", "red")); // bonus 3 (topLeft)
    place(g105.state, "E027", Z.board("alice", "red")); // bonus 4 (bottomCenter)
    place(g105.state, "E036", Z.board("alice", "red")); // bonus 5 (bottomRight)
    place(g105.state, "E056", Z.board("alice", "red")); // bonus 6 (bottomLeft)
    place(g105.state, "E067", Z.board("alice", "red")); // bonus 7 (bottomRight)
    setSplay(g105.state, "alice", "red", "aslant");
    place(g105.state, "E084", Z.board("alice", "purple"), "bottom"); // bonus 8 (bottomLeft)
    setSplay(g105.state, "alice", "purple", "aslant");
    place(g105.state, "E095", EZ.deck(9), "top"); // bonus 9 -> 9 distinct bonuses!
    const { match: m105 } = drive(
      rs,
      submit(rs, g105.wrap(g105.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E105.choose_value" ? ["9"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(m105.committed.status.finished).toBe(true);
    expect(m105.committed.status.winners).toEqual(["alice"]);
  });
});

// ---------------------------------------------------------------------------
// 7. Age 11 Targeted Tests (E106–E113, E115)
// ---------------------------------------------------------------------------

describe("Phase B2c — Age 11 Echoes cards", () => {
  test("E106 Drone, E107 Exoskeleton, E108 Digital Pet, E109 Esports, and E110 Algocracy", () => {
    // E106 Drone: 6 red cards -> returns bottom 5 from both boards, repeats, draws red (now 1 red < 6 -> stops & doesn't splay 1 card)!
    const g106 = playingMatch(rs);
    for (const id of ["B001", "B002", "B003", "B016", "B036", "E106"]) {
      place(g106.state, id, Z.board("alice", "red"));
    }
    place(g106.state, "B046", Z.board("bob", "red"));
    place(g106.state, "E097", EZ.deck(10), "top"); // 2nd drawn (red -> Alice has 1 red -> stops!)
    place(g106.state, "E096", EZ.deck(10), "top"); // 1st drawn (red -> Alice has 6 red -> returns bottom 5!)
    const { match: m106 } = drive(
      rs,
      submit(rs, g106.wrap(g106.state), { type: "dogma", seat: "alice", color: "red" }),
      (p) => p.options.map((o) => o.id),
    );
    expect(cardsOf(m106.committed, Z.board("alice", "red"))).toEqual(["E106"]);
    expect(cardsOf(m106.committed, Z.board("bob", "red"))).toEqual([]);

    // E107 Exoskeleton foreseen: Bob transfers non-lowest hand cards to Alice's score; Alice achieves Bob's hand card via seat:idx!
    const g107 = playingMatch(rs);
    place(g107.state, "B001", Z.hand("bob")); // val 1 (lowest -> stays)
    place(g107.state, "B096", Z.hand("bob")); // val 10 -> transferred to Alice's score!
    const { match: m107 } = drive(rs, submitForeseen(rs, g107.state, "alice", "E107", "B106"), (p) => {
      if (p.prompt === "echoes.promote") return ["E107"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E107.achieve_from_hand") {
        const bobOpt = p.options.find((o) => o.id.startsWith("bob:"));
        return bobOpt ? [bobOpt.id] : [];
      }
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m107.committed, Z.score("alice"))).toContain("B096");
    expect(cardsOf(m107.committed, Z.achievements("alice", 1))).toContain("B001");

    // E108 Digital Pet: Bob draws red 11, reveals score, returns matching red cards from both board and score!
    const g108 = playingMatch(rs);
    place(g108.state, "E108", Z.board("alice", "yellow"));
    place(g108.state, "B001", Z.board("bob", "red"));
    place(g108.state, "B002", Z.score("bob")); // red -> returned
    place(g108.state, "B004", Z.score("bob")); // yellow -> stays
    place(g108.state, "E106", EZ.deck(11), "top"); // red 11
    const { match: m108, events: ev108 } = drive(
      rs,
      submit(rs, g108.wrap(g108.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => p.options.map((o) => o.id),
    );
    expect(ev108.some((e) => e.type === "reveal" && e.card === "B004")).toBe(true);
    expect(cardsOf(m108.committed, Z.board("bob", "red"))).toEqual([]);
    expect(cardsOf(m108.committed, Z.score("bob"))).toEqual(["B004"]);

    // E109 Esports foreseen: with non-yellow top wins; with 0 non-yellow tops does NOT win!
    const g109a = playingMatch(rs);
    place(g109a.state, "B001", Z.board("alice", "red"));
    const { match: m109a } = drive(rs, submitForeseen(rs, g109a.state, "alice", "E109", "B106"), (p) => {
      if (p.prompt === "echoes.promote") return ["E109"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(m109a.committed.status.finished).toBe(true);
    expect(m109a.committed.status.winners).toEqual(["alice"]);

    const g109b = playingMatch(rs);
    // Trigger with yellow B108 so Alice has ONLY yellow top cards -> 0 non-yellow tops -> no win!
    const { match: m109b } = drive(rs, submitForeseen(rs, g109b.state, "alice", "E109", "B108"), (p) => {
      if (p.prompt === "echoes.promote") return ["E109"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(m109b.committed.status.finished).toBe(false);

    // E110 Algocracy: chooses "castle"; Bob is unique castle leader -> reveals Alice hand/scores and moves featuredIcon==="castle" cards to Bob's hand!
    const g110 = playingMatch(rs);
    place(g110.state, "E110", Z.board("alice", "green"));
    place(g110.state, "B001", Z.board("bob", "red")); // 3 castles -> Bob unique leader!
    place(g110.state, "B002", Z.hand("alice")); // featuredIcon: castle -> transferred to Bob!
    place(g110.state, "B003", Z.score("alice")); // featuredIcon: castle -> transferred to Bob!
    place(g110.state, "B004", Z.hand("alice")); // featuredIcon: leaf -> stays
    const { match: m110 } = drive(
      rs,
      submit(rs, g110.wrap(g110.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => (p.prompt === "E110.choose_icon" ? ["castle"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m110.committed, Z.hand("bob")).sort()).toEqual(["B002", "B003"]);
    expect(cardsOf(m110.committed, Z.hand("alice"))).toEqual(["B004"]);
  });

  test("E111 Robocar (resumeAfter loop), E112 Streaming, E113 Touchscreen (count splays + 5-color win), and E115 Meritocracy", () => {
    // E111 Robocar: Bob picks index 0 from Alice's hand (B012 Writing -> draws 2), melds, self-executes, resumes and melds the drawn card too!
    const g111 = playingMatch(rs);
    place(g111.state, "E111", Z.board("alice", "green"));
    place(g111.state, "B012", Z.hand("alice")); // Writing (blue 1): self-execute draws a 2!
    place(g111.state, "E020", EZ.deck(2), "top"); // Glassblowing -> drawn by B012 selfExecute, then melded in iter 2!
    const { match: m111 } = drive(rs, submit(rs, g111.wrap(g111.state), { type: "dogma", seat: "alice", color: "green" }));
    expect(cardsOf(m111.committed, Z.board("alice", "blue"))).toContain("B012");
    expect(cardsOf(m111.committed, Z.board("alice", "green"))).toContain("E020");

    // E112 Streaming foreseen: repeats scoring/achieving same color (red) until empty!
    const g112 = playingMatch(rs);
    place(g112.state, "B001", Z.board("alice", "red"));
    place(g112.state, "B002", Z.board("alice", "red"));
    const { match: m112 } = drive(rs, submitForeseen(rs, g112.state, "alice", "E112", "B108"), (p) => {
      if (p.prompt === "echoes.promote") return ["E112"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E112.choose_color") return ["red"];
      if (p.prompt === "E112.achieve_or_score") return ["score"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m112.committed, Z.board("alice", "red"))).toEqual([]);
    expect(cardsOf(m112.committed, Z.score("alice"))).toContain("B001");
    expect(cardsOf(m112.committed, Z.score("alice"))).toContain("B002");

    // E113 Touchscreen: 5 colors with counts 2 (aslant), 4 (up), 6 (right), 8 (left), 2 (aslant) -> splays all 5 & wins!
    const g113 = playingMatch(rs);
    const byColor: Record<string, CardId[]> = {
      red: ["B001", "B002"], // 2 -> aslant
      yellow: ["B004", "B005", "B006", "B018"], // 4 -> up
      green: ["B007", "B008", "B009", "B020", "B021", "B030"], // 6 -> right
      purple: ["B013", "B014", "B015", "B024", "B025", "B034", "B035", "B044"], // 8 -> left
      blue: ["B010", "E113"], // 2 -> aslant
    };
    for (const [col, ids] of Object.entries(byColor)) {
      for (const id of ids) place(g113.state, id, Z.board("alice", col));
    }
    const { match: m113 } = drive(rs, submit(rs, g113.wrap(g113.state), { type: "dogma", seat: "alice", color: "blue" }));
    expect(splayOf(m113.committed, "alice", "red")).toBe("aslant");
    expect(splayOf(m113.committed, "alice", "yellow")).toBe("up");
    expect(splayOf(m113.committed, "alice", "green")).toBe("right");
    expect(splayOf(m113.committed, "alice", "purple")).toBe("left");
    expect(splayOf(m113.committed, "alice", "blue")).toBe("aslant");
    expect(m113.committed.status.finished).toBe(true);
    expect(m113.committed.status.winners).toEqual(["alice"]);

    // E115 Meritocracy foreseen: Alice has most bulbs (E082 has 3 bulbs + E115 has 2 bulbs = 5 bulbs > Bob's 3 bulbs);
    // Bob has splayed-up B011 (bottomLeft/bottomCenter bulb visible) under B012 (bulb) -> BOTH go to Alice's achievements!
    const g115 = playingMatch(rs);
    place(g115.state, "E082", Z.board("alice", "blue")); // 3 bulbs -> Alice has 5 bulbs total (strictly unique max icon & demands Bob!)
    place(g115.state, "B011", Z.board("bob", "blue")); // Tools (age 1, bulb in bottomLeft & bottomCenter -> visible when splayed up!)
    place(g115.state, "B012", Z.board("bob", "blue")); // Writing (age 1, top with bulb)
    setSplay(g115.state, "bob", "blue", "up");
    place(g115.state, "B002", Z.board("bob", "red")); // 3 castles, 0 bulbs -> stays!
    const { match: m115 } = drive(rs, submitForeseen(rs, g115.state, "alice", "E115", "B108"), (p) => {
      if (p.prompt === "echoes.promote") return ["E115"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E115.choose_activator_max_icon") return ["bulb"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m115.committed, Z.achievements("alice", 1)).sort()).toEqual(["B011", "B012"]);
    expect(cardsOf(m115.committed, Z.board("bob", "red"))).toEqual(["B002"]);
  });
});

// ---------------------------------------------------------------------------
// 8. Targeted Hidden-Information Leak Tests (E066, E070, E076, E085, E093, E107, E111)
// ---------------------------------------------------------------------------

describe("Phase B2c — Ground-truth hidden-information leak tests", () => {
  test("E066 Machine Gun, E076 Bandage, and E093 Laser never leak face-down Z.pool card IDs", () => {
    // E066: Bob junks 4 achievements using std:/sp: options -> pool card IDs never exposed!
    const g66 = playingMatch(rs);
    const oracle66 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g66.state, "E066", Z.board("alice", "red"));
    place(g66.state, "E001", Z.board("bob", "red"));
    oracle66.observeState(g66.state);
    const pool1Card = cardsOf(g66.state, Z.pool(1))[0]!;
    drive(rs, submit(rs, g66.wrap(g66.state), { type: "dogma", seat: "alice", color: "red" }), undefined, oracle66);
    expect(oracle66.everKnown.get("alice")!.has(pool1Card)).toBe(false);
    expect(oracle66.everKnown.get("bob")!.has(pool1Card)).toBe(false);
    expect(oracle66.everKnown.get(null)!.has(pool1Card)).toBe(false);

    // E076: Bob returns clock score & clock top -> junks available achievements without leaking pool card IDs!
    const g76 = playingMatch(rs);
    const oracle76 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g76.state, "E076", Z.board("alice", "red"));
    place(g76.state, "B004", Z.board("alice", "yellow"));
    place(g76.state, "B081", Z.score("bob"));
    place(g76.state, "B082", Z.board("bob", "blue"));
    place(g76.state, "B001", Z.achievements("bob", 1));
    oracle76.observeState(g76.state);
    const pool2Card = cardsOf(g76.state, Z.pool(2))[0]!;
    drive(rs, submit(rs, g76.wrap(g76.state), { type: "dogma", seat: "alice", color: "red" }), undefined, oracle76);
    expect(oracle76.everKnown.get("alice")!.has(pool2Card)).toBe(false);
    expect(oracle76.everKnown.get("bob")!.has(pool2Card)).toBe(false);

    // E093: Laser returns all Z.pool cards directly with zero pool prompts or leaks!
    const g93 = playingMatch(rs);
    const oracle93 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g93.state, "E093", Z.board("alice", "blue"));
    oracle93.observeState(g93.state);
    const pool3Card = cardsOf(g93.state, Z.pool(3))[0]!;
    drive(rs, submit(rs, g93.wrap(g93.state), { type: "dogma", seat: "alice", color: "blue" }), undefined, oracle93);
    expect(oracle93.everKnown.get("alice")!.has(pool3Card)).toBe(false);
    expect(oracle93.everKnown.get("bob")!.has(pool3Card)).toBe(false);
  });

  test("E070 Jeans (junk), E085 Television (opp score), E107 Exoskeleton (opp hand), and E111 Robocar (unrevealed hand) never leak hidden card IDs", () => {
    // E070 Jeans foreseen: hidden junk card IDs never appear in pending options!
    const g70 = playingMatch(rs);
    const oracle70 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g70.state, "B001", Z.junk(1));
    place(g70.state, "E001", Z.junk(1));
    oracle70.observeState(g70.state);
    const { prompts: p70 } = drive(
      rs,
      submitForeseen(rs, g70.state, "alice", "E070", "B066"),
      (p) => {
        if (p.prompt === "echoes.promote") return ["E070"];
        if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
        if (p.prompt === "E070.choose_junk_deck_7_8") return ["7"];
        if (p.prompt === "E070.transfer_junk_to_hand") return ["1_base"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
      oracle70,
    );
    const junkPrompt = p70.find((p) => p.prompt === "E070.transfer_junk_to_hand")!;
    expect(junkPrompt.options.map((o) => o.id)).toContain("1_base");
    expect(junkPrompt.options.map((o) => o.id)).toContain("1_echoes");
    expect(oracle70.everKnown.get("alice")!.has("E001")).toBe(false);
    expect(oracle70.everKnown.get("bob")!.has("B001")).toBe(false);

    // E085 Television: choosing value 2 with Bob holding hidden score cards B018 & E016 never leaks unmoved E016!
    const g85 = playingMatch(rs);
    const oracle85 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g85.state, "E085", Z.board("alice", "purple"));
    place(g85.state, "B018", Z.score("bob"));
    place(g85.state, "E016", Z.score("bob"));
    oracle85.observeState(g85.state);
    drive(
      rs,
      submit(rs, g85.wrap(g85.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => {
        if (p.prompt === "E085.choose_value") return ["2"];
        if (p.prompt === "E085.transfer_score_set") return ["base"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
      oracle85,
    );
    expect(oracle85.everKnown.get("alice")!.has("E016")).toBe(false);
    expect(oracle85.everKnown.get(null)!.has("E016")).toBe(false);

    // E107 Exoskeleton: achieving from Bob's hand uses seat:idx options and NEVER leaks Bob's hand card IDs!
    const g107 = playingMatch(rs);
    const oracle107 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g107.state, "E107", Z.board("alice", "red"));
    place(g107.state, "B096", Z.score("alice")); // eligible for age 1
    place(g107.state, "B001", Z.hand("bob"));
    place(g107.state, "B002", Z.hand("bob"));
    oracle107.observeState(g107.state);
    const { prompts: p107 } = drive(
      rs,
      submit(rs, g107.wrap(g107.state), { type: "dogma", seat: "alice", color: "red" }),
      (p) => (p.prompt === "E107.achieve_from_hand" ? ["bob:0"] : p.options.slice(0, p.min).map((o) => o.id)),
      oracle107,
    );
    const exoPrompt = p107.find((p) => p.prompt === "E107.achieve_from_hand")!;
    expect(exoPrompt.options.map((o) => o.id)).toEqual(["bob:0", "bob:1"]);
    expect(oracle107.everKnown.get("alice")!.has("B001")).toBe(false);
    expect(oracle107.everKnown.get("alice")!.has("B002")).toBe(false);

    // E111 Robocar: Bob picks index "0" / "1" from Alice's unrevealed hand -> unpicked card stays secret to Bob!
    const g111 = playingMatch(rs);
    const oracle111 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g111.state, "B001", Z.hand("alice"));
    place(g111.state, "B004", Z.hand("alice"));
    // Run on Bob's turn so Alice shares E111 off-turn, melding 1 card and leaving B004 hidden in hand.
    place(g111.state, "E111", Z.board("bob", "green"));
    place(g111.state, "B036", Z.board("alice", "red")); // >= 2 factories so Alice shares Bob's E111 off-turn
    setTurn(g111.state, { active: 1 });
    oracle111.observeState(g111.state);
    const { prompts: p111 } = drive(
      rs,
      submit(rs, g111.wrap(g111.state), { type: "dogma", seat: "bob", color: "green" }),
      (p) => (p.prompt === "E111.choose_hand_index" ? ["0"] : p.options.slice(0, p.min).map((o) => o.id)),
      oracle111,
    );
    const idxPrompt = p111.find((p) => p.prompt === "E111.choose_hand_index")!;
    expect(idxPrompt.options.map((o) => o.id)).toEqual(["0", "1"]);
    expect(oracle111.everKnown.get("bob")!.has("B004")).toBe(false);
    expect(oracle111.everKnown.get(null)!.has("B004")).toBe(false);
  });

  test("Phase B cleanup regressions: E071 unsplay match, E037 partial transfer, E103 empty match, E107/E112 dual-value cards, E111 0-effect vs depth cap, and full-forecast draw", () => {
    // 1. E071 Telegraph: matching an opponent's unsplayed pile ("none") unsplays own splayed pile.
    const g71u = playingMatch(rs);
    place(g71u.state, "E071", Z.board("alice", "green"));
    place(g71u.state, "B001", Z.board("alice", "red"));
    place(g71u.state, "B002", Z.board("alice", "red"));
    setSplay(g71u.state, "alice", "red", "right");
    place(g71u.state, "B016", Z.board("bob", "red")); // Bob's red is unsplayed ("none")
    const { match: m71u } = drive(
      rs,
      submit(rs, g71u.wrap(g71u.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => {
        if (p.prompt === "E071.match_opponent_splay") return ["bob:red"];
        return [];
      },
    );
    expect(splayOf(m71u.committed, "alice", "red")).toBe("none");

    // 2. E037 Shuriken foreseen: transferring only 1 eligible card (out of 2 demanded) does NOT satisfy "If you do" -> stays on board, not achievements.
    const g37 = playingMatch(rs);
    // Ensure Bob has exactly ONE non-red top card with castle or person: B005 (yellow, castle)
    place(g37.state, "B005", Z.board("bob", "yellow"));
    const { match: m37 } = drive(rs, submitForeseen(rs, g37.state, "alice", "E037", "B036"), (p) => {
      if (p.prompt === "echoes.promote") return ["E037"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return [];
    });
    expect(cardsOf(m37.committed, Z.board("alice", "yellow"))).toContain("B005");
    expect(cardsOf(m37.committed, Z.achievements("alice", 1))).not.toContain("B005");

    // 3. E103 Human Genome: when deck 11 is empty (no echo draw), empty hand === empty score wins vacuously.
    const g103 = playingMatch(rs);
    place(g103.state, "E103", Z.board("alice", "blue"));
    // Empty age-11 decks (base + echoes) so E103 echo draw triggers exhaustion? Wait: echo draw of 11 when deck 11 empty ends game!
    // Test empty hand === empty score when E103 is self-executed off-board via E114 or when echo is skipped?
    // Even simpler: self-execute E103 directly? No: E103 echo runs in self-execute too; wait: if deck 11 has a card, echo draws it so hand isn't empty.
    // To reach empty hand === empty score without deck exhaustion, Alice has a card in hand (drawn by echo) — wait: empty===empty is ONLY reachable if echo draw is cancelled!
    // Verify via a tiny cancel-echo-draw probe that empty hand === empty score triggers E103 card_effect win.
    const cancelEchoProbe = {
      manifest: {
        id: "cancelEchoProbe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "echoes"],
        interceptors: [{ id: "cancelEchoProbe.draw", op: "draw", stage: "instead" as const, handler: "intDraw" }],
      },
      cards: [],
      handlers: {
        intDraw: (_ctx: unknown, { args }: { args: { age?: number } }) =>
          args.age === 11 ? { action: "cancel" as const, result: null } : { action: "pass" as const },
      },
    };
    const rsCancel = loadRuleset([basePlugin(), echoesPlugin(), cancelEchoProbe], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" } } } },
    });
    const g103c = playingMatch(rsCancel);
    place(g103c.state, "E103", Z.board("alice", "blue"));
    const { match: m103c } = drive(
      rsCancel,
      submit(rsCancel, g103c.wrap(g103c.state), { type: "dogma", seat: "alice", color: "blue" }),
      () => [],
    );
    expect(m103c.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });

    // 4. E107 (face-down hand value = 8) vs E112 (face-up board value = 11) with a dual-value card (age 8 / value 11)
    //    AND E111 (repeats on 0-effect card, stops when selfExecuteMaxDepth blocks a card with effects).
    const synthPlugin = {
      manifest: {
        id: "synthCards",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "echoes"],
      },
      cards: [
        {
          id: "S077",
          set: "synthCards",
          age: 8,
          value: 11,
          color: "red",
          featuredIcon: "crown",
          slots: { topLeft: "crown", bottomLeft: "crown", bottomCenter: "crown", bottomRight: "hex" },
          effects: [],
          order: 0,
          alphaRank: 900,
        },
        {
          id: "S000",
          set: "synthCards",
          age: 1,
          value: 1,
          color: "yellow",
          featuredIcon: null,
          slots: { topLeft: "leaf", bottomLeft: "leaf", bottomCenter: "leaf", bottomRight: "hex" },
          effects: [],
          order: 1,
          alphaRank: 901,
        },
      ],
      handlers: {},
    };
    const rsSynth = loadRuleset([basePlugin(), echoesPlugin(), synthPlugin], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" } } } },
    });

    // E107: S077 in Bob's hand is face-down -> value 8 (eligible with score 40 & top 11)!
    const g107s = playingMatch(rsSynth);
    place(g107s.state, "E107", Z.board("alice", "red")); // top 11
    for (const id of ["B101", "B102", "B103", "B104"]) place(g107s.state, id, Z.score("alice")); // 40 points (enough for 8, NOT 11!)
    place(g107s.state, "S077", Z.hand("bob"));
    const { match: m107s } = drive(
      rsSynth,
      submit(rsSynth, g107s.wrap(g107s.state), { type: "dogma", seat: "alice", color: "red" }),
      (p) => (p.prompt === "E107.achieve_from_hand" ? ["bob:0"] : []),
    );
    expect(cardsOf(m107s.committed, Z.achievements("alice", 8))).toContain("S077");

    // E112: S077 on Alice's board is face-up -> value 11 (NOT eligible with 40 points, MUST score instead of offering achieve_or_score!).
    const g112s = playingMatch(rsSynth);
    place(g112s.state, "E112", Z.board("alice", "blue")); // top 11
    place(g112s.state, "S077", Z.board("alice", "red")); // face-up value 11!
    for (const id of ["B101", "B102", "B103", "B104"]) place(g112s.state, id, Z.score("alice")); // 40 points (< 55!)
    const { match: m112s, prompts: p112s } = drive(
      rsSynth,
      submit(rsSynth, g112s.wrap(g112s.state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => (p.prompt === "E112.choose_color" ? ["red"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(p112s.some((p) => p.prompt === "E112.achieve_or_score")).toBe(false);
    expect(cardsOf(m112s.committed, Z.score("alice"))).toContain("S077");

    // E111 with 0-effect S000 in hand: melds S000, skips 0-effect selfExecute, AND repeats to meld B009!
    const g111zero = playingMatch(rsSynth);
    place(g111zero.state, "E111", Z.board("alice", "green"));
    place(g111zero.state, "S000", Z.hand("alice")); // index 0 (0-effect card)
    place(g111zero.state, "B009", Z.hand("alice")); // index 1 (The Wheel: draws two 1s)
    const { match: m111zero } = drive(
      rsSynth,
      submit(rsSynth, g111zero.wrap(g111zero.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => (p.prompt === "E111.choose_hand_index" ? ["0"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m111zero.committed, Z.board("alice", "yellow"))).toContain("S000");
    expect(cardsOf(m111zero.committed, Z.board("alice", "green"))).toContain("B009");

    // E111 hitting selfExecuteMaxDepth = 1 (nested via E114 or U045; here use maxDepth = 0? Schema min is 1:
    // trigger E111 via selfExecute from B035/E088? Even simpler: E111 melds B009 -> no, depth 0 -> depth 1 is allowed;
    // put E111 inside a depth-1 selfExecute: E111(depth 0) melds E111? No, use a card that self-executes E111!
    // E028? B086? Use E091 or B047? No, B067? Check: with maxDepth = 1, B009 inside E111 runs at depth 1;
    // put a 1-effect helper card S_SELF that self-executes E111 at depth 1, then E111 tries to selfExecute B009 at depth 1 === maxDepth -> stops!).
    const depthProbe = {
      manifest: {
        id: "depthProbe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "echoes"],
      },
      cards: [
        {
          id: "D001",
          set: "depthProbe",
          age: 1,
          value: 1,
          color: "purple",
          featuredIcon: "bulb",
          slots: { topLeft: "bulb", bottomLeft: "bulb", bottomCenter: "bulb", bottomRight: "hex" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
          order: 0,
          alphaRank: 902,
        },
      ],
      handlers: {
        "card.D001.0": (ctx: unknown, input: { scope: Record<string, unknown>; actor: Seat }) => {
          void ctx;
          return {
            scope: input.scope,
            requests: [{ type: "selfExecute", seat: input.actor, card: "E111" }],
          };
        },
      },
    };
    const rsDepth = loadRuleset([basePlugin(), echoesPlugin(), depthProbe], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" }, dogma: { selfExecuteMaxDepth: 1 } } } },
    });
    const g111cap = playingMatch(rsDepth);
    place(g111cap.state, "D001", Z.board("alice", "purple"));
    place(g111cap.state, "B009", Z.hand("alice")); // has effects -> selfExecute blocked at depth 1 -> E111 must STOP!
    place(g111cap.state, "B004", Z.hand("alice")); // must remain unmelded in hand!
    const { match: m111cap } = drive(
      rsDepth,
      submit(rsDepth, g111cap.wrap(g111cap.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E111.choose_hand_index" ? ["0"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m111cap.committed, Z.board("alice", "green"))).toContain("B009");
    expect(cardsOf(m111cap.committed, Z.hand("alice"))).toEqual(["B004"]);

    // 5. opDrawAndForeshadow returns null without triggering empty-deck game end when forecast is already full.
    const gFull = playingMatch(rs);
    place(gFull.state, "E001", Z.board("alice", "yellow")); // age 1 non-demand: draw & foreshadow a 2
    // Fill Alice's forecast to limit 5 (unsplayed)
    for (const id of ["B001", "B002", "B003", "B004", "B005"]) place(gFull.state, id, EZ.forecast("alice"));
    // Empty all decks ages 2..11 (base + echoes)
    for (let age = 2; age <= 11; age++) {
      ensurePile(gFull.state, Z.deck(age)).cards.length = 0;
      ensurePile(gFull.state, EZ.deck(age)).cards.length = 0;
    }
    const { match: mFull } = drive(
      rs,
      submit(rs, gFull.wrap(gFull.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => p.options.slice(0, p.min).map((o) => o.id),
    );
    expect(mFull.committed.status.finished).toBe(false);
    expect(cardsOf(mFull.committed, EZ.forecast("alice"))).toHaveLength(5);
  });
});
